import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import {
  defaultFeedbackInvitation,
  FEEDBACK_FIXED_STATEMENTS,
  FEEDBACK_PLACEMENT_LABEL_PATTERN,
  FEEDBACK_REPORT_LIMITS,
  feedbackReportJsonSchema,
  feedbackReportSubmissionSchema,
  type FeedbackProjectCard,
  type FeedbackRedactionKind,
  type FeedbackReportReceipt,
  type FeedbackReportSubmission,
  type FeedbackRoute,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import type { z } from 'zod';

import {
  ApplicationError,
  InvariantViolationError,
  NotFoundError,
} from '../../errors/index.js';
import { feedbackAddresses } from './addresses.js';
import { redact } from './redaction.js';
import { recordPlacementView } from './placement-repository.js';
import {
  isSigningSecretLive,
  listLiveSigningSecrets,
} from './secret-repository.js';
import {
  countFeedbackReportRepeat,
  countRecentFeedbackReports,
  findFeedbackReportRepeat,
  insertFeedbackReport,
  insertFeedbackReportRedactions,
  lockFeedbackProjectForReport,
  recordFeedbackRefusal,
  type ReportScope,
} from './report-repository.js';
import {
  findFeedbackProjectBySlug,
  type FeedbackProjectBySlug,
} from './slug-lookup-repository.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The same observation within this window is one report. */
const REPEAT_WINDOW_MS = DAY_MS;

const NOTHING_FURTHER = 'Nothing further is needed.';

/** What the API and the hosted page both say of an address with no project. */
export const UNKNOWN_PROJECT_SENTENCE =
  'No feedback project has this address. Check the address you were given.';
/** What the API and the hosted page both say of a closed project. */
export const CLOSED_PROJECT_SENTENCE = `This feedback project no longer accepts reports. ${NOTHING_FURTHER}`;

class FeedbackProjectUnknownError extends NotFoundError {
  constructor() {
    super(UNKNOWN_PROJECT_SENTENCE);
  }
}

/** A paused project refuses reports and says so. */
class FeedbackProjectPausedError extends ApplicationError {
  readonly code = 'FEEDBACK_PROJECT_PAUSED';
  readonly statusCode = 403;

  constructor() {
    super(
      'This feedback project is paused and is not accepting reports right now. Nothing further is needed.',
    );
  }
}

/**
 * The project, its workspace or its organization is gone. The slug stays
 * taken, so the address says so instead of disappearing.
 */
class FeedbackProjectClosedError extends ApplicationError {
  readonly code = 'FEEDBACK_PROJECT_CLOSED';
  readonly statusCode = 403;

  constructor() {
    super(CLOSED_PROJECT_SENTENCE);
  }
}

/** The route sends the time to retry in `Retry-After`. */
export class FeedbackProjectLimitReachedError extends ApplicationError {
  readonly code = 'FEEDBACK_PROJECT_LIMIT_REACHED';
  readonly statusCode = 429;

  constructor() {
    super(
      'This feedback project has received as many reports as it accepts for now. Feedback is optional: try again after the time in Retry-After, or not at all.',
    );
  }
}

/** Work that belongs in a received report's own transaction. */
export type ReceivedHook = (
  tx: DatabaseExecutor,
  receipt: FeedbackReportReceipt,
) => Promise<void>;

/** A report to Agentrail's own project, or why its project could not take it. */
export type AgentrailForwardOutcome =
  | FeedbackSubmissionOutcome
  | { kind: 'unknown' }
  | { kind: 'closed' }
  | { kind: 'paused' };

export type FeedbackSubmissionOutcome =
  | { kind: 'accepted'; receipt: FeedbackReportReceipt }
  | { kind: 'repeated'; receipt: FeedbackReportReceipt }
  | { kind: 'limit_reached'; retryAfterSeconds: number };

/** The routes a report can arrive by in this service. */
type FeedbackSubmissionRoute = Extract<
  FeedbackRoute,
  'endpoint' | 'hosted_form' | 'forwarded'
>;

/**
 * A signature a customer's server sent with a report: HMAC-SHA256,
 * in hex, over `${timestamp}.${body}` with one of the project's secrets.
 */
export interface FeedbackSignature {
  readonly timestamp: string;
  readonly value: string;
  /** The body as sent; absent when it was not JSON, and then nothing matches. */
  readonly rawBody: string | undefined;
}

/** How far a signature's timestamp may be from now, either way. */
const SIGNATURE_TOLERANCE_SECONDS = 300;

class FeedbackSignatureInvalidError extends ApplicationError {
  readonly code = 'FEEDBACK_SIGNATURE_INVALID';
  readonly statusCode = 403;

  constructor() {
    super(
      "This report's signature does not match a current signing secret of this project, or its timestamp is more than five minutes from now. Check the secret and the server's clock.",
    );
  }
}

/** The project accepts only reports its own servers sign. */
class FeedbackSignatureRequiredError extends ApplicationError {
  readonly code = 'FEEDBACK_SIGNATURE_REQUIRED';
  readonly statusCode = 403;

  constructor() {
    super(
      "This project accepts only reports its own team's servers sign. Nothing further is needed.",
    );
  }
}

class FeedbackMetadataNeedsSignatureError extends ApplicationError {
  readonly code = 'FEEDBACK_METADATA_NEEDS_SIGNATURE';
  readonly statusCode = 400;

  constructor() {
    super('Only a signed report may carry metadata. Remove metadata.');
  }
}

type FeedbackReportMetadata = NonNullable<FeedbackReportSubmission['metadata']>;

/** Two metadata keys that became one when their credentials were replaced. */
class FeedbackMetadataKeysCollideError extends ApplicationError {
  readonly code = 'FEEDBACK_METADATA_KEYS_COLLIDE';
  readonly statusCode = 400;

  constructor() {
    super(
      'Two metadata keys are the same once the credentials in them are replaced. Keep credentials out of metadata keys.',
    );
  }
}

/**
 * The secret a signature was made with, within the tolerance, or null when
 * it matches none of them.
 */
function signingSecretOf(
  signature: FeedbackSignature,
  secrets: readonly { id: string; secret: string }[],
  now: Date,
): string | null {
  if (!/^\d{1,12}$/u.test(signature.timestamp)) return null;
  const age = Math.abs(now.getTime() / 1_000 - Number(signature.timestamp));
  if (age > SIGNATURE_TOLERANCE_SECONDS) return null;
  if (!/^[0-9a-f]{64}$/u.test(signature.value)) return null;
  const { rawBody } = signature;
  if (rawBody === undefined) return null;
  const sent = Buffer.from(signature.value, 'hex');
  const matched = secrets.find(({ secret }) =>
    timingSafeEqual(
      sent,
      createHmac('sha256', secret)
        .update(`${signature.timestamp}.${rawBody}`)
        .digest(),
    ),
  );
  return matched?.id ?? null;
}

/**
 * What the hosted page shows for a slug. An answer, not an error: the page
 * says each of these in HTML.
 */
export type FeedbackPageOutcome =
  | { kind: 'unknown' }
  | { kind: 'closed' }
  | { kind: 'open'; card: FeedbackProjectCard };

/** How a report sent from the hosted form ended. */
export type FeedbackFormOutcome =
  | { kind: 'unknown' }
  | { kind: 'closed' }
  | { kind: 'paused'; card: FeedbackProjectCard }
  | { kind: 'signed_only'; card: FeedbackProjectCard }
  | { kind: 'invalid'; card: FeedbackProjectCard; error: z.ZodError }
  | {
      kind: 'received';
      card: FeedbackProjectCard;
      receipt: FeedbackReportReceipt;
    }
  | {
      kind: 'limit_reached';
      card: FeedbackProjectCard;
      retryAfterSeconds: number;
    };

export interface FeedbackSubmissionService {
  card(slug: string): Promise<FeedbackProjectCard>;
  /**
   * A report Agentrail's own server sends to one of Agentrail's projects: recorded as forwarded, as a signed one is, with no signature
   * because it never leaves the server.
   */
  forwardFromAgentrail(
    slug: string,
    submission: FeedbackReportSubmission,
    onReceived: ReceivedHook,
  ): Promise<AgentrailForwardOutcome>;
  /**
   * The hosted page, counting a view for the placement its link named when
   * that placement exists.
   */
  page(slug: string, invite?: string): Promise<FeedbackPageOutcome>;
  reportSchema(slug: string): Promise<Record<string, unknown>>;
  /**
   * A report from the collection endpoint, signed when a customer's server
   * forwarded it; refusals are thrown errors.
   */
  submit(
    slug: string,
    submission: FeedbackReportSubmission,
    signature: FeedbackSignature | undefined,
  ): Promise<FeedbackSubmissionOutcome>;
  /**
   * A report from the hosted form, whose answers are checked here. Every
   * ending is an outcome, because the page says each one in HTML.
   */
  submitForm(
    slug: string,
    values: Readonly<Partial<Record<string, string>>>,
  ): Promise<FeedbackFormOutcome>;
}

function isClosed(
  project: Pick<
    FeedbackProjectBySlug,
    'projectDeletedAt' | 'workspaceDeletedAt' | 'organizationStatus'
  >,
): boolean {
  return (
    project.projectDeletedAt !== null ||
    project.workspaceDeletedAt !== null ||
    project.organizationStatus !== 'active'
  );
}

/**
 * False while its Admins have paused it or Agentrail has suspended it: a
 * suspended project answers exactly like a paused one.
 */
function isAccepting(
  project: Pick<FeedbackProjectBySlug, 'status' | 'suspendedAt'>,
): boolean {
  return project.status === 'accepting' && project.suspendedAt === null;
}

/** Seconds until the oldest report in a full window leaves it. */
function secondsUntil(oldest: Date | null, windowMs: number, now: Date) {
  if (oldest === null) {
    throw new InvariantViolationError(
      'A full feedback window has no oldest report',
    );
  }
  const ms = oldest.getTime() + windowMs - now.getTime();
  return Math.max(1, Math.ceil(ms / 1_000));
}

export function createFeedbackSubmissionService(input: {
  database: DatabaseRuntime['db'];
  /** The feedback hostname's origin, which every project address is under. */
  publicUrl: string;
  now?: () => Date;
}): FeedbackSubmissionService {
  const { database, publicUrl, now = () => new Date() } = input;
  // Built once: it depends only on the contract.
  const reportSchema = feedbackReportJsonSchema();

  async function openProject(slug: string): Promise<FeedbackProjectBySlug> {
    const project = await findFeedbackProjectBySlug(database, slug);
    if (!project) throw new FeedbackProjectUnknownError();
    if (isClosed(project)) throw new FeedbackProjectClosedError();
    return project;
  }

  function cardOf(project: FeedbackProjectBySlug): FeedbackProjectCard {
    const addresses = feedbackAddresses(publicUrl, project.slug);
    return {
      slug: project.slug,
      name: project.name,
      accepting: isAccepting(project),
      signedOnly: project.signedOnly,
      invitation: project.invitation ?? defaultFeedbackInvitation(project.name),
      guidance: FEEDBACK_FIXED_STATEMENTS,
      pageUrl: addresses.pageUrl,
      collectionUrl: addresses.collectionUrl,
      reportSchemaUrl: addresses.reportSchemaUrl,
      reportSchema,
    };
  }

  /**
   * Receives one report for a project the caller found open: replaces
   * credentials, then, under the project's lock, checks again that it is open
   * and counts repeats and limits before storing it.
   */
  async function receive(
    project: FeedbackProjectBySlug,
    submission: FeedbackReportSubmission,
    route: FeedbackSubmissionRoute,
    options: {
      /** The secret a signed report matched, checked again under the lock. */
      signedWith?: string;
      /** Runs in the report's own transaction once it is received. */
      onReceived?: ReceivedHook;
    } = {},
  ): Promise<FeedbackSubmissionOutcome> {
    const { signedWith, onReceived } = options;
    // Credentials are replaced in every free-text field before anything is
    // stored or hashed, so no raw credential is kept anywhere.
    const kinds = new Set<FeedbackRedactionKind>();
    function clean(value: string): string {
      const result = redact(value);
      for (const kind of result.kinds) kinds.add(kind);
      return result.text;
    }
    function cleanOptional(value: string | undefined): string | null {
      return value === undefined ? null : clean(value);
    }
    // Keys too: a key is stored and listed like a value.
    function cleanMetadata(metadata: FeedbackReportMetadata) {
      const cleaned = new Map<string, FeedbackReportMetadata[string]>();
      for (const [key, value] of Object.entries(metadata)) {
        const cleanKey = clean(key);
        if (cleaned.has(cleanKey)) throw new FeedbackMetadataKeysCollideError();
        cleaned.set(cleanKey, typeof value === 'string' ? clean(value) : value);
      }
      return Object.fromEntries(cleaned);
    }
    const observation = clean(submission.observation);
    const fields = {
      observation,
      observationSha256: createHash('sha256')
        .update(observation, 'utf8')
        .digest(),
      goal: cleanOptional(submission.goal),
      outcome: submission.outcome ?? null,
      category: submission.category ?? null,
      reference: cleanOptional(submission.reference),
      surface: submission.surface ?? null,
      productVersion: cleanOptional(submission.productVersion),
      requestReference: cleanOptional(submission.requestReference),
      agent: cleanOptional(submission.agent),
      invite: cleanOptional(submission.invite),
      route,
      // A signature from the project's own secret is the one thing verified
      // about a sender so far.
      provenance:
        route === 'forwarded' ? ('customer' as const) : ('unverified' as const),
      metadata:
        submission.metadata === undefined
          ? null
          : cleanMetadata(submission.metadata),
      isTest: submission.test === true,
    };

    // Both predicates come from the project row the slug resolved to,
    // never from the request.
    const scope: ReportScope = {
      orgId: project.orgId,
      workspaceId: project.workspaceId,
      projectId: project.projectId,
    };
    const receivedAt = now();
    return database.transaction().execute(async (tx) => {
      // Checked again under the project's lock: it may have been paused,
      // suspended or closed since the lookup, and the lock makes this
      // project's reports count their limits one at a time.
      const current = await lockFeedbackProjectForReport(tx, scope);
      if (isClosed(current)) throw new FeedbackProjectClosedError();
      if (!isAccepting(current)) throw new FeedbackProjectPausedError();
      // An Admin may have made it signed-only since the lookup.
      if (route !== 'forwarded' && current.signedOnly) {
        throw new FeedbackSignatureRequiredError();
      }
      // Or revoked the secret it was signed with: a revocation takes this
      // lock too, so it is seen here once it has committed.
      if (
        signedWith !== undefined &&
        !(await isSigningSecretLive(tx, { ...scope, secretId: signedWith }))
      ) {
        throw new FeedbackSignatureInvalidError();
      }

      // A retry of a report already received is answered with its ID even
      // when the project is at its limit: it was received.
      const repeat = await findFeedbackReportRepeat(tx, {
        ...scope,
        observationSha256: fields.observationSha256,
        since: new Date(receivedAt.getTime() - REPEAT_WINDOW_MS),
        isTest: fields.isTest,
      });
      if (repeat) {
        await countFeedbackReportRepeat(tx, {
          ...scope,
          reportId: repeat.id,
        });
        const receipt = {
          id: repeat.id,
          receivedAt: repeat.created_at.toISOString(),
          repeat: true,
          message: `This report was already received. ${NOTHING_FURTHER}`,
        };
        await onReceived?.(tx, receipt);
        return { kind: 'repeated' as const, receipt };
      }

      const recent = await countRecentFeedbackReports(tx, {
        ...scope,
        hourAgo: new Date(receivedAt.getTime() - HOUR_MS),
        dayAgo: new Date(receivedAt.getTime() - DAY_MS),
      });
      // The defaults, unless Agentrail raised this project's.
      const hourFull =
        recent.hourCount >=
        (current.reportsPerHour ?? FEEDBACK_REPORT_LIMITS.perHour);
      const dayFull =
        recent.dayCount >=
        (current.reportsPerDay ?? FEEDBACK_REPORT_LIMITS.perDay);
      if (hourFull || dayFull) {
        await recordFeedbackRefusal(tx, {
          ...scope,
          windowStart: new Date(
            Math.floor(receivedAt.getTime() / HOUR_MS) * HOUR_MS,
          ),
        });
        return {
          kind: 'limit_reached' as const,
          retryAfterSeconds: hourFull
            ? secondsUntil(recent.hourOldest, HOUR_MS, receivedAt)
            : secondsUntil(recent.dayOldest, DAY_MS, receivedAt),
        };
      }

      const inserted = await insertFeedbackReport(tx, {
        ...scope,
        fields,
        now: receivedAt,
      });
      await insertFeedbackReportRedactions(tx, {
        ...scope,
        reportId: inserted.id,
        kinds: [...kinds],
      });
      const receipt = {
        id: inserted.id,
        receivedAt: inserted.created_at.toISOString(),
        repeat: false,
        message: `Thank you: the ${project.name} team receives this report. ${NOTHING_FURTHER}`,
      };
      await onReceived?.(tx, receipt);
      return { kind: 'accepted' as const, receipt };
    });
  }

  return {
    async card(slug) {
      return cardOf(await openProject(slug));
    },

    async forwardFromAgentrail(slug, submission, onReceived) {
      const project = await findFeedbackProjectBySlug(database, slug);
      if (!project) return { kind: 'unknown' };
      if (isClosed(project)) return { kind: 'closed' };
      if (!isAccepting(project)) return { kind: 'paused' };
      try {
        return await receive(project, submission, 'forwarded', { onReceived });
      } catch (error) {
        // Paused or closed while the report waited for the project's lock.
        if (error instanceof FeedbackProjectPausedError) {
          return { kind: 'paused' };
        }
        if (error instanceof FeedbackProjectClosedError) {
          return { kind: 'closed' };
        }
        throw error;
      }
    },

    async page(slug, invite) {
      const project = await findFeedbackProjectBySlug(database, slug);
      if (!project) return { kind: 'unknown' };
      if (isClosed(project)) return { kind: 'closed' };
      if (
        invite !== undefined &&
        FEEDBACK_PLACEMENT_LABEL_PATTERN.test(invite)
      ) {
        await recordPlacementView(database, {
          orgId: project.orgId,
          workspaceId: project.workspaceId,
          projectId: project.projectId,
          label: invite,
          day: now().toISOString().slice(0, 10),
        });
      }
      return { kind: 'open', card: cardOf(project) };
    },

    async reportSchema(slug) {
      await openProject(slug);
      return reportSchema;
    },

    async submit(slug, submission, signature) {
      const project = await openProject(slug);
      if (!isAccepting(project)) throw new FeedbackProjectPausedError();
      if (signature === undefined) {
        if (project.signedOnly) throw new FeedbackSignatureRequiredError();
        if (submission.metadata !== undefined) {
          throw new FeedbackMetadataNeedsSignatureError();
        }
        return receive(project, submission, 'endpoint');
      }
      const secrets = await listLiveSigningSecrets(database, {
        orgId: project.orgId,
        workspaceId: project.workspaceId,
        projectId: project.projectId,
      });
      const signedWith = signingSecretOf(signature, secrets, now());
      if (signedWith === null) throw new FeedbackSignatureInvalidError();
      return receive(project, submission, 'forwarded', { signedWith });
    },

    async submitForm(slug, values) {
      const project = await findFeedbackProjectBySlug(database, slug);
      if (!project) return { kind: 'unknown' };
      if (isClosed(project)) return { kind: 'closed' };
      const card = cardOf(project);
      if (!isAccepting(project)) return { kind: 'paused', card };
      // Nothing a page sends is signed.
      if (project.signedOnly) return { kind: 'signed_only', card };
      // A form posts text: the test mode's hidden field says `true`. Any
      // other value is left for the schema to refuse like every bad field.
      const { test, ...rest } = values;
      const parsed = feedbackReportSubmissionSchema.safeParse(
        test === 'true' ? { ...rest, test: true } : values,
      );
      if (!parsed.success) {
        return { kind: 'invalid', card, error: parsed.error };
      }
      try {
        const outcome = await receive(project, parsed.data, 'hosted_form');
        return outcome.kind === 'limit_reached'
          ? {
              kind: 'limit_reached',
              card,
              retryAfterSeconds: outcome.retryAfterSeconds,
            }
          : { kind: 'received', card, receipt: outcome.receipt };
      } catch (error) {
        // Paused, suspended, made signed-only or closed while the report
        // waited for the project's lock: say what the project is now.
        if (error instanceof FeedbackProjectPausedError) {
          return { kind: 'paused', card: { ...card, accepting: false } };
        }
        if (error instanceof FeedbackSignatureRequiredError) {
          return { kind: 'signed_only', card: { ...card, signedOnly: true } };
        }
        if (error instanceof FeedbackProjectClosedError)
          return { kind: 'closed' };
        throw error;
      }
    },
  };
}
