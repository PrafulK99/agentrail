import { blobKey, type BlobStore } from '@agentrail/blob-storage';
import {
  type SdkSetupAttemptFailure,
  type SdkSetupCommit,
  sdkSetupCommitsSchema,
  SDK_SETUP_COMMITS_FILE,
  SDK_SETUP_COMMITS_MAX_BYTES,
  SDK_SETUP_FILE_MAX_BYTES,
  SDK_SETUP_FILES_FOLDER,
  type SdkSetupPlanSnapshot,
  sdkSetupPlanSnapshotSchema,
  type SdkSetupPrState,
  type SdkSetupReport,
  sdkSetupReportSchema,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { NonRetriableError } from 'inngest';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { InvariantViolationError } from '../../errors/index.js';
import {
  type GithubRepository,
  type GithubSdkSetup,
  type GithubSetupPublisher,
  type GithubSetupPullRequest,
  type GithubTreeChange,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
} from '../../ports/integration-vendor.js';
import {
  failAttempt,
  findWorkspaceHashKey,
  listMergedRepositories,
} from './attempt-repository.js';
import { ATTEMPT_SENTENCES } from './domain/attempt-sentences.js';
import { checkChange, type StoredFile } from './domain/publish-filter.js';
import { findJsonSecrets, findSetupSecrets } from './secret-scan.js';
import {
  PUBLISH_SENTENCES,
  refusedChangeSentence,
  secretFoundSentence,
} from './domain/publish-sentences.js';
import {
  inertCommitMessage,
  pullRequestBody,
  SETUP_PULL_REQUEST_TITLE,
  type SiblingPullRequest,
} from './domain/pull-request-body.js';
import { branchCandidates } from './domain/setup-branch.js';
import type { SdkSetupAttemptReportedData } from './events.js';
import {
  applyPullRequestState,
  endWithNoChanges,
  endWithPullRequest,
  findAttemptToPublish,
  isRecordedHead,
  listPlanPullRequests,
  listRepositoryBranches,
  recordHead,
} from './publish-repository.js';
import type { Scope } from './repository.js';

/**
 * A Cloud attempt's publish, ported from #514's `pull-request-service.ts` (`d67be476d`):
 * the one code that writes to a customer's GitHub, in the API, with a token
 * for that one repository that never leaves it. Nothing the sandbox
 * produced reaches GitHub before the publish filter has passed all of it.
 *
 * It runs as Inngest steps, each a method here, so a step GitHub's limit or
 * a deploy interrupts is the only one repeated: GitHub allows 80
 * content-creating requests a minute, and a change is one per file plus a
 * few. Every method first reads the attempt and does nothing once it is no
 * longer `publishing`, and every write of the attempt asks that it still
 * is, so a repeated hand-off changes nothing. Each GitHub write reads what
 * is there first: the branch's head before it moves, the open pull request
 * before one is opened.
 *
 * GitHub asking to wait (`GithubRateLimitedError`) and GitHub not
 * answering propagate, for Inngest to retry; GitHub refusing ends the
 * attempt `github_refused`, and a token it will not mint ends it with the
 * reason's failure.
 */

/** How the publish of one attempt ended, or that it had already. */
export type PublishOutcome =
  | { readonly kind: 'moved_on' }
  | {
      readonly kind: 'ended';
      readonly status: 'pr_opened' | 'pr_updated' | 'no_changes' | 'failed';
      readonly failure?: SdkSetupAttemptFailure;
    };

export type PublishCheck =
  | PublishOutcome
  /** Publishable: the written files' blob ids, each once, to store on GitHub. */
  | { readonly kind: 'store'; readonly blobs: readonly string[] }
  /** An earlier run built and recorded the head: only the branch and pull request are left. */
  | { readonly kind: 'built'; readonly head: string };

/** Git's blob id → the blob GitHub stored for those bytes. */
export type StoredBlobs = Readonly<Record<string, string>>;

/** Where building the commits got to: the next commit's parent and its tree. */
export interface BuildPoint {
  readonly parent: string;
  readonly tree: string;
  /** The default branch's tree when the run cloned it: no change from it is no change. */
  readonly baseTree: string;
}

export interface SdkSetupPublish {
  /** Reads the change, applies the publish filter, and says what is left to do. */
  check(data: SdkSetupAttemptReportedData): Promise<PublishCheck>;
  /** Stores one batch of the written files on GitHub, one write at a time. */
  storeBlobs(
    data: SdkSetupAttemptReportedData,
    blobs: readonly string[],
  ): Promise<
    PublishOutcome | { readonly kind: 'stored'; readonly blobs: StoredBlobs }
  >;
  /**
   * Writes commits `from` to `to` (exclusive) of the change on the point
   * reached, the first from the commit the run cloned.
   */
  buildCommits(
    data: SdkSetupAttemptReportedData,
    input: {
      readonly from: number;
      readonly to: number;
      readonly at: BuildPoint | null;
      readonly blobs: StoredBlobs;
    },
  ): Promise<
    | PublishOutcome
    | {
        readonly kind: 'building';
        readonly at: BuildPoint;
        readonly commits: number;
      }
  >;
  /**
   * Records the head, puts it on a branch by the rules of design, and opens
   * or updates the pull request: the attempt's ending.
   */
  open(
    data: SdkSetupAttemptReportedData,
    head: string,
  ): Promise<PublishOutcome>;
  /**
   * Rewrites the descriptions of the plan's other open Cloud pull requests,
   * so each links the one just opened. Best-effort: each
   * already says its own merge order.
   */
  refreshSiblings(
    data: SdkSetupAttemptReportedData,
  ): Promise<{ readonly rewritten: number; readonly failed: number }>;
  /** Inngest gave up: the attempt ends `publish_gave_up`; false when it had ended. */
  giveUp(data: SdkSetupAttemptReportedData): Promise<boolean>;
}

/** What the change held that the API will not read: for operators. */
export class SdkSetupOutputUnreadableError extends Error {
  override readonly name = 'SdkSetupOutputUnreadableError';
}

/** What the sandbox produced, refused before it reached GitHub: for operators. */
export class SdkSetupChangeRefusedError extends Error {
  override readonly name = 'SdkSetupChangeRefusedError';
}

/** GitHub would not mint the publish's token: for operators. */
export class SdkSetupPublishTokenError extends Error {
  override readonly name = 'SdkSetupPublishTokenError';
}

/**
 * Every branch the plan could use is someone else's. No retry frees one, so
 * the publish gives up, and the attempt ends `publish_gave_up`.
 */
export class SdkSetupBranchesTakenError extends NonRetriableError {
  override readonly name = 'SdkSetupBranchesTakenError';
}

/** A problem the publish carries on past, or ends an attempt with: logged, and an error reported. */
export interface PublishProblem {
  readonly level: 'error' | 'warn';
  readonly error: Error;
  readonly context: Readonly<Record<string, string | number>>;
}

/**
 * A pull request Agentrail opened and may rewrite: a Cloud attempt's, still
 * open. A local attempt's is the developer's, and never touched.
 */
function isAgentrailsOpenPullRequest(row: {
  readonly mode: string;
  readonly status: string;
  readonly pr_state: string | null;
}): boolean {
  return (
    row.mode === 'cloud' &&
    (row.status === 'pr_opened' || row.status === 'pr_updated') &&
    row.pr_state === 'open'
  );
}

/** The plan's other repositories' pull requests a description links: open or merged. */
export function siblingsFrom(
  rows: readonly {
    readonly plan_repository_id: string;
    readonly full_name: string;
    readonly pr_url: string | null;
    readonly pr_state: SdkSetupPrState | null;
  }[],
  planRepositoryId: string,
): SiblingPullRequest[] {
  return rows.flatMap((row) =>
    row.plan_repository_id === planRepositoryId ||
    row.pr_url === null ||
    row.pr_state === null ||
    row.pr_state === 'closed'
      ? []
      : [{ fullName: row.full_name, url: row.pr_url, state: row.pr_state }],
  );
}

/** How many branches past the first free suffix one publish looks at. */
const BRANCH_TRIES = 20;

interface Loaded {
  readonly scope: Scope;
  readonly attemptId: string;
  readonly planId: string;
  readonly planRepositoryId: string;
  readonly githubRepositoryId: string;
  readonly installationId: string;
  readonly snapshot: SdkSetupPlanSnapshot;
  readonly report: SdkSetupReport;
  readonly baseCommit: string;
  readonly headCommit: string | null;
  readonly branchName: string | null;
  readonly connectionEnded: boolean;
}

export function createSdkSetupPublish(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly github: GithubSdkSetup;
  /** The records store the setup pool writes `setup-records/` to. */
  readonly store: BlobStore;
  readonly report: (problem: PublishProblem) => void;
  readonly now?: () => Date;
}): SdkSetupPublish {
  const { database, github, store } = deps;
  const now = deps.now ?? (() => new Date());

  async function load(
    data: SdkSetupAttemptReportedData,
    statuses: readonly string[] = ['publishing'],
  ): Promise<Loaded | undefined> {
    const scope = { orgId: data.orgId, workspaceId: data.workspaceId };
    const row = await findAttemptToPublish(database, scope, data.attemptId);
    if (row === undefined || !statuses.includes(row.status)) return undefined;
    if (row.base_commit === null)
      throw new InvariantViolationError(
        'A setup attempt reached publishing without the commit it cloned',
      );
    return {
      scope,
      attemptId: row.id,
      planId: row.plan_id,
      planRepositoryId: row.plan_repository_id,
      githubRepositoryId: row.github_repository_id,
      installationId: row.installation_id,
      // Written by the start and the report from their own schemas.
      snapshot: sdkSetupPlanSnapshotSchema.parse(row.plan_snapshot),
      report: sdkSetupReportSchema.parse(row.report),
      baseCommit: row.base_commit,
      headCommit: row.head_commit,
      branchName: row.branch_name,
      connectionEnded: row.connection_status === 'disconnected',
    };
  }

  const ended = (
    status: 'pr_opened' | 'pr_updated' | 'no_changes',
  ): PublishOutcome => ({ kind: 'ended', status });

  async function fail(
    attempt: Loaded,
    failure: SdkSetupAttemptFailure,
    sentence: string,
  ): Promise<PublishOutcome> {
    const done = await failAttempt(database, attempt.scope, {
      attemptId: attempt.attemptId,
      from: ['publishing'],
      failure,
      sentence,
      now: now(),
    });
    return done
      ? { kind: 'ended', status: 'failed', failure }
      : { kind: 'moved_on' };
  }

  /** Nothing to publish: no branch, no pull request. */
  async function noChanges(attempt: Loaded): Promise<PublishOutcome> {
    const done = await endWithNoChanges(database, attempt.scope, {
      attemptId: attempt.attemptId,
      change: buildStatusChange({
        status: 'no_changes',
        changedBy: null,
        now: now(),
      }),
    });
    return done ? ended('no_changes') : { kind: 'moved_on' };
  }

  const recordKey = (attemptId: string, name: string) =>
    blobKey(`setup-records/${attemptId}/${name}`);

  async function readStored(
    attemptId: string,
    name: string,
    limit: number,
  ): Promise<StoredFile> {
    const locator = {
      storageProfileId: store.profileId,
      blobKey: recordKey(attemptId, name),
    };
    const found = await store.inspect(locator);
    if (found.state === 'absent') return { kind: 'absent' };
    if (found.integrity.byteCount > BigInt(limit)) return { kind: 'too_large' };
    const chunks: Uint8Array[] = [];
    for await (const chunk of await store.read(locator)) chunks.push(chunk);
    return { kind: 'read', bytes: Buffer.concat(chunks) };
  }

  const readFile = (attemptId: string, blob: string) =>
    readStored(
      attemptId,
      `${SDK_SETUP_FILES_FOLDER}/${blob}`,
      SDK_SETUP_FILE_MAX_BYTES,
    );

  /**
   * The commits the runner collected, or undefined when they cannot be
   * read: missing, past their limit, not JSON, or not in their shape, each
   * reported, since all a customer keeps is a sentence.
   */
  async function readCommits(
    attempt: Loaded,
  ): Promise<readonly SdkSetupCommit[] | undefined> {
    const unreadable = (why: string, cause?: Error) => {
      deps.report({
        level: 'error',
        error: new SdkSetupOutputUnreadableError(
          `Reading a setup attempt's commits failed: ${why}`,
          { cause },
        ),
        context: { attemptId: attempt.attemptId },
      });
      return undefined;
    };
    const stored = await readStored(
      attempt.attemptId,
      SDK_SETUP_COMMITS_FILE,
      SDK_SETUP_COMMITS_MAX_BYTES,
    );
    if (stored.kind === 'absent') return unreadable('they are not there');
    if (stored.kind === 'too_large')
      return unreadable('they are over their size limit');
    let value: unknown;
    try {
      value = JSON.parse(stored.bytes.toString('utf8'));
    } catch (error: unknown) {
      // Its message quotes the file, which is a company's code, so it goes no further.
      if (error instanceof SyntaxError) return unreadable('they are not JSON');
      throw error;
    }
    const parsed = sdkSetupCommitsSchema.safeParse(value);
    return parsed.success
      ? parsed.data.filter((commit) => commit.changes.length > 0)
      : unreadable('they are not in the shape the runner writes', parsed.error);
  }

  /** The commits again, after `check` passed them: unreadable now is a broken store. */
  async function checkedCommits(
    attempt: Loaded,
  ): Promise<readonly SdkSetupCommit[]> {
    const commits = await readCommits(attempt);
    if (commits === undefined)
      throw new InvariantViolationError(
        "A setup attempt's commits could not be read after the publish filter read them",
      );
    return commits;
  }

  /**
   * A write token for the attempt's one repository, or the ending GitHub's
   * refusal maps to (`GithubRefusalReason`): a removed app ends the
   * connection's work, a missing write permission leaves the Local Runner,
   * and anything else is GitHub's refusal.
   */
  async function publisherFor(attempt: Loaded): Promise<
    | {
        readonly kind: 'opened';
        readonly api: GithubSetupPublisher;
        readonly repository: GithubRepository;
      }
    | { readonly kind: 'ended'; readonly outcome: PublishOutcome }
  > {
    if (attempt.connectionEnded)
      return {
        kind: 'ended',
        outcome: await fail(
          attempt,
          'connection_ended',
          ATTEMPT_SENTENCES.connection_ended,
        ),
      };
    const opening = await github.openForPublishing({
      installationId: attempt.installationId,
      repositoryId: Number(attempt.githubRepositoryId),
    });
    if (opening.kind === 'opened') return opening;
    deps.report({
      level: 'error',
      error: new SdkSetupPublishTokenError(
        `Minting an SDK setup publish token was refused (${opening.reason}): ${opening.message}`,
      ),
      context: { attemptId: attempt.attemptId },
    });
    switch (opening.reason) {
      case 'installation_gone':
        return {
          kind: 'ended',
          outcome: await fail(
            attempt,
            'connection_ended',
            ATTEMPT_SENTENCES.connection_ended,
          ),
        };
      case 'permissions_missing':
        return {
          kind: 'ended',
          outcome: await fail(
            attempt,
            'write_access_missing',
            PUBLISH_SENTENCES.write_access_missing,
          ),
        };
      case 'installation_paused':
      case 'repository_gone':
      case 'other':
        return {
          kind: 'ended',
          outcome: await fail(
            attempt,
            'github_refused',
            PUBLISH_SENTENCES.github_refused,
          ),
        };
    }
  }

  /** GitHub refused a read or write of the publish: the attempt ends with GitHub's refusal. */
  async function refusedByGithub<T>(
    attempt: Loaded,
    work: () => Promise<T>,
  ): Promise<T | PublishOutcome> {
    try {
      return await work();
    } catch (error: unknown) {
      if (!(error instanceof IntegrationReadRejectedError)) throw error;
      deps.report({
        level: 'error',
        error,
        context: { attemptId: attempt.attemptId },
      });
      return fail(attempt, 'github_refused', PUBLISH_SENTENCES.github_refused);
    }
  }

  /** The plan's other repositories' pull requests, for a description's links. */
  async function siblingsOf(
    scope: Scope,
    planId: string,
    planRepositoryId: string,
  ): Promise<SiblingPullRequest[]> {
    return siblingsFrom(
      await listPlanPullRequests(database, scope, planId),
      planRepositoryId,
    );
  }

  /**
   * Whether any of `texts`, as decoded, holds a secret, the run token's
   * prefix, the masking marker or the workspace's hash key: one per line,
   * so a shape that starts a line is found.
   */
  async function holdsSecret(
    texts: readonly string[],
    hashKey: string,
  ): Promise<boolean> {
    return (await findSetupSecrets(texts.join('\n'), { hashKey })).length > 0;
  }

  /** Scan the stored words too: Markdown escaping can break a secret's shape. */
  async function secretInPullRequest(
    words: { readonly report: unknown; readonly snapshot: unknown },
    body: string,
    hashKey: string,
  ): Promise<'report' | 'snapshot' | 'description' | undefined> {
    if (
      (await findJsonSecrets(JSON.stringify(words.report), { hashKey }))
        .length > 0
    )
      return 'report';
    if (
      (await findJsonSecrets(JSON.stringify(words.snapshot), { hashKey }))
        .length > 0
    )
      return 'snapshot';
    if (await holdsSecret([SETUP_PULL_REQUEST_TITLE, body], hashKey))
      return 'description';
    return undefined;
  }

  /** The description the attempt's pull request gets, with the plan's other pull requests now. */
  async function descriptionOf(attempt: Loaded): Promise<string> {
    return pullRequestBody({
      snapshot: attempt.snapshot,
      report: attempt.report,
      baseCommit: attempt.baseCommit,
      siblings: await siblingsOf(
        attempt.scope,
        attempt.planId,
        attempt.planRepositoryId,
      ),
    });
  }

  /**
   * Refuse the attempt before any GitHub write if its stored words or the
   * rendered pull request hold a secret.
   */
  async function refusedWords(
    attempt: Loaded,
    hashKey: string,
    description: string,
  ): Promise<PublishOutcome | undefined> {
    const where = await secretInPullRequest(attempt, description, hashKey);
    if (where === undefined) return undefined;
    deps.report({
      level: 'error',
      error: new SdkSetupChangeRefusedError(
        `The publish found a secret in a setup attempt's ${where}`,
      ),
      context: { attemptId: attempt.attemptId },
    });
    return fail(
      attempt,
      'secret_found',
      where === 'report'
        ? ATTEMPT_SENTENCES.secret_found
        : PUBLISH_SENTENCES.description_secret,
    );
  }

  /**
   * Puts `head` on `branch` unless someone else's commit is there: the head
   * is recorded first, then the branch is read, and moved only from a head
   * Agentrail recorded, read again just before the move.
   */
  async function place(
    attempt: Loaded,
    api: GithubSetupPublisher,
    branch: string,
    head: string,
  ): Promise<'set' | 'taken' | 'moved_on'> {
    const recorded = await recordHead(database, attempt.scope, {
      attemptId: attempt.attemptId,
      headCommit: head,
      branchName: branch,
      now: now(),
    });
    if (!recorded) return 'moved_on';
    const at = await api.branchHead(branch);
    if (at === head) return 'set';
    if (
      at !== null &&
      !(await isRecordedHead(database, attempt.scope, {
        githubRepositoryId: attempt.githubRepositoryId,
        commit: at,
      }))
    )
      return 'taken';
    const set = await api.setBranch({ branch, commit: head, from: at });
    return set.kind === 'set' ? 'set' : 'taken';
  }

  /** The first candidate `head` could be put on; throws when every one is taken. */
  async function placeOnBranch(
    attempt: Loaded,
    api: GithubSetupPublisher,
    candidates: readonly string[],
    head: string,
  ): Promise<{ readonly branch: string } | 'moved_on'> {
    /* eslint-disable no-await-in-loop -- each branch is tried after the last was found taken */
    for (const candidate of candidates) {
      const placed = await place(attempt, api, candidate, head);
      if (placed === 'moved_on') return 'moved_on';
      if (placed === 'set') return { branch: candidate };
    }
    /* eslint-enable no-await-in-loop */
    throw new SdkSetupBranchesTakenError(
      `Every SDK setup branch tried for a repository holds someone else's commits (${String(candidates.length)} tried)`,
    );
  }

  /**
   * The repository's branches and latest pull request, and whether any of
   * its pull requests in the workspace is merged: refused at the start, and
   * merged meanwhile is refused at the publish. Every pull request
   * of the repository shown open, and the latest whatever it shows, is read
   * from GitHub now and applied first, so an older one merged with no
   * notice counts too.
   */
  async function mergedMeanwhile(attempt: Loaded, api: GithubSetupPublisher) {
    const branches = await listRepositoryBranches(
      database,
      attempt.scope,
      attempt.planRepositoryId,
    );
    const latest = branches.find((row) => row.pr_number !== null);
    const numbers = new Set(
      branches.flatMap((row) =>
        row.pr_number !== null && (row === latest || row.pr_state === 'open')
          ? [row.pr_number]
          : [],
      ),
    );
    const reads = new Map<number, GithubSetupPullRequest>();
    // One pull request after another on the repository's one token.
    /* eslint-disable no-await-in-loop */
    for (const number of numbers) {
      const read = await api.readPullRequest(number);
      if (read === null) continue;
      reads.set(number, read);
      await applyPullRequestState(database, attempt.scope, {
        githubRepositoryId: attempt.githubRepositoryId,
        number: read.number,
        url: read.url,
        state: read.state,
        updatedAt: new Date(read.updatedAt),
        now: now(),
      });
    }
    /* eslint-enable no-await-in-loop */
    const live =
      latest?.pr_number == null ? null : (reads.get(latest.pr_number) ?? null);
    const merged =
      [...reads.values()].some((read) => read.state === 'merged') ||
      (
        await listMergedRepositories(database, attempt.scope, [
          attempt.githubRepositoryId,
        ])
      ).has(attempt.githubRepositoryId);
    return { branches, latest, live, merged };
  }

  return {
    async check(data) {
      const attempt = await load(data);
      if (attempt === undefined) return { kind: 'moved_on' };
      if (attempt.connectionEnded)
        return fail(
          attempt,
          'connection_ended',
          ATTEMPT_SENTENCES.connection_ended,
        );
      const hashKey = await findWorkspaceHashKey(database, attempt.scope);
      const refused = await refusedWords(
        attempt,
        hashKey,
        await descriptionOf(attempt),
      );
      if (refused !== undefined) return refused;
      // Built and recorded by an earlier run of this hand-off.
      if (attempt.headCommit !== null)
        return { kind: 'built', head: attempt.headCommit };

      const commits = await readCommits(attempt);
      if (commits === undefined)
        return fail(attempt, 'no_result', PUBLISH_SENTENCES.no_result);
      const checked = await checkChange({
        commits,
        folders: attempt.snapshot.services.map((service) => service.appPath),
        hashKey,
        readFile: (blob) => readFile(attempt.attemptId, blob),
      });
      switch (checked.kind) {
        case 'no_changes':
          return noChanges(attempt);
        case 'unreadable':
          deps.report({
            level: 'error',
            error: new SdkSetupOutputUnreadableError(
              "Reading a setup attempt's files failed: a commit names a file that is not stored",
            ),
            context: { attemptId: attempt.attemptId },
          });
          return fail(attempt, 'no_result', PUBLISH_SENTENCES.no_result);
        case 'refused_change':
          // Nobody learns of a steered agent from a sentence on a row.
          deps.report({
            level: 'error',
            error: new SdkSetupChangeRefusedError(
              `The publish filter refused a setup change: ${checked.why}`,
            ),
            context: { attemptId: attempt.attemptId },
          });
          return fail(
            attempt,
            'refused_change',
            refusedChangeSentence(checked.why, checked.path),
          );
        case 'secret_found':
          deps.report({
            level: 'error',
            error: new SdkSetupChangeRefusedError(
              'The publish filter found a secret in a setup change',
            ),
            context: { attemptId: attempt.attemptId },
          });
          return fail(
            attempt,
            'secret_found',
            secretFoundSentence(checked.path),
          );
        case 'publishable':
          break;
      }
      // Before any write: a pull request merged since the start, with no
      // notice yet, ends the attempt here, and so does write access withdrawn.
      const opened = await publisherFor(attempt);
      if (opened.kind === 'ended') return opened.outcome;
      return refusedByGithub(attempt, async (): Promise<PublishCheck> => {
        if ((await mergedMeanwhile(attempt, opened.api)).merged)
          return fail(attempt, 'pr_merged', PUBLISH_SENTENCES.pr_merged);
        return {
          kind: 'store',
          blobs: [
            ...new Set(
              checked.commits.flatMap((commit) =>
                commit.changes.flatMap(({ blob }) =>
                  blob === null ? [] : [blob],
                ),
              ),
            ),
          ],
        };
      });
    },

    async storeBlobs(data, blobs) {
      const attempt = await load(data);
      if (attempt === undefined) return { kind: 'moved_on' };
      const opened = await publisherFor(attempt);
      if (opened.kind === 'ended') return opened.outcome;
      return refusedByGithub(attempt, async () => {
        const stored: Record<string, string> = {};
        // One write at a time: GitHub limits content writes a minute.
        /* eslint-disable no-await-in-loop */
        for (const blob of blobs) {
          const file = await readFile(attempt.attemptId, blob);
          if (file.kind !== 'read')
            throw new InvariantViolationError(
              "A setup attempt's file could not be read after the publish filter read it",
            );
          stored[blob] = await opened.api.createBlob(file.bytes);
        }
        /* eslint-enable no-await-in-loop */
        return { kind: 'stored' as const, blobs: stored };
      });
    },

    async buildCommits(data, { from, to, at, blobs }) {
      const attempt = await load(data);
      if (attempt === undefined) return { kind: 'moved_on' };
      const commits = await checkedCommits(attempt);
      const opened = await publisherFor(attempt);
      if (opened.kind === 'ended') return opened.outcome;
      const { api } = opened;
      return refusedByGithub(attempt, async () => {
        let point: BuildPoint;
        if (at === null) {
          const baseTree = await api.treeOf(attempt.baseCommit);
          point = { parent: attempt.baseCommit, tree: baseTree, baseTree };
        } else point = at;
        // One commit is the next's parent, so these cannot run together.
        /* eslint-disable no-await-in-loop */
        for (const commit of commits.slice(from, to)) {
          const changes: GithubTreeChange[] = commit.changes.map(
            ({ path, mode, blob }) => {
              if (blob === null || mode === null)
                return { path, deleted: true };
              const sha = blobs[blob];
              // The filter refused every other mode.
              if (sha === undefined || (mode !== '100644' && mode !== '100755'))
                throw new InvariantViolationError(
                  'A setup commit names a file the publish did not store',
                );
              return { path, mode, blob: sha };
            },
          );
          const tree = await api.createTree({ baseTree: point.tree, changes });
          const parent = await api.createCommit({
            message: inertCommitMessage(commit.message),
            tree,
            parent: point.parent,
          });
          point = { parent, tree, baseTree: point.baseTree };
        }
        /* eslint-enable no-await-in-loop */
        // Changes that undo each other leave the cloned tree: nothing changed.
        if (to >= commits.length && point.tree === point.baseTree)
          return noChanges(attempt);
        return {
          kind: 'building' as const,
          at: point,
          commits: commits.length,
        };
      });
    },

    async open(data, head) {
      const attempt = await load(data);
      if (attempt === undefined) return { kind: 'moved_on' };
      const opened = await publisherFor(attempt);
      if (opened.kind === 'ended') return opened.outcome;
      const { api, repository } = opened;
      return refusedByGithub(attempt, async (): Promise<PublishOutcome> => {
        // Read again here: the files and commits took a while.
        const { branches, latest, live, merged } = await mergedMeanwhile(
          attempt,
          api,
        );
        if (merged)
          return fail(attempt, 'pr_merged', PUBLISH_SENTENCES.pr_merged);
        // The description as it is written, scanned before the branch moves.
        const body = await descriptionOf(attempt);
        const refused = await refusedWords(
          attempt,
          await findWorkspaceHashKey(database, attempt.scope),
          body,
        );
        if (refused !== undefined) return refused;

        const placed = await placeOnBranch(
          attempt,
          api,
          branchCandidates({
            planId: attempt.planId,
            own: attempt.branchName,
            hasPullRequest: latest !== undefined,
            openHeadRef: live?.state === 'open' ? live.headRef : null,
            used: branches.flatMap((row) =>
              row.branch_name === null ? [] : [row.branch_name],
            ),
            tries: BRANCH_TRIES,
          }),
          head,
        );
        if (placed === 'moved_on') return { kind: 'moved_on' };
        const { branch } = placed;

        const existing = await api.findOpenPullRequest(branch);
        let pullRequest: GithubSetupPullRequest;
        let status: 'pr_opened' | 'pr_updated' = 'pr_opened';
        if (existing === null)
          pullRequest = await api.openPullRequest({
            title: SETUP_PULL_REQUEST_TITLE,
            body,
            head: branch,
            base: repository.defaultBranch,
          });
        else {
          await api.updatePullRequestBody({ number: existing.number, body });
          pullRequest = existing;
          // An earlier attempt's pull request, moved on; else this attempt's
          // own, opened by a run whose answer was lost.
          if (branches.some((row) => row.pr_number === existing.number))
            status = 'pr_updated';
        }
        const done = await endWithPullRequest(database, attempt.scope, {
          attemptId: attempt.attemptId,
          change: buildStatusChange({ status, changedBy: null, now: now() }),
          headCommit: head,
          branchName: branch,
          pullRequest: {
            number: pullRequest.number,
            url: pullRequest.url,
            updatedAt: new Date(pullRequest.updatedAt),
          },
        });
        return done ? ended(status) : { kind: 'moved_on' };
      });
    },

    async refreshSiblings(data) {
      const attempt = await load(data, ['pr_opened', 'pr_updated']);
      if (attempt === undefined || attempt.connectionEnded)
        return { rewritten: 0, failed: 0 };
      const rows = await listPlanPullRequests(
        database,
        attempt.scope,
        attempt.planId,
      );
      const hashKey = await findWorkspaceHashKey(database, attempt.scope);
      let rewritten = 0;
      let failed = 0;
      // One repository at a time: each is a token and a write, and few are open.
      /* eslint-disable no-await-in-loop */
      for (const row of rows) {
        if (
          row.plan_repository_id === attempt.planRepositoryId ||
          !isAgentrailsOpenPullRequest(row) ||
          row.pr_number === null ||
          row.base_commit === null
        )
          continue;
        const context = {
          attemptId: row.id,
          repository: row.full_name,
          pullRequest: row.pr_number,
        };
        const body = pullRequestBody({
          snapshot: sdkSetupPlanSnapshotSchema.parse(row.plan_snapshot),
          report: sdkSetupReportSchema.parse(row.report),
          baseCommit: row.base_commit,
          siblings: siblingsFrom(rows, row.plan_repository_id),
        });
        if (
          (await secretInPullRequest(
            { report: row.report, snapshot: row.plan_snapshot },
            body,
            hashKey,
          )) !== undefined
        ) {
          deps.report({
            level: 'error',
            error: new SdkSetupChangeRefusedError(
              "A setup pull request's rewritten description held a secret, so it was not written",
            ),
            context,
          });
          failed += 1;
          continue;
        }
        try {
          const opening = await github.openForPublishing({
            installationId: attempt.installationId,
            repositoryId: Number(row.github_repository_id),
          });
          if (opening.kind === 'refused') {
            deps.report({
              level: 'warn',
              error: new SdkSetupPublishTokenError(
                `Minting a token to rewrite an SDK setup pull request's description was refused (${opening.reason}): ${opening.message}`,
              ),
              context,
            });
            failed += 1;
            continue;
          }
          await opening.api.updatePullRequestBody({
            number: row.pr_number,
            body,
          });
          rewritten += 1;
        } catch (error: unknown) {
          // A description left one link short is written again by the plan's
          // next publish; GitHub asking to wait is waited out.
          if (
            !(error instanceof IntegrationReadRejectedError) &&
            !(error instanceof IntegrationReadUnavailableError)
          )
            throw error;
          deps.report({ level: 'warn', error, context });
          failed += 1;
        }
      }
      /* eslint-enable no-await-in-loop */
      return { rewritten, failed };
    },

    async giveUp(data) {
      return failAttempt(
        database,
        { orgId: data.orgId, workspaceId: data.workspaceId },
        {
          attemptId: data.attemptId,
          from: ['publishing'],
          failure: 'publish_gave_up',
          sentence: ATTEMPT_SENTENCES.publish_gave_up,
          now: now(),
        },
      );
    },
  };
}
