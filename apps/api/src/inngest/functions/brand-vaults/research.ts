import { createHash } from 'node:crypto';
import type { CaptureRequestUrl } from '@agentrail/contracts';
import { StepError, type Inngest } from 'inngest';
import { z } from 'zod';

import { TOP_PRODUCTS, WORKFLOWS_PER_PRODUCT } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { compactAlphanumeric } from '../../../domain/text-normalize.js';
import { readinessWorkAvailable } from '../../../modules/agent-readiness/index.js';
import { ORGANIZATION_RUNS_STOPPED } from '../../../modules/auth-sync-operations/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  entityIdentity,
  type Candidate,
  type EntityRef,
  type PackageRecord,
} from '../../../modules/brand-vaults/research/candidate.js';
import {
  modelChecked,
  modelCheckedFor,
  readsPage,
  unreached,
} from '../../../modules/brand-vaults/research/decider.js';
import {
  alternativesWithoutMarkers,
  withoutMarker,
} from '../../../modules/brand-vaults/research/edge-markers.js';
import { POINT_STATES } from '../../../modules/brand-vaults/research/extraction.js';
import {
  competitorHomepages,
  hostLlmsTxtUrls,
} from '../../../modules/brand-vaults/research/discover.js';
import {
  heldKey,
  type HeldKey,
} from '../../../modules/brand-vaults/research/gaps.js';
import { linkKeyVariables } from '../../../modules/brand-vaults/research/key-variables.js';
import { urlHost } from '../../../modules/brand-vaults/research/readers/parse.js';
import {
  OutsideResearchDroppedError,
  alternativeSites,
  checkAlternatives,
  checkWordings,
  directRunFeedbackDomains,
  dropCounts,
  outsideChecked,
  outsideQuestions,
  outsideReads,
  outsideUnreached,
  rekeyCompetitors,
  runCredit,
  runFeedbackQuestion,
  websiteHost,
  wordingPagesToCopy,
  wordingsUnreached,
  type OutsideAsked,
  type OutsideDrop,
  type OutsideLine,
  type PlannedWording,
} from '../../../modules/brand-vaults/research/outside.js';
import type {
  AlternativesProcessor,
  AlternativesQuestion,
  AlternativeValue,
  WordingSearch,
} from '../../../ports/brand-research.js';
import { BrandResearchError } from '../../../ports/provider-failure.js';
import {
  companySurfaceUrls,
  companySurfacesRead,
  JOB_LISTER_STATES,
  PROFILE_STATES,
  SITE_READER_STATES,
  STEPS_STATES,
  STEP_SURFACE_LINKS,
  companyNames,
  lowerCaseIds,
  numberedSources,
  profileCandidates,
  quoteNumberedSources,
  quoteSources,
  siteReaderCandidates,
  stepsCandidates,
  topJobs,
  type FoundJob,
  type LineUnderstanding,
  type ProfileProduct,
} from '../../../modules/brand-vaults/research/lists.js';
import { attemptsRequestedEvent } from '../../../modules/brand-vaults/attempts/index.js';
import type { ReaderParseError } from '../../../modules/brand-vaults/research/readers/parse.js';
import {
  BrandVaultCaptureFailedError,
  BrandVaultSiteUnreadableError,
  CAPTURE_WAIT_SECONDS,
  RESEARCH_FAILED_CAUSE,
  SITE_UNREADABLE_CAUSE,
  documentReads,
  probeReleases,
  extractionChecked,
  extractionReads,
  listDocuments,
  COMPETITOR_PAGE_KIND,
  WORDING_COPY_KIND,
  WORDING_PAGE_KIND,
  readFailed,
  understandingDocuments,
  type ExtractionJob,
  type PublishOutcome,
  type ResearchService,
  type RoundDocument,
  type RunStart,
  type TriggerInput,
  type VerifiedCompetitors,
} from '../../../modules/brand-vaults/research/research-service.js';
import {
  CAPTURE_REPORTED,
  captureRequestedEvent,
  PROBE_REPORTED,
  RESEARCH_ENDED,
  RESEARCH_REQUESTED,
  VERSION_PUBLISHED,
  researchRequestedSchema,
  type ResearchEnded,
  type VersionPublished,
} from '../../../modules/brand-vaults/version-events.js';
import type { CapturePath } from '../../../modules/brand-vaults/capture-service.js';
import {
  PROBE_UNCLAIMED_SECONDS,
  probeCaptureUrl,
  UnclaimedProbeError,
} from '../../../modules/simulations/probe-service.js';
import {
  CONNECTION_COMPLETED,
  RELEASE_PUBLISHED,
  connectionResearchDataSchema,
} from '../../../modules/integrations/index.js';
import {
  RESEARCH_REQUESTED as ONBOARDING_RESEARCH_REQUESTED,
  onboardingStageRequestedSchema,
  setupFinishedEvent,
} from '../../../modules/onboarding/stage-events.js';
import {
  reportException,
  type Telemetry,
} from '../../../observability/reporter.js';
import type { BlockedPageError } from '../../../ports/blocked-pages.js';
import type { BrandVaultModels } from '../../../ports/brand-vault-model.js';
import { spendFor, type SpendAttribution } from '../../../ports/model-spend.js';
import { WikidataError } from '../../../ports/wikidata-entities.js';
import { LIST_LAYOUTS } from '../../../prompts/brand-vaults/list-prompts.js';
import {
  siteReaderAnswerSchema,
  siteReaderMessages,
  siteReaderOutputSchema,
} from '../../../prompts/brand-vaults/site-reader.js';
import {
  PROFILE_ANSWER_SCHEMA,
  PROFILE_MODEL,
  PROFILE_OUTPUT_SCHEMA,
  profileMessages,
} from '../../../prompts/brand-vaults/profile.js';
import {
  STEPS_ANSWER_SCHEMA,
  STEPS_MODEL,
  STEPS_OUTPUT_SCHEMA,
  stepsMessages,
} from '../../../prompts/brand-vaults/steps.js';
import {
  VALIDATE_COMPETITOR_ANSWER_SCHEMA,
  VALIDATE_COMPETITOR_MODEL,
  VALIDATE_COMPETITOR_OUTPUT_SCHEMA,
  validateCompetitorMessages,
} from '../../../prompts/brand-vaults/validate-competitor.js';
import { EventContractError } from '../../event-contract-error.js';
import {
  MAX_POLLS,
  POLL_INTERVAL_SECONDS,
  type ResearchProviderResult,
  type createBrandVaultResearchProviderFunction,
} from './research-provider.js';
import {
  listLineJobs,
  resolveNames,
  understandingAsks,
} from './research-understanding.js';
import {
  BrandVaultModelAnswerError,
  droppedQuestionNote,
  extractionAsks,
  extractionCall,
  extractionStep,
  failedPageNote,
  readAnswer,
  schemaProblems,
} from './research-questions.js';

/**
 * Generation's gates send this when a known-good run of a capability fails, whatever the failure. The workflows design owns the event; this
 * is the shape the Brand Vault reads from it. Surface, operation and status
 * are the failed attempt at the step the run stopped at, all null when it
 * tried nothing that failed there or reached every step without doing the
 * job; research reads only the capability.
 */
export const KNOWN_GOOD_FAILED = 'workflows/known-good.failed';

export const knownGoodFailedSchema = z
  .object({
    schemaVersion: z.literal(1),
    orgId: z.uuid(),
    workspaceId: z.uuid(),
    versionId: z.uuid(),
    capabilityKey: z.string().min(1),
    surface: z.string().nullable(),
    operation: z.string().nullable(),
    status: z.union([z.int(), z.string()]).nullable(),
  })
  .strict();

/** How long one wait for a capture report lasts: the request's budget and buffer. */
const CAPTURE_WAIT = `${String(CAPTURE_WAIT_SECONDS)}s`;

/**
 * How long one wait for another run of the workspace to end lasts: the
 * longest a run can take. A full run has at most seven capture rounds (seed,
 * round 1, other hosts' llms.txt, round 1's follow-up, section files, cited
 * pages, round 2). Budget another capture round for install probes, whose
 * wait is shorter, and one research stage whose provider parts run
 * side by side, each polling up to 180 times, 10 seconds apart:
 * 8 × 2,400 s + 1,800 s = 21,000 s. The run
 * checks again after every wait, so this bounds only how late a lost
 * `research.ended` is noticed, never how long a run may wait.
 */
const CAPTURE_ROUNDS_IN_A_RUN = 8;
const RUN_WAIT = `${String(
  CAPTURE_ROUNDS_IN_A_RUN * CAPTURE_WAIT_SECONDS +
    MAX_POLLS * POLL_INTERVAL_SECONDS,
)}s`;

/**
 * The namespace of research run row ids. A run's row id is the UUIDv5 of its
 * Inngest run id under this namespace, so `onFailure` derives the same id
 * from the failure event's `run_id` and fails exactly that row.
 */
const RESEARCH_RUN_NAMESPACE = '576d8354-7460-4cea-b7c0-f27a61ffdd5b';

/** A name-based UUID, version 5 (RFC 9562 §5.5): SHA-1 of namespace and name. */
function nameBasedUuid(name: string, namespace: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

/** The `brand_research_runs` row id of the Inngest run `inngestRunId`. */
/**
 * A blocked page context.dev could not read either, and asking again cannot
 * help: the research service calls this only for a failure no retry fixes.
 * A refused key looks the same as an unreadable page, so each one is logged
 * at error with the error and reported.
 */
export function reportBlockedPageFailure(
  inngest: Inngest,
  telemetry: Telemetry,
) {
  return (error: BlockedPageError) => {
    inngest.logger.error(
      { err: error },
      'A blocked page stayed blocked: context.dev could not read it',
    );
    reportException(telemetry, error);
  };
}

export function researchRunRowId(inngestRunId: string): string {
  return nameBasedUuid(inngestRunId, RESEARCH_RUN_NAMESPACE);
}

export type ParsedTrigger = {
  readonly scope: { readonly orgId: string; readonly workspaceId: string };
  readonly input: TriggerInput;
  readonly runFeedback?: {
    readonly name: string;
    readonly simulationRunId: string;
    /** The sites the run's final answer cited; none on an event sent before judging read them. */
    readonly citedHosts: readonly string[];
  };
};

/** The scope and trigger of a research run's event, read by its schema. */
export function parseTrigger(event: {
  name: string;
  data: unknown;
}): ParsedTrigger {
  const fail = (cause: z.ZodError) =>
    new EventContractError('Brand Vault research contract failed', { cause });
  // Each event carries more than its scope; the scope is spread into strict
  // events (version.published, research.ended), so it names its two fields.
  const scopeOf = (data: { orgId: string; workspaceId: string }) => ({
    orgId: data.orgId,
    workspaceId: data.workspaceId,
  });
  if (event.name === ONBOARDING_RESEARCH_REQUESTED) {
    const parsed = onboardingStageRequestedSchema.safeParse(event.data);
    if (!parsed.success) throw fail(parsed.error);
    return { scope: scopeOf(parsed.data), input: { trigger: 'first_fill' } };
  }
  if (event.name === KNOWN_GOOD_FAILED) {
    const parsed = knownGoodFailedSchema.safeParse(event.data);
    if (!parsed.success) throw fail(parsed.error);
    return {
      scope: scopeOf(parsed.data),
      input: {
        trigger: 'known_good_failed',
        capabilityKey: parsed.data.capabilityKey,
      },
    };
  }
  if (event.name === CONNECTION_COMPLETED || event.name === RELEASE_PUBLISHED) {
    const parsed = connectionResearchDataSchema.safeParse(event.data);
    if (!parsed.success) throw fail(parsed.error);
    return { scope: scopeOf(parsed.data), input: { trigger: 'connection' } };
  }
  const parsed = researchRequestedSchema.safeParse(event.data);
  if (!parsed.success) throw fail(parsed.error);
  const scope = scopeOf(parsed.data);
  if (parsed.data.trigger === 'run_feedback')
    return {
      scope,
      input: { trigger: 'run_feedback' },
      runFeedback: {
        name: parsed.data.name,
        simulationRunId: parsed.data.simulationRunId,
        // An event sent before judging read the cited sites names none.
        citedHosts: parsed.data.citedHosts ?? [],
      },
    };
  return { scope, input: { trigger: parsed.data.trigger } };
}

/** The addresses an alternative's own sites are captured at, with their kind. */
function siteUrls(
  sites: readonly { host: string | null; page: string | null }[],
): [string, string][] {
  return sites.flatMap(({ host, page }) => [
    ...(host === null
      ? []
      : [[`https://${host}/`, 'competitor_homepage'] as [string, string]]),
    ...(page === null
      ? []
      : [[page, COMPETITOR_PAGE_KIND] as [string, string]]),
  ]);
}

/**
 * One research run for one workspace:
 * begin, capture rounds, discover, read, the list questions (profile, jobs,
 * steps), research, resolve, decide, publish, send-published, end. Every database call runs in a step; no
 * transaction spans a step and none holds a network call.
 */
/** Internal signal thrown outside a step when the org or workspace is no longer live. */
class WorkspaceNotLiveStop extends Error {
  override readonly name = 'WorkspaceNotLiveStop';
}

const WORKSPACE_NOT_LIVE = { __argusWorkspaceNotLive: true } as const;

export function createBrandVaultResearchFunction(
  inngest: Inngest,
  input: {
    readonly research: ResearchService;
    readonly providerFunction: ReturnType<
      typeof createBrandVaultResearchProviderFunction
    >;
    /**
     * Each question's adapter -- the list, resolve and help questions --
     * each called inside `step.ai.wrap`, recording its spend against the
     * work it is asked for.
     */
    readonly modelsFor: (spend: SpendAttribution) => BrandVaultModels;
    /** The wording search; absent when its provider's key isn't set. */
    readonly wordings?: WordingSearch;
    /** The processor the alternatives question runs on (configuration). */
    readonly alternativesProcessor: AlternativesProcessor;
    /** Where a dropped model question is reported. */
    readonly telemetry: Telemetry;
    /**
     * `sandbox`: each capture request is asked of its sandbox by event; `worker`: the readiness worker claims it.
     */
    readonly capturePath: CapturePath;
  },
) {
  const { research, providerFunction, modelsFor } = input;
  const dropped = droppedQuestionNote(inngest, input.telemetry);
  const failedPage = failedPageNote(inngest, input.telemetry);

  return inngest.createFunction(
    {
      id: 'brand-vault-research',
      retries: 4,
      // At most four runs' steps overall, and one step per workspace at a
      // time, kept from onboarding's research. Inngest limits steps,
      // not runs (a wait or an invoke holds no slot), so one run per
      // workspace is begin's own check and wait; this keeps that check and
      // its insert from interleaving with another run's.
      concurrency: [{ limit: 4 }, { limit: 1, key: 'event.data.workspaceId' }],
      triggers: [
        { event: ONBOARDING_RESEARCH_REQUESTED },
        { event: RESEARCH_REQUESTED },
        { event: KNOWN_GOOD_FAILED },
        { event: CONNECTION_COMPLETED },
        { event: RELEASE_PUBLISHED },
      ],
      cancelOn: [
        {
          event: ORGANIZATION_RUNS_STOPPED,
          if: 'async.data.orgId == event.data.orgId',
        },
      ],
      onFailure: async ({ event, step }) => {
        const original = event.data.event as { name: string; data: unknown };
        const { scope, input: trigger } = parseTrigger(original);
        // A person's edit has no run row: its failure is in the log and
        // Sentry only, through the failed-job reporter.
        if (trigger.trigger === 'person') return;
        const error = event.data.error as { name?: string };
        const cause =
          error.name === 'BrandVaultSiteUnreadableError'
            ? SITE_UNREADABLE_CAUSE
            : RESEARCH_FAILED_CAUSE;
        const runId = researchRunRowId(event.data.run_id);
        await step.run('fail-run', () =>
          withDatabaseErrorTranslation(() =>
            research.failRun({ ...scope, runId }, cause),
          ),
        );
        const ended: ResearchEnded = { schemaVersion: 1, ...scope, runId };
        await step.sendEvent('send-ended', {
          name: RESEARCH_ENDED,
          data: ended,
        });
      },
    },
    async ({ event, step: rawStep, runId: inngestRunId }) => {
      const { scope, input: trigger, runFeedback } = parseTrigger(event);
      const db = <T>(work: () => Promise<T>) =>
        withDatabaseErrorTranslation(work);
      // Every LLM step checks that the organization is still active and the
      // workspace undeleted before spending tokens; checked inside the existing
      // AI step so no extra Inngest steps or replays are added, and an inactive
      // tenant stops cleanly without triggering Inngest retries.
      const step: typeof rawStep = {
        ...rawStep,
        ai: {
          ...rawStep.ai,
          wrap: (async (
            id: string,
            fn: (...args: never[]) => unknown,
            ...args: unknown[]
          ) => {
            const result = await (
              rawStep.ai.wrap as (...callArgs: unknown[]) => Promise<unknown>
            )(
              id,
              async (...callArgs: never[]) => {
                const live = await db(() => research.isLive(scope));
                if (!live) return WORKSPACE_NOT_LIVE;
                return fn(...callArgs);
              },
              ...args,
            );
            if (
              typeof result === 'object' &&
              result !== null &&
              '__argusWorkspaceNotLive' in result
            ) {
              throw new WorkspaceNotLiveStop();
            }
            return result;
          }) as typeof rawStep.ai.wrap,
        },
      };

      /**
       * Wait for another of the workspace's runs to end. A run that ended
       * before this wait began, or an event whose send failed, costs only
       * the timeout: the waiting step checks again after every wait.
       */
      const waitForRunEnded = (id: string) =>
        step.waitForEvent(id, {
          event: RESEARCH_ENDED,
          timeout: RUN_WAIT,
          if: `async.data.workspaceId == '${scope.workspaceId}'`,
        });

      /**
       * Begin, or wait while another of the workspace's runs is in progress
       * and check again: a run may have started while this one
       * waited. A connection run before the workspace's first version is
       * skipped: no row, nothing published, because the first fill reads
       * GitHub itself and a connection made during Setup must not publish
       * a version before Finish Setup.
       */
      const begin = async (): Promise<
        | { readonly kind: 'skipped' }
        | { readonly kind: 'started'; readonly start: RunStart }
      > => {
        const rowId = researchRunRowId(inngestRunId);
        for (let check = 0; ; check += 1) {
          const suffix = check === 0 ? '' : `-${String(check)}`;
          // Sequential: each check follows the wait before it.
          // eslint-disable-next-line no-await-in-loop
          const begun = await step.run(`begin${suffix}`, () =>
            db(async () => {
              if (
                trigger.trigger === 'connection' &&
                !(await research.hasPublishedVersion(scope))
              )
                return { kind: 'skipped' as const };
              return research.begin(scope, trigger, rowId, inngestRunId);
            }),
          );
          if (begun.kind !== 'waiting') return begun;
          // eslint-disable-next-line no-await-in-loop
          await waitForRunEnded(`wait-run-ended-${String(check)}`);
        }
      };
      const begun = await begin();
      if (begun.kind === 'skipped') {
        inngest.logger.info(
          { event: event.name },
          'Brand Vault connection research skipped: no published version yet',
        );
        return { kind: 'skipped' as const };
      }
      const { start } = begun;

      const send = async (published: PublishOutcome) => {
        if (published.kind === 'published') {
          const data: VersionPublished = {
            schemaVersion: 1,
            ...scope,
            versionId: published.versionId,
            trigger: trigger.trigger,
          };
          await step.sendEvent('send-published', {
            name: VERSION_PUBLISHED,
            data,
          });
        } else if (
          (trigger.trigger === 'first_fill' || trigger.trigger === 'admin') &&
          start.runId !== null
        ) {
          // A run a person started emails even when it changed nothing; with
          // no version, generation never runs to send it (the user,
          // 2026-11-07).
          await step.sendEvent(
            'send-setup-finished',
            setupFinishedEvent(scope, { researchRunId: start.runId }),
          );
        }
        return published;
      };
      const publishAndSend = async () =>
        send(
          await step.run('publish', () =>
            db(() => research.publish(scope, start.runId)),
          ),
        );

      if (start.runId === null) {
        // A person's edit: its publish step checks that no run of the
        // workspace is in progress, so no run's begin comes between the
        // check and the version. While one is, it waits and checks again.
        for (let check = 0; ; check += 1) {
          const suffix = check === 0 ? '' : `-${String(check)}`;
          // Sequential: each check follows the wait before it.
          // eslint-disable-next-line no-await-in-loop
          const published = await step.run(`publish${suffix}`, () =>
            db(() => research.publishPersonEdit(scope)),
          );
          if (published.kind !== 'waiting') {
            // eslint-disable-next-line no-await-in-loop
            await send(published);
            return { kind: published.kind };
          }
          // eslint-disable-next-line no-await-in-loop
          await waitForRunEnded(`wait-publish-run-ended-${String(check)}`);
        }
      }
      const runId = start.runId;
      const { company } = start;
      const models = modelsFor(spendFor.researchRun(scope, runId));
      const documents: RoundDocument[] = [];
      /** What this run asked of its sources: the decider's checked keys. */
      const checked: string[] = [];
      /**
       * What this run's questions read, asked or not: with the documents it
       * asked for, a full run's `reads` keys (decider.ts).
       */
      const reads: string[] = [];
      /** Each list question this run answered, with the pages it read. */
      const answeredQuestions: {
        question: string;
        pages: { url: string; sha256: string }[];
      }[] = [];
      /** The docs pages each job a job lister answered this run cited for it. */
      const listedJobs: { jobKey: string; pages: readonly string[] }[] = [];
      const asked = new Set<string>();
      let round = 0;

      /** End the run, then tell any run of the workspace waiting on it. */
      const end = async () => {
        await step.run('end', () =>
          db(() => research.endRun({ ...scope, runId }, documents)),
        );
        const ended: ResearchEnded = { schemaVersion: 1, ...scope, runId };
        await step.sendEvent('send-ended', {
          name: RESEARCH_ENDED,
          data: ended,
        });
      };

      /**
       * A step whose source the run can do without. Inngest retries it as
       * any step; once its retries run out, `step.run` rejects with
       * StepError, and the run goes on with nothing from it. The
       * failed-job reporter's onStepError has already reported that last
       * failure, with the step's own error, so it is not reported here:
       * this body runs again on every later request of the run, and a report
       * here was sent once per request.
       */
      const optionalStep = async <R>(
        message: string,
        run: () => Promise<readonly R[]>,
      ): Promise<readonly R[]> => {
        try {
          return await run();
        } catch (error: unknown) {
          if (!(error instanceof StepError)) throw error;
          inngest.logger.error({ err: error, stepId: error.stepId }, message);
          return [];
        }
      };

      /**
       * A document a reader accepted but could not parse: that reader reads
       * nothing from it and the run goes on with the rest. The same bytes
       * fail the same way every time, so it is logged and reported, every
       * time, and never retried.
       */
      const unparsable = (error: ReaderParseError) => {
        inngest.logger.error({ err: error }, 'Brand Vault document not parsed');
        reportException(input.telemetry, error);
      };

      /** Every read stage's code readers, recorded as asked. */
      const readStage = async (
        id: string,
        readDocuments: readonly RoundDocument[],
      ) => {
        const read = await step.run(id, () =>
          db(() =>
            research.read(scope, {
              company,
              documents: readDocuments,
              unparsable,
            }),
          ),
        );
        checked.push(...read.checked);
        return read;
      };

      /** One capture round: insert, then wait and read until it ended. */
      const capture = async (urls: readonly CaptureRequestUrl[]) => {
        const n = round;
        round += 1;
        const wanted = urls.filter(({ url }) => !asked.has(url));
        wanted.forEach(({ url }) => asked.add(url));
        if (wanted.length === 0) return [];
        const requested = await step.run(`capture-${String(n)}`, () =>
          db(() =>
            research.requestCaptures(
              { ...scope, runId },
              wanted,
              trigger.trigger,
            ),
          ),
        );
        const found: RoundDocument[] = [...requested.reused];
        if (requested.kind === 'requested') {
          const reused = new Set(requested.reused.map(({ url }) => url));
          const remaining = wanted.filter(({ url }) => !reused.has(url));
          if (input.capturePath === 'worker')
            await step.sendEvent(
              `wake-readiness-for-capture-${String(n)}`,
              readinessWorkAvailable,
            );
          for (let wait = 0; ; wait += 1) {
            const suffix =
              wait === 0 ? String(n) : `${String(n)}-${String(wait)}`;
            // On `sandbox`, the request is asked of its sandbox before every
            // wait, after the insert's step so a failed send never inserts
            // twice. The event's id is the request's, so Inngest drops every
            // ask after the first; one still waiting from before the setting
            // became `sandbox` is asked by its first.
            if (input.capturePath === 'sandbox')
              // eslint-disable-next-line no-await-in-loop
              await step.sendEvent(
                `ask-capture-${suffix}`,
                captureRequestedEvent({
                  ...scope,
                  captureRequestId: requested.requestId,
                  researchRunId: runId,
                }),
              );
            // A report that committed before this wait began, or an event
            // whose send failed, costs only the timeout: the row is read
            // after every wait.
            // eslint-disable-next-line no-await-in-loop
            await step.waitForEvent(`wait-capture-${suffix}`, {
              event: CAPTURE_REPORTED,
              timeout: CAPTURE_WAIT,
              if: `async.data.captureRequestId == '${requested.requestId}'`,
            });
            // eslint-disable-next-line no-await-in-loop
            const state = await step.run(`read-capture-${suffix}`, () =>
              db(() =>
                research.readCaptureRound(
                  { ...scope, requestId: requested.requestId },
                  remaining,
                ),
              ),
            );
            if (state.kind === 'failed')
              throw new BrandVaultCaptureFailedError(
                `Capture round ${String(n)} ended for our reason: ${state.cause}`,
              );
            if (state.kind === 'ended') {
              // The company's own pages the site refused our collector are
              // read through context.dev instead (decision F, 2026-11-08).
              const unblocked = state.documents.some(
                ({ status }) => status === 'blocked',
              )
                ? // eslint-disable-next-line no-await-in-loop
                  await step.run(`read-blocked-${String(n)}`, () =>
                    db(() =>
                      research.readBlocked({
                        company,
                        documents: state.documents,
                      }),
                    ),
                  )
                : state.documents;
              found.push(...unblocked);
              break;
            }
          }
        }
        documents.push(...found);
        return found;
      };

      /**
       * The install probes of the CLI releases the candidates name: inserted or found, then read and waited on
       * until each ended. Read before every wait: a release another
       * workspace's research already probed has ended, and a report that
       * committed before a wait began costs only its timeout. Each ended
       * probe's help outputs are this round's documents.
       */
      const probe = async (
        candidates: readonly Candidate[],
        packages: readonly PackageRecord[],
      ) => {
        const releases = await step.run('probe', () =>
          db(() =>
            research.requestProbes(scope, {
              candidates,
              documents,
              company,
              packages,
            }),
          ),
        );
        if (releases.length === 0) {
          // Missing runner capacity gives no evidence that a CLI lost commands.
          if (probeReleases(candidates).length > 0)
            reads.push(...POINT_STATES['cli-command'].map(unreached));
          return [];
        }
        for (let wait = 0; ; wait += 1) {
          const suffix = wait === 0 ? '' : `-${String(wait)}`;
          // eslint-disable-next-line no-await-in-loop
          const state = await step.run(`read-probes${suffix}`, async () => {
            const read = await db(() => research.readProbes(releases));
            for (const unclaimed of read.unclaimed) {
              const error = new UnclaimedProbeError(unclaimed);
              inngest.logger.error(
                { err: error, probeId: unclaimed.id },
                'Install probe ended unclaimed',
              );
              reportException(input.telemetry, error);
            }
            return read;
          });
          const [unended] = state.unended;
          if (unended === undefined) {
            documents.push(...state.documents);
            // A release whose probe ended with no help output (unclaimed, or
            // its install failed): which commands it has is not known, so
            // no command is retired this run.
            const helpless = releases.some((release) => {
              const help = probeCaptureUrl(release, []);
              const prefix = help.slice(0, -'--help'.length);
              return !state.documents.some(({ url }) => url.startsWith(prefix));
            });
            if (helpless)
              reads.push(...POINT_STATES['cli-command'].map(unreached));
            return state.documents;
          }
          // eslint-disable-next-line no-await-in-loop
          await step.waitForEvent(`wait-probe${suffix}`, {
            event: PROBE_REPORTED,
            timeout: `${String(PROBE_UNCLAIMED_SECONDS)}s`,
            if: `async.data.probeId == '${unended}'`,
          });
        }
      };

      /**
       * The `--help` outputs' command question, one `step.ai.wrap` step per
       * set of bytes: the one per-document question left. The commands an
       * answered output states are recorded as asked.
       */
      const extract = async (
        jobs: readonly ExtractionJob[],
      ): Promise<Candidate[]> => {
        const calls = extractionAsks(jobs).flatMap((ask) => {
          const call = extractionCall(
            { research, model: models.extraction, dropped },
            { ask, company, workspaceId: scope.workspaceId },
          );
          return call === undefined ? [] : [{ ask, call }];
        });
        const found = await Promise.all(
          calls.map(async ({ ask, call }) => {
            const outcome = await extractionStep(
              () => step.ai.wrap(call.id, call.run, call.asked),
              failedPage,
            );
            return { ask, outcome };
          }),
        );
        reads.push(...extractionReads(jobs));
        // A help question that failed or was dropped: the commands its
        // output states are not known, and a stored command may cite an
        // older release's output this run did not read, so none is retired.
        for (const { ask, outcome } of found)
          if (outcome.kind !== 'answered')
            reads.push(...POINT_STATES[ask.point].map(unreached));
        checked.push(
          ...extractionChecked(
            jobs.map((job) => ({ point: job.point, url: job.document.url })),
            found.flatMap(({ ask, outcome }) =>
              outcome.kind === 'answered'
                ? ask.documents.map(({ url }) => ({ point: ask.point, url }))
                : [],
            ),
          ),
        );
        return found.flatMap(({ outcome }) =>
          outcome.kind === 'answered' ? outcome.candidates : [],
        );
      };

      /**
       * One alternatives question in its own child run. A failure ends only that line's part: its values stand.
       */
      const askAlternatives = async (
        stepId: string,
        question: AlternativesQuestion,
      ): Promise<AlternativeValue[] | null> => {
        try {
          const result: ResearchProviderResult = await step.invoke(stepId, {
            function: providerFunction,
            data: { question },
          });
          // A cited page may be the company's own, whose links the edge
          // marked for research's visit.
          return result.kind === 'answered'
            ? alternativesWithoutMarkers(result.values)
            : null;
        } catch (error: unknown) {
          // The child run failed for good (its retries ran out); its
          // failed-job reporter already reported it, so it is logged here.
          if (!(error instanceof StepError)) throw error;
          inngest.logger.error(
            { err: error, stepId },
            'Brand Vault alternatives question failed',
          );
          return null;
        }
      };

      /** A research failure kept as a value: logged and reported. */
      const researchFailed = (error: BrandResearchError, stepId: string) => {
        inngest.logger.error(
          { err: error, stepId },
          'Brand Vault outside research failed',
        );
        reportException(input.telemetry, error);
      };

      /**
       * One wording search in its own step. A busy Exa is thrown for
       * Inngest to retry (a search is a read); a refused request ends that
       * situation's part, reported, and so do retries that ran out: the
       * run still publishes.
       */
      const searchWording = async (
        planned: Pick<PlannedWording, 'stepId' | 'question'>,
      ) => {
        const search = input.wordings;
        if (search === undefined) return null;
        try {
          return await step.run(planned.stepId, async () => {
            try {
              const found = await search.search(planned.question);
              inngest.logger.info(
                { stepId: planned.stepId, costDollars: found.costDollars },
                'Brand Vault wording search answered',
              );
              return found.results.map(({ url, title, passages }) => ({
                url,
                title,
                passages: [...passages],
              }));
            } catch (error: unknown) {
              if (!(error instanceof BrandResearchError) || error.retriable)
                throw error;
              researchFailed(error, planned.stepId);
              return null;
            }
          });
        } catch (error: unknown) {
          if (!(error instanceof StepError)) throw error;
          inngest.logger.error(
            { err: error, stepId: planned.stepId },
            'Brand Vault wording search failed',
          );
          return null;
        }
      };

      /**
       * A full run's outside questions: one alternatives question per top
       * line and one wording search per situation of those lines, each
       * built by code. Every question built is recorded as
       * put, answered or not. With no known lines (the profile not
       * reached), nothing is asked and nothing stored is retired.
       */
      const askOutside = async (
        lines: readonly OutsideLine[] | null,
        candidates: readonly Candidate[],
      ): Promise<OutsideAsked> => {
        if (lines === null) {
          reads.push(...outsideUnreached());
          return { alternatives: [], wordings: [], namingQueries: 0 };
        }
        const questions = await step.run('outside-questions', () => {
          const built = outsideQuestions({
            company,
            lines,
            names: companyNames(company, candidates),
            processor: input.alternativesProcessor,
          });
          if (input.wordings === undefined && built.wordings.length > 0)
            researchFailed(
              new BrandResearchError(
                'exa',
                'provider_not_configured',
                'exa has no key configured',
              ),
              'outside-questions',
            );
          return built;
        });
        reads.push(...outsideReads(questions));
        const [alternatives, wordings] = await Promise.all([
          Promise.all(
            questions.alternatives.map(async ({ stepId, line, question }) => {
              const values = await askAlternatives(stepId, question);
              return values === null ? [] : [{ line, values }];
            }),
          ),
          Promise.all(
            questions.wordings.map(async (planned) => {
              const results = await searchWording(planned);
              return results === null
                ? []
                : [{ situation: planned.situation, results }];
            }),
          ),
        ]);
        return {
          alternatives: alternatives.flat(),
          wordings: wordings.flat(),
          namingQueries: questions.namingQueries.length,
        };
      };

      /**
       * The pages an outside answer names, for the capture round: each page
       * Parallel cited, each page Exa returned a passage from, and each
       * alternative's homepage. One URL is asked for once.
       */
      const outsideUrls = (
        outside: OutsideAsked,
        competitors: readonly string[],
      ): CaptureRequestUrl[] => {
        const urls = new Map<string, string>();
        for (const { values } of outside.alternatives)
          for (const { sources } of values)
            for (const { url } of sources)
              if (URL.canParse(url)) urls.set(url, 'cited');
        for (const { results } of outside.wordings)
          for (const { url, passages } of results)
            if (passages.length > 0 && URL.canParse(url) && !urls.has(url))
              urls.set(url, WORDING_PAGE_KIND);
        for (const homepage of competitorHomepages(competitors))
          if (!urls.has(homepage.url)) urls.set(homepage.url, homepage.kind);
        // Each alternative's own sub-domain homepage (firebase.google.com),
        // checked before its maker's homepage, and its maker page, checked
        // only where neither homepage names it (edge case 10).
        for (const [url, kind] of siteUrls(alternativeSites(outside, company)))
          if (!urls.has(url)) urls.set(url, kind);
        return [...urls].map(([url, kind]) => ({ url, kind }));
      };

      /**
       * Wording pages whose title and highlights none of them are in our
       * read (refused, or built in the browser), read again as the search
       * provider's own copy, kept beside ours. A refused request or retries
       * that ran out leave them as they were.
       */
      const readWordingCopies = async (outside: OutsideAsked) => {
        if (outside.wordings.length === 0) return;
        const copies = await optionalStep(
          'Brand Vault wording page copies not read',
          () =>
            step.run('read-wording-copies', async () => {
              // A page refused, or built in the browser so that none of its
              // title and highlights is in our read: the search provider's
              // own copy is read and checked as well.
              const pages = await research.outsidePages({
                urls: outside.wordings.flatMap(({ results }) =>
                  results.map(({ url }) => url),
                ),
                documents,
              });
              const urls = wordingPagesToCopy(outside.wordings, pages);
              if (urls.length === 0) return [];
              try {
                return await db(() => research.readWordingCopies({ urls }));
              } catch (error: unknown) {
                if (!(error instanceof BrandResearchError) || error.retriable)
                  throw error;
                researchFailed(error, 'read-wording-copies');
                return [];
              }
            }),
        );
        documents.push(...copies);
      };

      /**
       * The checker over what the round read: the values kept as
       * candidates, the scoped keys of the questions that answered, and
       * what was dropped, by reason.
       */
      const checkOutside = (
        outside: OutsideAsked,
        candidates: readonly Candidate[],
        lineNames: readonly (readonly [string, EntityRef])[],
      ) =>
        step.run('check-outside', async () => {
          const own = await db(() =>
            research.ownDomains(scope, { company, candidates }),
          );
          const pages = await research.outsidePages({
            urls: [
              ...outside.alternatives.flatMap(({ values }) =>
                values.flatMap(({ sources }) => sources.map(({ url }) => url)),
              ),
              ...outside.wordings.flatMap(({ results }) =>
                results.map(({ url }) => url),
              ),
            ],
            documents: documents.filter(
              ({ kind }) => kind !== WORDING_COPY_KIND,
            ),
          });
          const copies = await research.outsidePages({
            urls: outside.wordings.flatMap(({ results }) =>
              results.map(({ url }) => url),
            ),
            documents: documents.filter(
              ({ kind }) => kind === WORDING_COPY_KIND,
            ),
          });
          const alternatives = checkAlternatives({
            company,
            host: websiteHost(start.websiteUrl),
            names: companyNames(company, candidates),
            ownDomains: new Set(own),
            answers: outside.alternatives,
            lineNames: new Map(lineNames),
            pages,
          });
          const wordings = checkWordings({
            company,
            names: companyNames(company, candidates),
            answers: outside.wordings,
            pages,
            copies,
          });
          return {
            candidates: [...alternatives.candidates, ...wordings.candidates],
            checked: outsideChecked({
              alternatives: outside.alternatives,
              wordings: outside.wordings,
              pages,
              copies,
            }),
            dropped: [
              ...alternatives.dropped,
              ...wordings.dropped,
              ...Array.from({ length: outside.namingQueries }, () => ({
                provider: 'exa' as const,
                reason: 'names_company' as const,
              })),
            ],
          };
        });

      /**
       * What the checker and the homepage rule dropped this run, once, by
       * provider and reason, with no content.
       */
      const reportDropped = async (
        dropped: readonly OutsideDrop[],
        outsideDomains: readonly string[],
        verifiedDomains: readonly string[],
      ) => {
        const verified = new Set(verifiedDomains);
        const counts = dropCounts([
          ...dropped,
          ...outsideDomains
            .filter((domain) => !verified.has(domain))
            .map(() => ({
              provider: 'parallel' as const,
              reason: 'homepage_not_verified' as const,
            })),
        ]);
        if (Object.keys(counts).length === 0) return;
        await step.run('outside:dropped', () => {
          const error = new OutsideResearchDroppedError(counts);
          inngest.logger.warn(
            { err: error, counts },
            'Brand Vault outside research dropped values',
          );
          reportException(input.telemetry, error);
        });
      };

      const asks = understandingAsks({
        inngest,
        step,
        telemetry: input.telemetry,
      });
      const { askReply, askModel, askUnderstanding, rowsDropped } = asks;

      type Answered = Awaited<ReturnType<ResearchService['answeredSources']>>;
      /**
       * The bytes of these pages the vault's live model facts were drawn
       * from; none on a first fill, which has no stored vault to stand on.
       */
      const answeredSources = async (
        id: string,
        pages: readonly RoundDocument[],
      ): Promise<Answered> =>
        (trigger.trigger === 'weekly' ||
          trigger.trigger === 'admin' ||
          trigger.trigger === 'change') &&
        pages.length > 0
          ? step.run(id, () =>
              db(() =>
                research.answeredSources(scope, [
                  ...new Set(pages.map(({ url }) => url)),
                ]),
              ),
            )
          : [];

      /** The pages a question read, as their bytes. */
      const pagesOf = (pages: readonly RoundDocument[]) =>
        pages.flatMap(({ url, sha256 }) =>
          sha256 === null ? [] : [{ url, sha256 }],
        );
      /** A list question answered this run, recorded with its facts at decide. */
      const recordAnswer = (
        question: string,
        pages: readonly RoundDocument[],
      ) => {
        answeredQuestions.push({ question, pages: pagesOf(pages) });
      };
      type Newest = Awaited<ReturnType<ResearchService['answeredQuestions']>>;
      /**
       * The pages each question read in its newest answer; none on a first
       * fill, which has no stored vault to stand on.
       */
      const newestAnswers = async (
        id: string,
        questions: readonly string[],
      ): Promise<Newest> =>
        (trigger.trigger === 'weekly' ||
          trigger.trigger === 'admin' ||
          trigger.trigger === 'change') &&
        questions.length > 0
          ? new Map(
              await step.run(id, async () => [
                ...(await db(() =>
                  research.answeredQuestions(scope, questions),
                )),
              ]),
            )
          : new Map();
      /**
       * Whether a question's newest answer read exactly these pages, each at
       * the bytes it has now, or at bytes whose text without the edge's
       * markers is the same: then its stored facts stand and it is not
       * asked again. A dropped or failed question recorded no answer, so it
       * is asked again on the next run even when its pages have not changed.
       */
      const stands = async (
        id: string,
        newest: Newest,
        question: string,
        pages: readonly RoundDocument[],
      ) => {
        const read = newest.get(question);
        const now = pagesOf(pages);
        if (
          read === undefined ||
          now.length === 0 ||
          now.length !== pages.length ||
          read.length !== new Set(now.map(({ url }) => url)).size
        )
          return false;
        const moved: { document: RoundDocument; storedSha256: string }[] = [];
        for (const document of pages) {
          const stored = read.filter(({ url }) => url === document.url);
          const [first] = stored;
          if (first === undefined) return false;
          if (!stored.some(({ sha256 }) => sha256 === document.sha256))
            moved.push({ document, storedSha256: first.sha256 });
        }
        if (moved.length === 0) return true;
        const unchanged = await step.run(id, () =>
          research.unchangedPages(scope, moved),
        );
        return unchanged.length === moved.length;
      };
      const statedIn =
        (states: readonly HeldKey[]) => (source: Answered[number]) =>
          states.includes(heldKey(source.entity.kind, source.attribute));

      const checkedOn = (
        pages: readonly RoundDocument[],
        states: readonly HeldKey[],
      ) =>
        pages.flatMap(({ url }) =>
          states.map((held) => modelChecked(url, held)),
        );
      /** A question reads these pages for these facts, asked or standing. */
      const readOn = (
        pages: readonly RoundDocument[],
        states: readonly HeldKey[],
      ) => {
        reads.push(
          ...pages.flatMap(({ url }) =>
            states.map((held) => readsPage(url, held)),
          ),
        );
      };
      /** Questions that could not run: what they read is not known. */
      const notReached = (...states: (readonly HeldKey[])[]) => {
        reads.push(...states.flat().map(unreached));
      };
      const STEPS_READ = [...STEPS_STATES, ...STEP_SURFACE_LINKS];

      /**
       * What the questions answered this run asked of their pages, one per
       * product (jobs) or job (steps). A page another product's or job's
       * question did not answer this run (its stored facts stood, or its
       * question was dropped) is checked only for the facts of the one
       * whose question was answered, so the other's facts on that page are
       * not deleted as unstated. So is a page a live fact of another stored
       * owner cites, one this run did not ask at all: a job no longer among
       * the top ones keeps the steps it shares a page with a job asked again.
       */
      const checkedPerOwner = (
        parts: readonly {
          readonly owner: EntityRef;
          readonly pages: readonly RoundDocument[];
          readonly answered: boolean;
        }[],
        states: readonly HeldKey[],
        stored: readonly {
          readonly url: string;
          readonly owner: EntityRef;
        }[],
      ) => {
        const answeredOwners = new Set(
          parts
            .filter(({ answered }) => answered)
            .map(({ owner }) => entityIdentity(owner)),
        );
        const kept = new Set([
          ...parts
            .filter(({ answered }) => !answered)
            .flatMap(({ pages }) => pages.map(({ url }) => url)),
          ...stored
            .filter(({ owner }) => !answeredOwners.has(entityIdentity(owner)))
            .map(({ url }) => url),
        ]);
        return parts
          .filter(({ answered }) => answered)
          .flatMap(({ owner, pages }) =>
            pages.flatMap(({ url }) =>
              states.map((held) =>
                kept.has(url)
                  ? modelCheckedFor(url, held, owner)
                  : modelChecked(url, held),
              ),
            ),
          );
      };

      /** A job's steps question's key, as its answers are recorded. */
      const stepsQuestion = (jobKey: string) => `steps ${jobKey}`;

      /** One job's steps question over the pages its jobs answer cited. */
      const askSteps = (
        product: ProfileProduct,
        job: FoundJob,
        pages: readonly RoundDocument[],
      ) =>
        extractionStep(
          () =>
            step.ai.wrap(`steps:${product.key}:${job.key}`, async () => {
              const sources = await research.listSources(
                scope,
                pages.map((document) => ({
                  document,
                  label: 'docs page',
                })),
              );
              const json = await askModel(
                models.steps,
                `steps:${product.key}:${job.key}`,
                {
                  model: STEPS_MODEL.id,
                  ...stepsMessages({
                    company: company.name,
                    product: product.name,
                    job: job.name,
                    documents: quoteSources(sources),
                  }),
                  schema: STEPS_OUTPUT_SCHEMA,
                },
              );
              if (json === undefined) return { kind: 'dropped' as const };
              return {
                kind: 'answered' as const,
                candidates: stepsCandidates({
                  answer: STEPS_ANSWER_SCHEMA.parse(json),
                  job,
                  product,
                  sources,
                  company,
                }),
              };
            }),
          failedPage,
        );

      /**
       * A failed known-good run's job asked for its steps again, over the
       * pages its stored steps cite (captured as the run's seed).
       */
      const jobSteps = async (capabilityKey: string): Promise<Candidate[]> => {
        const stored = await step.run('stored-job', () =>
          db(() => research.storedJob(scope, capabilityKey)),
        );
        if (stored === null) return [];
        const pages = documents.filter(
          (document) =>
            document.status === 'read' &&
            stored.job.pages.includes(document.url),
        );
        if (pages.length === 0) return [];
        const outcome = await askSteps(stored.product, stored.job, pages);
        if (outcome.kind !== 'answered') return [];
        recordAnswer(stepsQuestion(capabilityKey), pages);
        // Another job's steps on one of these pages are not this answer's.
        const others = await step.run('answered-job-steps', () =>
          db(() =>
            research.answeredSources(scope, [
              ...new Set(pages.map(({ url }) => url)),
            ]),
          ),
        );
        checked.push(
          ...checkedPerOwner(
            [
              {
                owner: { kind: 'capability', key: capabilityKey },
                pages,
                answered: true,
              },
            ],
            STEPS_STATES,
            others.flatMap((source) =>
              statedIn(STEPS_STATES)(source) &&
              source.entity.kind === 'capability'
                ? [{ url: source.url, owner: source.entity }]
                : [],
            ),
          ),
        );
        return outcome.candidates;
      };

      /** The site reader's question key, as its answers are recorded. */
      const SITE_READER_QUESTION = 'site reader';
      /** A line's job-lister question key, as its answers are recorded. */
      const jobListerQuestion = (productKey: string) =>
        `job lister ${productKey}`;

      /**
       * The list stages (research redesign, 2026-11-08, and the
       * understanding, 2026-11-20). The profile reads the homepage, pricing
       * page and documentation index for the company, its products and their
       * surfaces, plans, claims and competitors. The site reader reads the
       * company's own pages for what each top line is, who uses it and the
       * situations that send a person to it; each top line's job lister then
       * lists its jobs from that understanding, its own pages, the indexes
       * and the homepage; each line's top five jobs' cited pages are captured
       * and asked for their steps. A question whose newest answer read the
       * same pages, at the same bytes or the same text without edge markers,
       * is not asked again: its stored facts stand (`stands`). A failed
       * or dropped question ends only its own part, and its pages count as
       * unasked, so nothing it would have stated is deleted.
       */
      const lists = async (
        // What this run's earlier reads found, whose company surfaces the
        // job lister lists beside each line's own.
        readBefore: readonly Candidate[],
      ): Promise<{
        readonly candidates: Candidate[];
        readonly topProduct: EntityRef | null;
        /**
         * The top lines with what the site reader said of each, which
         * outside research asks about; null when the profile was not
         * reached, so which lines the company has is not known.
         */
        readonly lines: readonly OutsideLine[] | null;
      }> => {
        const picked = listDocuments(documents, company);
        const profilePages = picked.profile.map(({ document }) => document);
        const indexPages = picked.index.map(({ document }) => document);
        const candidates: Candidate[] = [];
        let products: readonly ProfileProduct[];
        if (profilePages.length === 0) {
          notReached(
            PROFILE_STATES,
            SITE_READER_STATES,
            JOB_LISTER_STATES,
            STEPS_READ,
          );
          return { candidates, topProduct: null, lines: null };
        }
        const profileStands = await stands(
          'unchanged-profile-pages',
          await newestAnswers('answered-profile', ['profile']),
          'profile',
          profilePages,
        );
        readOn(profilePages, PROFILE_STATES);
        if (profileStands) {
          products = await step.run('stored-products', () =>
            db(() => research.storedProducts(scope)),
          );
        } else {
          const profile = await extractionStep(
            () =>
              step.ai.wrap('profile', async () => {
                const sources = await research.listSources(
                  scope,
                  picked.profile,
                );
                const json = await askModel(models.profile, 'profile', {
                  model: PROFILE_MODEL.id,
                  ...profileMessages({
                    domain: company.domain,
                    documents: quoteSources(sources),
                  }),
                  schema: PROFILE_OUTPUT_SCHEMA,
                });
                if (json === undefined) return { kind: 'dropped' as const };
                return {
                  kind: 'answered' as const,
                  ...profileCandidates({
                    answer: PROFILE_ANSWER_SCHEMA.parse(json),
                    sources,
                    company,
                  }),
                };
              }),
            failedPage,
          );
          if (profile.kind !== 'answered') {
            notReached(
              PROFILE_STATES,
              SITE_READER_STATES,
              JOB_LISTER_STATES,
              STEPS_READ,
            );
            return { candidates, topProduct: null, lines: null };
          }
          candidates.push(...profile.candidates);
          checked.push(...checkedOn(profilePages, PROFILE_STATES));
          recordAnswer('profile', profilePages);
          products = profile.products;
        }
        const top = products.slice(0, TOP_PRODUCTS);
        const [first] = top;
        const topProduct: EntityRef | null =
          first === undefined ? null : { kind: 'product', key: first.key };
        if (top.length === 0) return { candidates, topProduct, lines: [] };

        // A product the index lists as one page of its own (Dbcloud's
        // auth.md), and each line's own website page: read as the line's
        // own pages, captured before either question reads them.
        const files =
          indexPages.length === 0
            ? []
            : await step.run('section-files', () =>
                db(() =>
                  research.sectionFiles(scope, {
                    index: picked.index,
                    products: [...top],
                    company,
                  }),
                ),
              );
        await capture([
          ...files.flatMap(({ url }) =>
            url === null ? [] : [{ url, kind: 'llms_txt' as const }],
          ),
          ...top.flatMap(({ surfaces }) =>
            surfaces.flatMap(({ kind, url }) =>
              kind === 'website' ? [{ url, kind: 'page' as const }] : [],
            ),
          ),
        ]);
        const homepage = picked.profile.find(
          ({ label }) => label === 'homepage',
        )?.document;
        const menu =
          homepage === undefined
            ? []
            : await step.run('menu-pages', () =>
                research.menuPages(scope, { homepage, company }),
              );
        const understood = understandingDocuments({
          documents,
          company,
          products: top,
          menu,
          files,
        });
        const readerPages = understood.siteReader.map(
          ({ document }) => document,
        );
        const linePages = new Map(
          understood.lines.map(({ key, pages }) => [
            key,
            { picked: pages, pages: pages.map(({ document }) => document) },
          ]),
        );
        const readPage = (url: string) =>
          documents.find(
            (document) =>
              (document.url === url || document.finalUrl === url) &&
              document.status === 'read',
          );

        // The site reader: stands when the profile stands and it read these
        // pages last time; otherwise asked once for every top line.
        const readerStands =
          profileStands &&
          (await stands(
            'unchanged-site-reader-pages',
            await newestAnswers('answered-site-reader', [SITE_READER_QUESTION]),
            SITE_READER_QUESTION,
            readerPages,
          ));
        readOn(readerPages, SITE_READER_STATES);
        const names = companyNames(company, candidates);
        const lineNames = [...new Set(top.map(({ name }) => name))];
        const reader = readerStands
          ? null
          : await askUnderstanding('site-reader', (id, problems) =>
              step.ai.wrap(id, async () => {
                const sources = numberedSources(
                  await research.listSources(scope, understood.siteReader),
                );
                const ids = sources.map((source) => source.id);
                const [firstId] = ids;
                if (firstId === undefined)
                  return { kind: 'answered' as const, read: null };
                const reply = await askReply(models.siteReader.model, id, {
                  model: models.siteReader.modelId,
                  ...siteReaderMessages({
                    domain: company.domain,
                    lines: top.map(({ name, line }) => ({ name, line })),
                    documents: quoteNumberedSources(sources),
                    layout: LIST_LAYOUTS[models.siteReader.layout],
                    problems,
                  }),
                  schema: siteReaderOutputSchema(lineNames, ids),
                });
                const answer = readAnswer(reply, id);
                if (answer.kind === 'dropped')
                  return {
                    kind: 'rejected' as const,
                    reasons: [answer.error.message],
                  };
                const parsed = siteReaderAnswerSchema(lineNames, ids).safeParse(
                  lowerCaseIds(answer.json),
                );
                if (!parsed.success)
                  return {
                    kind: 'rejected' as const,
                    reasons: schemaProblems(parsed.error),
                  };
                const read = siteReaderCandidates({
                  answer: parsed.data,
                  sources,
                  products: top,
                  names,
                });
                rowsDropped(id, read.dropped);
                return {
                  kind: 'answered' as const,
                  // A situation naming the company is left out and asked
                  // again; the rows that pass stand.
                  reasons: read.reasons,
                  read: {
                    candidates: read.candidates,
                    understanding: [...read.understanding],
                  },
                };
              }),
            );
        const readerAnswer =
          reader?.kind === 'answered' ? reader.read : undefined;
        if (readerAnswer !== undefined && readerAnswer !== null) {
          candidates.push(...readerAnswer.candidates);
          checked.push(...checkedOn(readerPages, SITE_READER_STATES));
          recordAnswer(SITE_READER_QUESTION, readerPages);
        } else if (reader !== null) {
          notReached(SITE_READER_STATES);
          // Its situations are not known, so outside research builds no
          // wording question for them and retires none of their wordings.
          reads.push(...wordingsUnreached());
        }
        const answeredUnderstanding = new Map(
          readerAnswer?.understanding ?? [],
        );

        // What each line's job lister works from: this run's site reader, or
        // the stored understanding when it stands, or nothing when its
        // answer was lost (the job lister still runs).
        // Once per line: the job lister and outside research read the same.
        const understandings = new Map<string, Promise<LineUnderstanding>>();
        const understandingOf = (
          product: ProfileProduct,
        ): Promise<LineUnderstanding> => {
          const known = understandings.get(product.key);
          if (known !== undefined) return known;
          const found: Promise<LineUnderstanding> = readerStands
            ? step.run(`stored-understanding:${product.key}`, () =>
                db(() => research.storedUnderstanding(scope, product.key)),
              )
            : Promise.resolve(
                answeredUnderstanding.get(product.key) ?? {
                  category: null,
                  audiences: [],
                  situations: [],
                },
              );
          understandings.set(product.key, found);
          return found;
        };

        const allLinePages = [...linePages.values()].flatMap(
          ({ pages }) => pages,
        );
        // Read on every refresh, standing or not: the stored jobs on these
        // pages are also whose facts a job lister's answer must not judge.
        const jobsAnswered = await answeredSources(
          'answered-jobs',
          allLinePages,
        );
        const newestJobs = await newestAnswers(
          'answered-job-lister-questions',
          readerStands ? top.map(({ key }) => jobListerQuestion(key)) : [],
        );
        // The documents the company's surfaces were read from: the job
        // lister's answer is recorded with them beside the line's pages, so
        // a vault whose answer did not read them (before the company's
        // surfaces were listed) or whose openapi.json changed lists again.
        const surfaceUrls = companySurfaceUrls(readBefore, company);
        const surfacePages = documents.filter(
          ({ url, finalUrl }) =>
            surfaceUrls.has(url) || surfaceUrls.has(finalUrl),
        );
        const lined = await Promise.all(
          top.map(async (product) => {
            const own = linePages.get(product.key) ?? { picked: [], pages: [] };
            if (own.pages.length === 0)
              return { product, pages: own.pages, jobs: null, asked: false };
            const listerPages = [
              ...own.pages,
              ...surfacePages.filter(
                ({ url }) => !own.pages.some((page) => page.url === url),
              ),
            ];
            if (
              readerStands &&
              (await stands(
                `unchanged-job-lister-pages:${product.key}`,
                newestJobs,
                jobListerQuestion(product.key),
                listerPages,
              ))
            ) {
              const storedJobs = await step.run(
                `stored-jobs:${product.key}`,
                () => db(() => research.storedJobs(scope, product.key)),
              );
              // A stored job's pages are those its live steps cite and those
              // its newest steps answer read: a steps answer with no steps,
              // or none yet, cites nothing.
              const recorded = await newestAnswers(
                `answered-job-pages:${product.key}`,
                storedJobs.map(({ key }) => stepsQuestion(key)),
              );
              const stored = storedJobs.map((job) => ({
                ...job,
                pages: [
                  ...new Set([
                    ...job.pages,
                    // An answer recorded before research took markers off
                    // may name a marked address; the page itself is the one
                    // read.
                    ...(recorded.get(stepsQuestion(job.key)) ?? []).map(
                      ({ url }) => withoutMarker(url),
                    ),
                  ]),
                ],
              }));
              // A top job with no pages whose lister cited pages for it had
              // its steps question refused or dropped, or none of those pages
              // read, so its pages are known only to the job lister: ask it
              // again, and the steps after it. One the lister cited no page
              // for never has steps, and stands; one no recorded answer
              // listed (before cited pages were stored) is asked again.
              const unpaged = topJobs(stored, WORKFLOWS_PER_PRODUCT).filter(
                (job) => job.pages.length === 0,
              );
              const cited =
                unpaged.length === 0
                  ? new Map<string, string[]>()
                  : new Map(
                      await step.run(
                        `listed-job-pages:${product.key}`,
                        async () => [
                          ...(await db(() =>
                            research.listedJobPages(
                              scope,
                              unpaged.map(({ key }) => key),
                            ),
                          )),
                        ],
                      ),
                    );
              if (unpaged.every((job) => cited.get(job.key)?.length === 0))
                return {
                  product,
                  pages: own.pages,
                  jobs: stored,
                  asked: false,
                };
            }
            const read = await listLineJobs(asks, {
              id: `job-lister:${product.key}`,
              models,
              company,
              product,
              keyedSurfaces: companySurfacesRead(readBefore, company),
              otherLines: products
                .filter(({ key }) => key !== product.key)
                .map(({ name }) => name),
              understanding: await understandingOf(product),
              sources: () => research.listSources(scope, own.picked),
            });
            if (read === null)
              return { product, pages: own.pages, jobs: null, asked: true };
            candidates.push(...read.candidates);
            recordAnswer(jobListerQuestion(product.key), listerPages);
            listedJobs.push(
              ...read.jobs.map(({ key, pages }) => ({ jobKey: key, pages })),
            );
            return {
              product,
              pages: own.pages,
              jobs: read.jobs,
              asked: true,
            };
          }),
        );
        for (const { pages } of lined) readOn(pages, JOB_LISTER_STATES);
        // A line whose job lister was dropped or failed: its jobs, and so the
        // pages their steps read, are not known.
        if (lined.some(({ jobs, asked }) => asked && jobs === null))
          notReached(JOB_LISTER_STATES, STEPS_READ);
        checked.push(
          ...checkedPerOwner(
            lined.map(({ product, pages, jobs, asked }) => ({
              owner: { kind: 'product', key: product.key },
              pages,
              answered: asked && jobs !== null,
            })),
            JOB_LISTER_STATES,
            // A job's link to its product, and a product's own importance.
            jobsAnswered.flatMap((source) => {
              if (!statedIn(JOB_LISTER_STATES)(source)) return [];
              if (source.entity.kind === 'product')
                return [{ url: source.url, owner: source.entity }];
              return source.link?.kind === 'product'
                ? [{ url: source.url, owner: source.link }]
                : [];
            }),
          ),
        );

        const chosen = lined.flatMap(({ product, jobs }) =>
          jobs === null
            ? []
            : topJobs(jobs, WORKFLOWS_PER_PRODUCT).map((job) => ({
                product,
                job,
              })),
        );
        await capture(
          chosen.flatMap(({ job }) =>
            job.pages.map((url) => ({ url, kind: 'page' as const })),
          ),
        );
        const jobPages = (job: FoundJob) =>
          job.pages.flatMap((url) => {
            const page = readPage(url);
            return page === undefined ? [] : [page];
          });
        const stepsAnswered = await answeredSources(
          'answered-steps',
          chosen.flatMap(({ job }) => jobPages(job)),
        );
        const newestSteps = await newestAnswers(
          'answered-steps-questions',
          chosen.map(({ job }) => stepsQuestion(job.key)),
        );
        const stepped = await Promise.all(
          chosen.map(async ({ product, job }) => {
            const pages = jobPages(job);
            if (
              pages.length === 0 ||
              (await stands(
                `unchanged-steps-pages:${product.key}:${job.key}`,
                newestSteps,
                stepsQuestion(job.key),
                pages,
              ))
            )
              return { job, pages, answered: false, dropped: false };
            const outcome = await askSteps(product, job, pages);
            if (outcome.kind !== 'answered')
              return { job, pages, answered: false, dropped: true };
            candidates.push(...outcome.candidates);
            recordAnswer(stepsQuestion(job.key), pages);
            return { job, pages, answered: true, dropped: false };
          }),
        );
        for (const { pages } of stepped) readOn(pages, STEPS_READ);
        if (stepped.some(({ dropped }) => dropped)) notReached(STEPS_READ);
        checked.push(
          ...checkedPerOwner(
            stepped.map(({ job, pages, answered: asked }) => ({
              owner: { kind: 'capability', key: job.key },
              pages,
              answered: asked,
            })),
            STEPS_STATES,
            stepsAnswered.flatMap((source) =>
              statedIn(STEPS_STATES)(source) &&
              source.entity.kind === 'capability'
                ? [{ url: source.url, owner: source.entity }]
                : [],
            ),
          ),
        );
        // The job lister already read each line's understanding, once.
        const outsideLines: OutsideLine[] = await Promise.all(
          top.map(async (product) => ({
            product,
            understanding: await understandingOf(product),
          })),
        );
        return { candidates, topProduct, lines: outsideLines };
      };

      type ReadOutcome = Awaited<ReturnType<typeof readStage>>;
      /**
       * The list stages, then the code readers over the pages they captured
       * (section files and the chosen jobs' pages): a package only a job's
       * quickstart installs is found, and its registry document is read in
       * round 2 and its CLI probed, as for any page round 1 read.
       */
      const listsRead = async (
        readBefore: number,
        roundOne: readonly Candidate[],
      ) => {
        const listed = await lists(roundOne);
        const read = await readStage('read-lists', documents.slice(readBefore));
        return { ...listed, read };
      };
      /** Two read stages' outcomes as one. */
      const merged = (a: ReadOutcome, b: ReadOutcome) => ({
        candidates: [...a.candidates, ...b.candidates],
        urls: [...a.urls, ...b.urls],
        packages: [...a.packages, ...b.packages],
        namedInOwnDocs: [
          ...new Set([...a.namedInOwnDocs, ...b.namedInOwnDocs]),
        ],
      });

      const resolve = (candidates: readonly Candidate[]) =>
        resolveNames(asks, {
          models,
          research,
          db,
          scope,
          company,
          candidates,
        });

      /** Resolve, decide, publish and end: every trigger's last stages. */
      const finish = async (input: {
        readonly candidates: readonly Candidate[];
        readonly topProduct: EntityRef | null;
        readonly packages: Awaited<
          ReturnType<ResearchService['read']>
        >['packages'];
        readonly namedInOwnDocs: readonly string[];
        readonly verifiedCompetitorDomains: readonly string[];
        readonly competitorHomepageNames: VerifiedCompetitors['homepageNames'];
        /**
         * A full run's `reads` keys: its questions' and the documents it
         * asked for. Null on any other run.
         */
        readonly reads: readonly string[] | null;
      }) => {
        // Each key variable onto the API its request goes to.
        const candidates = linkKeyVariables(input.candidates);
        const sameAs = await resolve(candidates);
        await step.run('decide', () =>
          db(() =>
            research.decide(scope, {
              company,
              candidates,
              sameAs,
              topProduct: input.topProduct,
              checked,
              reads: input.reads,
              ownPageUnread: documents.some(
                (document) =>
                  readFailed(document) &&
                  registrableDomain(document.url, { privateSuffixes: true }) ===
                    company.domain,
              ),
              researchRunId: runId,
              answered: answeredQuestions,
              listedJobs,
              packages: input.packages,
              namedInOwnDocs: input.namedInOwnDocs,
              verifiedCompetitorDomains: input.verifiedCompetitorDomains,
              // The company's own homepage, where its and its products'
              // names win (decided 2026-11-07).
              homepageUrls: documents.flatMap((document) =>
                document.kind === 'homepage' && document.status === 'read'
                  ? [document.url, document.finalUrl]
                  : [],
              ),
              competitorHomepageNames: input.competitorHomepageNames,
            }),
          ),
        );
        // Publishing also writes one topic per product the version holds, so a fresh workspace never ends with no scenarios.
        const published = await publishAndSend();
        await end();
        // A full run asks discovery for what is due, whether it wrote a
        // version or not: sent after the run has
        // ended, so discovery's own scoped run does not wait on this one.
        if (
          trigger.trigger === 'first_fill' ||
          trigger.trigger === 'weekly' ||
          trigger.trigger === 'admin'
        )
          await step.sendEvent(
            'send-attempts-requested',
            attemptsRequestedEvent({
              ...scope,
              // Only the first fill makes the account; a refresh signs in
              // with the login we hold (2026-11-30: the weekly refresh
              // signed up as if it were the first research).
              reason:
                trigger.trigger === 'first_fill' ? 'first_publish' : 'refresh',
              scope: { kind: 'everything_due' },
            }),
          );
        return { kind: published.kind };
      };

      const fullRun = async (runTrigger: 'first_fill' | 'weekly' | 'admin') => {
        const captured = await capture(start.seed);
        const fetched = captured.find(({ kind }) => kind === 'homepage');
        if (runTrigger === 'first_fill' && fetched?.status !== 'read')
          throw new BrandVaultSiteUnreadableError(
            `Researching the brand failed: the website answered ${fetched?.status ?? 'nothing'}`,
          );
        // A homepage built in the browser names no link of the company's in
        // its HTML (parcelbox.example's names one): it is read again rendered,
        // through the blocked-page reader, and the rendered page stands for
        // it from here on.
        const rendered =
          fetched?.status === 'read' &&
          (await step.run('homepage-links', () =>
            db(() =>
              research.needsRendering(scope, { company, homepage: fetched }),
            ),
          ))
            ? await step.run('read-rendered', () =>
                db(() =>
                  research.readBlocked({
                    company,
                    documents: [fetched],
                    rendered: [fetched.url],
                  }),
                ),
              )
            : [];
        const seed = captured.map(
          (document) =>
            rendered.find(({ url }) => url === document.url) ?? document,
        );
        for (const page of rendered) {
          const at = documents.findIndex(({ url }) => url === page.url);
          if (at >= 0) documents[at] = page;
        }
        const homepage = seed.find(({ kind }) => kind === 'homepage');
        const firstUrls = await step.run('discover', () =>
          db(() =>
            research.discover(scope, {
              company,
              documents: seed,
              alreadyAsked: [...asked],
              extra: [...start.newestFullRunReadUrls],
              unparsable,
            }),
          ),
        );
        // DNS only for a surface round 1 names no host for (reversed
        // 2026-11-23: Cert Spotter's quota and timeouts). A name DNS could
        // not look up (`AddressLookupUnavailableError`: a timeout, SERVFAIL)
        // throws and Inngest retries the step. The hosts are only a
        // fallback: once the step's retries run out, the run goes on without
        // them, and the failed-job reporter reports the last failure.
        const dnsUrls = await optionalStep(
          'Brand Vault DNS hosts not read',
          () =>
            step.run('dns-hosts', async () => {
              const found = await research.dnsHostUrls({
                company,
                named: [...asked, ...firstUrls.map(({ url }) => url)],
              });
              if (found.kind === 'resolved') return found.urls;
              inngest.logger.info(
                { domain: company.domain, probe: found.probe },
                'Brand Vault DNS hosts skipped: the domain answers for any name',
              );
              return [];
            }),
        );
        const first = await capture([...firstUrls, ...dnsUrls]);
        // The llms.txt of each other host of the company's that round 1
        // reached, such as its docs host (decision F, 2026-11-08).
        const hostLlms = await capture(
          hostLlmsTxtUrls({
            urls: first.flatMap(({ url, finalUrl }) => [url, finalUrl]),
            domain: company.domain,
            seedUrls: seed.flatMap(({ url, finalUrl }) => [url, finalUrl]),
          }),
        );
        // Round 1's follow-up: what each llms.txt and sitemap round 1 read
        // lists, such as the sitemaps a sitemap index lists (Parcelbox's,
        // 2026-11-08). Only these files are discovered from: round 1's other
        // links are not followed.
        const followed = await step.run('discover-llms-txt', () =>
          db(() =>
            research.discover(scope, {
              company,
              documents: [...first, ...hostLlms].filter(
                ({ kind }) => kind === 'llms_txt' || kind === 'sitemap',
              ),
              alreadyAsked: [...asked],
              extra: [],
              unparsable,
            }),
          ),
        );
        // Only the lists themselves are followed: a sitemap index's child
        // sitemaps and a nested llms.txt. The pages they list are read only
        // when a top job cites them: reading every listed page was
        // research's 1,300 calls a run.
        await capture(
          followed.filter(
            ({ kind }) => kind === 'sitemap' || kind === 'llms_txt',
          ),
        );
        // Wikidata through its public API, read by the API itself. A company
        // with no item is normal: logged at info, and the run goes on. A
        // busy Wikidata throws and Inngest retries the step; a refused
        // request fails the same way every time, so the step returns
        // nothing at once. Once the step's retries run out, the run goes on
        // without it.
        const wikidata = await optionalStep(
          'Brand Vault Wikidata not read',
          () =>
            step.run('wikidata', async () => {
              try {
                const items = await research.readWikidata(scope, {
                  company,
                  homepage,
                });
                if (items.length === 0)
                  inngest.logger.info(
                    { workspaceId: scope.workspaceId },
                    'Brand Vault company has no Wikidata item',
                  );
                return items;
              } catch (error: unknown) {
                if (!(error instanceof WikidataError) || error.retriable)
                  throw error;
                inngest.logger.error(
                  { err: error, provider: error.provider },
                  'Brand Vault Wikidata not read',
                );
                reportException(input.telemetry, error);
                return [];
              }
            }),
        );
        documents.push(...wikidata);
        // A first fill reads the workspace's GitHub connection itself, as a
        // connection run does, because connection runs wait for the first
        // version. No connection reads nothing. The site is the first
        // fill's source; once this step's retries run out, the first fill
        // goes on without GitHub and the next connection run reads it.
        if (runTrigger === 'first_fill') {
          const files = await optionalStep(
            'Brand Vault first fill read no GitHub files',
            () =>
              step.run('read-github', () =>
                db(() => research.readGithub(scope)),
              ),
          );
          documents.push(...files);
        }
        const roundOne = await readStage('read', documents);
        const listed = await listsRead(documents.length, roundOne.candidates);
        const read = merged(roundOne, listed.read);
        const extracted = listed.candidates;
        const outside = await askOutside(listed.lines, [
          ...read.candidates,
          ...extracted,
        ]);
        // Each alternative's domain, as the checker will name it.
        const outsideDomains = [
          ...new Set(
            outside.alternatives.flatMap(({ values }) =>
              values.flatMap(({ domain }) => {
                const key = registrableDomain(domain.trim(), {
                  privateSuffixes: true,
                });
                return key === null || key === company.domain ? [] : [key];
              }),
            ),
          ),
        ];
        // Each competitor's own site is read in round 2, whether the
        // company's pages or outside research named it.
        const competitors = [
          ...[...read.candidates, ...extracted]
            .map(({ entity }) => entity)
            .filter(({ kind }) => kind === 'competitor')
            .map(({ key }) => key),
          ...outsideDomains,
        ];
        // Round 2 is the cited pages and each competitor's site,
        // plus the registry documents of the packages round 1's own
        // documents name (its pages, llms.txt and GitHub manifests), read by
        // the same exact readers. Other links round 1's documents name are
        // not followed.
        const secondUrls = await step.run('discover-2', () => [
          ...read.urls.filter(
            ({ kind, url }) =>
              kind === 'registry' ||
              (kind === 'file' && urlHost(url) === 'raw.githubusercontent.com'),
          ),
          ...outsideUrls(outside, competitors),
        ]);
        const second = await capture(secondUrls);
        await readWordingCopies(outside);
        // Outside answers count as asked only once their pages were read.
        const checkedOutside = await checkOutside(
          outside,
          [...read.candidates, ...extracted],
          [],
        );
        checked.push(...checkedOutside.checked);
        // A forum page is read only by the checker, never by a code reader.
        const readSecond = await readStage(
          'read-2',
          second.filter(({ kind }) => kind !== WORDING_PAGE_KIND),
        );
        // The registry documents of both rounds name the CLIs to probe.
        const helpTexts = await probe(
          [...read.candidates, ...readSecond.candidates],
          [...read.packages, ...readSecond.packages],
        );
        const readHelp = await readStage('read-help', helpTexts);
        const candidates = [
          ...read.candidates,
          ...extracted,
          ...readSecond.candidates,
          ...readHelp.candidates,
          ...(await extract(readHelp.extractions)),
          ...checkedOutside.candidates,
        ];
        const verified = await step.run('verify-competitors', () =>
          research.verifyCompetitors({
            candidates,
            documents,
            sites: alternativeSites(outside, company),
          }),
        );
        await reportDropped(
          checkedOutside.dropped,
          [
            ...new Set(
              checkedOutside.candidates
                .filter(({ entity }) => entity.kind === 'competitor')
                .map(({ entity }) => entity.key),
            ),
          ],
          [...verified.domains, ...verified.rekeyed.map(([domain]) => domain)],
        );
        return finish({
          candidates: [
            ...rekeyCompetitors(candidates, verified.rekeyed),
            ...verified.redirectHosts,
          ],
          topProduct: listed.topProduct,
          packages: [...read.packages, ...readSecond.packages],
          namedInOwnDocs: read.namedInOwnDocs,
          verifiedCompetitorDomains: verified.domains,
          competitorHomepageNames: verified.homepageNames,
          reads: [
            ...reads,
            ...documentReads(documents),
            // A registry document whose read failed: its CLI's release, and
            // so its help outputs, are not known this run. `not_found` is
            // known: the package is not in the registry.
            ...(documents.some(
              (document) =>
                document.kind === 'registry' && readFailed(document),
            )
              ? POINT_STATES['cli-command'].map(unreached)
              : []),
          ],
        });
      };

      const changeRun = async () => {
        // Followed pages are captured in the same round, so each has a
        // capture a day, and never count as a change: only a change file
        // that moved starts research.
        const changeFiles = new Set(start.seed.map(({ url }) => url));
        const seed = (
          await capture([...start.seed, ...start.followedPages])
        ).filter((document) => changeFiles.has(document.url));
        const moved = seed.filter(
          (document) =>
            document.status === 'read' &&
            document.sha256 !== start.previousHashes[document.url],
        );
        // A change file behind the edge has new bytes on every read; it
        // changed only if its text without the markers did.
        const stored = moved.flatMap((document) => {
          const storedSha256 = start.previousHashes[document.url];
          return storedSha256 === undefined ? [] : [{ document, storedSha256 }];
        });
        const unchanged = new Set(
          stored.length === 0
            ? []
            : await step.run('unchanged-change-files', () =>
                research.unchangedPages(scope, stored),
              ),
        );
        const changed = moved.filter(
          (document) => !unchanged.has(document.url),
        );
        // Nothing changed: the run ends with nothing published.
        if (changed.length === 0) {
          await end();
          return { kind: 'unchanged' as const };
        }
        const linked = await step.run('discover', () =>
          db(() =>
            research.discover(scope, {
              company,
              documents: changed,
              alreadyAsked: [...asked],
              extra: [],
              unparsable,
            }),
          ),
        );
        await capture(linked);
        const roundOne = await readStage('read', documents);
        // The list stages over what the change round read; a stage whose
        // pages did not change is not asked again.
        const listed = await listsRead(documents.length, roundOne.candidates);
        const read = merged(roundOne, listed.read);
        return finish({
          candidates: [...read.candidates, ...listed.candidates],
          topProduct: listed.topProduct,
          packages: read.packages,
          namedInOwnDocs: read.namedInOwnDocs,
          verifiedCompetitorDomains: [],
          competitorHomepageNames: [],
          reads: null,
        });
      };

      const sourcesRun = async (
        runTrigger: 'known_good_failed' | 'connection',
      ) => {
        if (runTrigger === 'known_good_failed') await capture(start.seed);
        else {
          const files = await step.run('read-github', () =>
            db(() => research.readGithub(scope)),
          );
          documents.push(...files);
        }
        const read = await readStage('read', documents);
        // A known-good run that failed: the job's pages are asked for its
        // steps again.
        const steps =
          runTrigger === 'known_good_failed' &&
          trigger.trigger === 'known_good_failed'
            ? await jobSteps(trigger.capabilityKey)
            : [];
        return finish({
          candidates: [...read.candidates, ...steps],
          topProduct: null,
          packages: read.packages,
          namedInOwnDocs: read.namedInOwnDocs,
          verifiedCompetitorDomains: [],
          competitorHomepageNames: [],
          reads: null,
        });
      };

      const runFeedbackRun = async () => {
        if (runFeedback === undefined)
          throw new EventContractError('Brand Vault run feedback has no name');
        // Run feedback's one name: verify directly from cited/observed
        // hosts when available, otherwise ask Parallel to locate its official
        // site, capture & verify its homepage, then confirm same-category
        // competition against the workspace's stored product lines before
        // adding the competitor to the Brand Vault.
        const lines = await step.run('outside-lines', () =>
          db(() => research.storedLines(scope)),
        );
        if (lines.length === 0) {
          return finish({
            candidates: [],
            topProduct: null,
            packages: [],
            namedInOwnDocs: [],
            verifiedCompetitorDomains: [],
            competitorHomepageNames: [],
            reads: null,
          });
        }
        const ownDomains = new Set(
          await step.run('feedback-own-domains', () =>
            db(() => research.ownDomains(scope, { company, candidates: [] })),
          ),
        );
        const directDomains = directRunFeedbackDomains({
          citedHosts: runFeedback.citedHosts,
          company,
          ownDomains,
        });
        let outside: OutsideAsked = {
          alternatives: [],
          wordings: [],
          namingQueries: 0,
        };
        let checkedOutside: {
          readonly candidates: Candidate[];
          readonly dropped: OutsideDrop[];
        } = { candidates: [], dropped: [] };
        let domains: string[];
        let keep: Candidate[];
        if (directDomains.length > 0) {
          domains = directDomains;
          keep = [];
        } else {
          const values = await askAlternatives(
            'alternatives:feedback',
            runFeedbackQuestion({
              company,
              lines,
              name: runFeedback.name,
              processor: input.alternativesProcessor,
            }),
          );
          outside = {
            alternatives: values === null ? [] : [{ line: null, values }],
            wordings: [],
            namingQueries: 0,
          };
          await capture(outsideUrls(outside, []));
          checkedOutside = await checkOutside(
            outside,
            [],
            lines.map(({ product }) => [
              product.name,
              { kind: 'product', key: product.key },
            ]),
          );
          const wanted = compactAlphanumeric(runFeedback.name);
          // Only what was said about this one name.
          domains = [
            ...new Set(
              checkedOutside.candidates
                .filter(
                  (candidate) =>
                    candidate.entity.kind === 'competitor' &&
                    candidate.attribute === 'name' &&
                    compactAlphanumeric(String(candidate.value.text)) ===
                      wanted,
                )
                .map(({ entity }) => entity.key),
            ),
          ];
          keep = checkedOutside.candidates.filter(
            ({ entity }) =>
              entity.kind === 'competitor' && domains.includes(entity.key),
          );
        }
        // A competitor keyed by its maker's page has its maker's homepage.
        await capture(
          competitorHomepages([
            ...new Set(
              domains.flatMap((key) => {
                const domain = registrableDomain(key, {
                  privateSuffixes: true,
                });
                return domain === null ? [] : [domain];
              }),
            ),
          ]),
        );
        const read = await readStage(
          'read',
          documents.filter(({ kind }) => kind === 'competitor_homepage'),
        );
        // The agent run that chose the name is a source of its own (design
        // F4), for the one competitor it meant (`runCredit`).
        const credit = runCredit({
          domains,
          citedHosts: runFeedback.citedHosts,
        });
        if (credit.kind === 'none' && credit.reason !== 'no_competitor')
          inngest.logger.info(
            {
              simulationRunId: runFeedback.simulationRunId,
              competitors: domains,
              citedHosts: runFeedback.citedHosts,
              reason: credit.reason,
            },
            'Run feedback credited no competitor: the run does not say which one it chose',
          );
        const seedNames: Candidate[] =
          directDomains.length > 0
            ? directDomains.map((domain) => ({
                entity: { kind: 'competitor', key: domain },
                attribute: 'name',
                value: { text: runFeedback.name },
                link: null,
                source: {
                  kind: 'run',
                  simulationRunId: runFeedback.simulationRunId,
                },
              }))
            : credit.kind === 'none'
              ? []
              : [
                  {
                    entity: { kind: 'competitor', key: credit.domain },
                    attribute: 'name',
                    value: { text: runFeedback.name },
                    link: null,
                    source: {
                      kind: 'run',
                      simulationRunId: runFeedback.simulationRunId,
                    },
                  },
                ];
        const preCandidates = [...keep, ...seedNames, ...read.candidates];
        const verified = await step.run('verify-competitors', () =>
          research.verifyCompetitors({
            candidates: preCandidates,
            documents,
            sites: alternativeSites(outside, company),
          }),
        );
        const lineByName = new Map(
          lines.map((entry) => [
            entry.product.name.trim().toLowerCase(),
            entry,
          ]),
        );
        const validatedDomains = new Set<string>();
        const validatedCompetes: Candidate[] = [];
        for (const verifiedKey of verified.domains) {
          const verifiedDomain =
            registrableDomain(verifiedKey, { privateSuffixes: true }) ??
            verifiedKey;
          const homepageDoc = documents.find(
            (doc) =>
              doc.status === 'read' &&
              doc.kind === 'competitor_homepage' &&
              registrableDomain(doc.url, { privateSuffixes: true }) ===
                verifiedDomain,
          );
          if (homepageDoc === undefined) {
            inngest.logger.info(
              {
                simulationRunId: runFeedback.simulationRunId,
                candidateName: runFeedback.name,
                domain: verifiedKey,
              },
              'Run feedback skipped candidate competitor: homepage was not read',
            );
            continue;
          }
          const stepId = `validate-competitor:${verifiedKey}`;
          // eslint-disable-next-line no-await-in-loop -- bounded to 1-2 candidate domains per run_feedback
          const outcome = await extractionStep(
            () =>
              step.ai.wrap(stepId, async () => {
                const [source] = await db(() =>
                  research.listSources(scope, [
                    { document: homepageDoc, label: verifiedDomain },
                  ]),
                );
                if (source === undefined || source.text.trim() === '')
                  return null;
                const messages = validateCompetitorMessages({
                  company: { name: company.name, domain: company.domain },
                  lines: lines.map(({ product, understanding }) => ({
                    name: product.name,
                    description: product.line,
                    category: understanding.category?.category ?? null,
                    need: understanding.category?.need ?? null,
                  })),
                  candidate: { name: runFeedback.name, domain: verifiedDomain },
                  homepageText: source.text,
                });
                const json = await askModel(models.resolve, stepId, {
                  model: VALIDATE_COMPETITOR_MODEL.id,
                  system: messages.system,
                  user: messages.user,
                  schema: VALIDATE_COMPETITOR_OUTPUT_SCHEMA,
                });
                if (json === undefined) return null;
                const parsed =
                  VALIDATE_COMPETITOR_ANSWER_SCHEMA.safeParse(json);
                if (!parsed.success) {
                  dropped(
                    new BrandVaultModelAnswerError(
                      `The ${stepId} answer did not match its schema: ${schemaProblems(parsed.error).join('; ')}`,
                    ),
                  );
                  return null;
                }
                return parsed.data;
              }),
            failedPage,
          );
          const verdict =
            outcome !== null && !('kind' in outcome) ? outcome : null;
          if (verdict === null || !verdict.valid) {
            inngest.logger.info(
              {
                simulationRunId: runFeedback.simulationRunId,
                candidateName: runFeedback.name,
                domain: verifiedKey,
                rejectionReason: verdict?.rejection_reason ?? 'unvalidated',
              },
              'Run feedback rejected candidate competitor after homepage validation',
            );
            continue;
          }
          const matchedLine =
            verdict.product_line === null
              ? undefined
              : lineByName.get(verdict.product_line.trim().toLowerCase());
          const fallbackLine = lines.length === 1 ? lines[0] : undefined;
          const targetLine = matchedLine ?? fallbackLine;
          if (targetLine === undefined) continue;
          validatedDomains.add(verifiedKey);
          if (directDomains.length > 0 && verdict.why !== null) {
            validatedCompetes.push({
              entity: { kind: 'competitor', key: verifiedKey },
              attribute: 'competes_with',
              value: { why: verdict.why.trim() },
              link: { kind: 'product', key: targetLine.product.key },
              source: {
                kind: 'run',
                simulationRunId: runFeedback.simulationRunId,
              },
            });
          }
        }
        const finalVerifiedDomains = verified.domains.filter((domain) =>
          validatedDomains.has(domain),
        );
        const finalCandidates = [
          ...rekeyCompetitors(preCandidates, verified.rekeyed),
          ...validatedCompetes,
          ...verified.redirectHosts,
        ].filter(
          (candidate) =>
            candidate.entity.kind !== 'competitor' ||
            validatedDomains.has(candidate.entity.key),
        );
        await reportDropped(checkedOutside.dropped, domains, [
          ...finalVerifiedDomains,
          ...verified.rekeyed
            .filter(([, target]) => validatedDomains.has(target))
            .map(([domain]) => domain),
        ]);
        return finish({
          candidates: finalCandidates,
          topProduct: null,
          packages: read.packages,
          namedInOwnDocs: [],
          verifiedCompetitorDomains: finalVerifiedDomains,
          competitorHomepageNames: verified.homepageNames.filter(({ domain }) =>
            validatedDomains.has(domain),
          ),
          reads: null,
        });
      };

      try {
        switch (trigger.trigger) {
          case 'first_fill':
          case 'weekly':
          case 'admin':
            return await fullRun(trigger.trigger);
          case 'change':
            return await changeRun();
          case 'known_good_failed':
          case 'connection':
            return await sourcesRun(trigger.trigger);
          case 'run_feedback':
            return await runFeedbackRun();
          case 'person':
            return { kind: 'unchanged' as const };
        }
      } catch (error: unknown) {
        if (error instanceof WorkspaceNotLiveStop) {
          await step.run('fail-inactive', () =>
            db(() =>
              research.failRun({ ...scope, runId }, RESEARCH_FAILED_CAUSE),
            ),
          );
          const ended: ResearchEnded = { schemaVersion: 1, ...scope, runId };
          await step.sendEvent('send-ended', {
            name: RESEARCH_ENDED,
            data: ended,
          });
          return { kind: 'stopped' as const };
        }
        throw error;
      }
    },
  );
}
