import { InvariantViolationError } from '../../errors/index.js';
import type { PrChangedData } from './events.js';
import { checkRunText, supersededTitle } from './domain/report-text.js';
import {
  checkScopeOf,
  checkUrlOf,
  draftUrlOf,
  openGithub,
  readCheck,
  repositoryRefOf,
  type PrCheckContext,
  type PrCheckTarget,
} from './job-context.js';
import { readCheckFile } from './check-file.js';
import {
  endPrCheck,
  findEndedAtOpen,
  findPrCheckTitleByCheckRun,
  insertPrCheck,
  listOpenPrChecks,
  setPrCheckRunId,
} from './repository.js';

/** Re-run was pressed on a check run no check of this repository has. */
export class PrCheckRerunUnknownError extends Error {
  override readonly name = 'PrCheckRerunUnknownError';
}

/** A check this one ended as superseded, with its check run to mark. */
export interface SupersededCheck {
  readonly checkId: string;
  readonly githubCheckRunId: string | null;
  /** A push check always ends skipped; a check that tests, neutral. */
  readonly conclusion: 'neutral' | 'skipped';
}

export type OpenOutcome =
  | {
      readonly kind: 'opened';
      readonly checkId: string;
      /** A check that tests, or a push check. */
      readonly tests: boolean;
      /** The PR's open checks this one ended. */
      readonly superseded: readonly SupersededCheck[];
      /**
       * Inserted already ended: no `agentrail.yml` at the head, or one that
       * does not parse; the parse message goes on the check run.
       */
      readonly endedAtOpen: boolean;
      readonly fileMessage: string | null;
    }
  /** The PR already has an open check of this head commit: nothing new opens. */
  | { readonly kind: 'already_open' }
  /** A push or ready event whose commit is not the PR's head now (it came late). Ignored. */
  | { readonly kind: 'not_newest_head' }
  /** GitHub says the PR is closed or merged now. Ignored. */
  | { readonly kind: 'pr_closed' }
  /**
   * The installation does not grant Checks write, so no check run could be
   * written: nothing opens, and no row is written.
   */
  | { readonly kind: 'checks_not_granted' };

/**
 * Whether the event opens a check that tests: opened as ready,
 * marked ready, or Re-run. A push and a reopen open a push check.
 */
export function testsOn(
  data: Exclude<PrChangedData, { trigger: 'closed' }>,
): boolean {
  if (data.trigger === 'rerun') return true;
  return data.action === 'opened' || data.action === 'ready_for_review';
}

/**
 * Opens the check, when the installation grants Checks
 * write, which the token's mint answers at no extra call (an installation
 * read only when the mint's answer leaves it out): reads the PR's
 * head now, the merge base
 * (stored as `base_sha`) and the check file at the head, all before the
 * transaction. Then, in one transaction, ends the checks this one supersedes
 * and inserts it with its entries, so `pr_checks_open_unique` sees them
 * ended first and a look started by a build signal never sees a check that
 * tests without its entries.
 *
 * Supersede: a check that tests ends an open push check of its own head
 * and, when its head is the PR's head, every open check of another head. A
 * Re-run on an older commit ends nothing newer. A push check ends only
 * older open push checks, never a check that tests.
 */
export async function openCheck(
  context: PrCheckContext,
  data: Exclude<PrChangedData, { trigger: 'closed' }>,
): Promise<OpenOutcome> {
  const scope = { orgId: data.orgId, workspaceId: data.workspaceId };
  const tests = testsOn(data);
  const github = await context.github.openInstallation(data.installationId);
  if (!(await github.grantsChecksWrite()))
    return { kind: 'checks_not_granted' };
  const repository = {
    owner: data.repository.owner,
    repo: data.repository.name,
  };
  const pull = await github.readPullRequest({
    ...repository,
    number: data.pullRequest.number,
  });
  // Webhook order is not guaranteed: a PR already closed or merged opens
  // nothing, whatever push event arrives after its closed one.
  if (!pull.open) return { kind: 'pr_closed' };
  const newest = pull.headSha === data.pullRequest.headSha;
  // A Re-run tests the commit it was pressed on, older or not.
  if (!newest && data.trigger !== 'rerun') return { kind: 'not_newest_head' };
  const repositoryId = String(data.repository.id);
  const prTitle =
    data.trigger === 'pull_request'
      ? data.pullRequest.title
      : await rerunTitle(context, scope, repositoryId, data.checkRunId);
  const base = await github.mergeBase({
    ...repository,
    baseRef: data.pullRequest.baseRef,
    headSha: data.pullRequest.headSha,
  });
  const file = await readCheckFile(context, {
    ...scope,
    installationId: data.installationId,
    ...repository,
    headSha: data.pullRequest.headSha,
    resolve: tests,
  });
  const pr = { ...scope, repositoryId, prNumber: data.pullRequest.number };
  return context.database.transaction().execute(async (tx) => {
    const open = await listOpenPrChecks(tx, { ...pr, lock: true });
    const sameHead = open.find(
      (one) => one.head_sha === data.pullRequest.headSha,
    );
    if (sameHead !== undefined) {
      const sameKind = (sameHead.entries !== null) === tests;
      // No check run yet: a retry of an open whose answer was lost after it
      // committed, so the job goes on with the check it opened.
      if (
        sameKind &&
        sameHead.state === 'finding_builds' &&
        sameHead.github_check_run_id === null
      )
        return {
          kind: 'opened',
          checkId: sameHead.id,
          tests,
          superseded: [],
          endedAtOpen: false,
          fileMessage: null,
        } as const;
      // A check that tests only ends a push check of its own head.
      if (!tests || sameHead.entries !== null)
        return { kind: 'already_open' } as const;
    }
    const ending = open
      .filter((one) => {
        if (one.head_sha === data.pullRequest.headSha) return tests;
        if (tests) return newest;
        return one.entries === null;
      })
      .map((one) => ({
        ...one,
        conclusion:
          one.entries === null ? ('skipped' as const) : ('neutral' as const),
      }));
    for (const one of ending) {
      // eslint-disable-next-line no-await-in-loop -- one PR's few open checks, in one transaction
      const ended = await endPrCheck(tx, {
        ...scope,
        checkId: one.id,
        expectedState: one.state,
        conclusion: one.conclusion,
        reason: 'superseded',
        now: context.now(),
      });
      // The rows are locked, so each still holds the state read; a miss is
      // a broken invariant, and the step retries from the start.
      if (ended === undefined)
        throw new InvariantViolationError(
          `Opening a PR check failed: check ${one.id} changed while locked`,
        );
    }
    if (file.kind === 'missing' || file.kind === 'invalid') {
      const earlier = await findEndedAtOpen(tx, {
        ...pr,
        headSha: data.pullRequest.headSha,
      });
      if (earlier !== undefined)
        return {
          kind: 'opened',
          checkId: earlier.id,
          tests,
          superseded: ending.map((one) => ({
            checkId: one.id,
            githubCheckRunId: one.github_check_run_id,
            conclusion: one.conclusion,
          })),
          endedAtOpen: true,
          fileMessage: file.kind === 'invalid' ? file.message : null,
        } as const;
    }
    const endedAtOpen =
      file.kind === 'missing'
        ? { conclusion: 'skipped' as const, reason: 'no_check_file' as const }
        : file.kind === 'invalid'
          ? {
              conclusion: 'neutral' as const,
              reason: 'invalid_check_file' as const,
            }
          : null;
    const inserted = await insertPrCheck(tx, {
      ...scope,
      repository: data.repository.fullName,
      repositoryId,
      prNumber: data.pullRequest.number,
      prTitle,
      headSha: data.pullRequest.headSha,
      baseRef: data.pullRequest.baseRef,
      baseSha: base.sha,
      entries: file.kind === 'resolved' ? file.entries : null,
      ended:
        endedAtOpen === null ? null : { ...endedAtOpen, now: context.now() },
    });
    return {
      kind: 'opened',
      checkId: inserted.id,
      tests,
      superseded: ending.map((one) => ({
        checkId: one.id,
        githubCheckRunId: one.github_check_run_id,
        conclusion: one.conclusion,
      })),
      endedAtOpen: endedAtOpen !== null,
      fileMessage: file.kind === 'invalid' ? file.message : null,
    } as const;
  });
}

async function rerunTitle(
  context: PrCheckContext,
  scope: { orgId: string; workspaceId: string },
  repositoryId: string,
  checkRunId: number,
): Promise<string> {
  const rerun = await findPrCheckTitleByCheckRun(context.database, {
    ...scope,
    repositoryId,
    githubCheckRunId: String(checkRunId),
  });
  if (rerun === undefined)
    throw new PrCheckRerunUnknownError(
      'Opening a re-run PR check failed: no check of the repository has the re-run check run',
    );
  return rerun.pr_title;
}

/** Completes the superseded check's check run, "Superseded by <sha7>". */
export async function markCheckRunSuperseded(
  context: PrCheckContext,
  newer: PrCheckTarget,
  superseded: { githubCheckRunId: string; conclusion: 'neutral' | 'skipped' },
): Promise<void> {
  const github = await openGithub(context, newer);
  await github.updateCheckRun({
    ...repositoryRefOf(newer),
    checkRunId: Number(superseded.githubCheckRunId),
    conclusion: superseded.conclusion,
    title: supersededTitle(newer.headSha),
    summary: `A newer check, on ${newer.headSha.slice(0, 7)}, replaced this one. This one reports nothing more on the PR; what it found stays in Agentrail.`,
  });
}

/**
 * Creates the "Agentrail" check run, in progress, and stores its id. A retry
 * after the id was stored creates no second run, and neither does one after
 * a create whose answer was lost: the run with this check's details link is
 * stored instead. A check inserted ended (no file, an invalid file) gets one,
 * which the open step completes at once; a check ended otherwise before its
 * run existed gets none: nothing would ever complete it.
 */
export async function createCheckRun(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<void> {
  const row = await readCheck(context, target, target.checkId);
  if (row.github_check_run_id !== null) return;
  if (
    row.state === 'ended' &&
    row.reason !== 'no_check_file' &&
    row.reason !== 'invalid_check_file'
  )
    return;
  const github = await openGithub(context, target);
  const detailsUrl = checkUrlOf(context, target.checkId);
  const repository = repositoryRefOf(target);
  const existing = await github.findCheckRun({
    ...repository,
    headSha: target.headSha,
    detailsUrl,
  });
  const run =
    existing ??
    (await github.createCheckRun({
      ...repository,
      headSha: target.headSha,
      detailsUrl,
      ...checkRunText(
        {
          repository: target.repository,
          headSha: target.headSha,
          baseRef: target.baseRef,
          baseSha: target.baseSha,
          builds: [],
          changed: null,
          checkUrl: detailsUrl,
          draftUrl: draftUrlOf(context, target.repository),
        },
        { kind: 'finding_builds' },
      ),
    }));
  await setPrCheckRunId(context.database, {
    ...checkScopeOf(target),
    githubCheckRunId: String(run.id),
  });
}
