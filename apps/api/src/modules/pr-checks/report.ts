import {
  prCheckBuildsSchema,
  prCheckChangedSchema,
  prCheckEntriesSchema,
  simulationTestResultSchema,
  type PrCheckConclusion,
  type PrCheckEntries,
  type PrCheckReason,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import { observeRuns } from '../recommendations/observe.js';
import { createSimulationAnalyticsService } from '../simulation-analytics/index.js';
import { listTestsOfPrCheck } from '../simulation-tests/repository.js';
import {
  readVersionContents,
  readWorkflowHeads,
} from '../workflows/repository.js';
import {
  conclusionOf,
  entryResultOf,
  needsBaseRuns,
  sidesOf,
  type EntryTest,
} from './domain/conclusion.js';
import { githubLabels } from './domain/harness-labels.js';
import {
  addedLinesOf,
  lineFor,
  type AddedLine,
  type RunObservation,
} from './domain/problems.js';
import {
  checkRunText,
  commentText,
  diffCommentText,
  SUMMARY_MARKER,
  type CheckFacts,
  type CheckStage,
  type EntryFacts,
} from './domain/report-text.js';
import {
  checkScopeOf,
  checkUrlOf,
  draftUrlOf,
  openGithub,
  pullRequestRefOf,
  readCheck,
  repositoryRefOf,
  runUrlOf,
  scopeOf,
  type PrCheckContext,
  type PrCheckTarget,
} from './job-context.js';
import {
  endPrCheck,
  findLastTestedCheck,
  listTestedHeads,
  listPairNames,
  lockPrCheck,
} from './repository.js';
import { addBaseRuns } from './start-test.js';

const analytics = createSimulationAnalyticsService();

/** What the check run and the comment show of the check itself. */
export async function checkFactsOf(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<CheckFacts> {
  const row = await readCheck(context, target, target.checkId);
  return {
    repository: target.repository,
    headSha: target.headSha,
    baseRef: target.baseRef,
    baseSha: target.baseSha,
    builds: row.builds === null ? [] : prCheckBuildsSchema.parse(row.builds),
    changed:
      row.changed === null ? null : prCheckChangedSchema.parse(row.changed),
    checkUrl: checkUrlOf(context, target.checkId),
    draftUrl: draftUrlOf(context, target.repository),
  };
}

/** The check's stored entries; empty for a push check or a check with no valid file. */
export function entriesOf(row: { readonly entries: unknown }): PrCheckEntries {
  return row.entries === null ? [] : prCheckEntriesSchema.parse(row.entries);
}

/** Each entry's test as stored, by test id. */
async function entryTestsOf(
  executor: DatabaseExecutor,
  target: PrCheckTarget,
): Promise<Map<string, EntryTest>> {
  const tests = await listTestsOfPrCheck(executor, {
    ...scopeOf(target),
    prCheckId: target.checkId,
  });
  return new Map(
    tests.map((test) => [
      test.id,
      {
        ended: test.ended_at !== null,
        result:
          test.result === null
            ? null
            : simulationTestResultSchema.parse(test.result),
      },
    ]),
  );
}

/**
 * Each entry as GitHub shows it: its harness label, its result and its counts on each build.
 */
export async function entryFactsOf(
  context: PrCheckContext,
  target: PrCheckTarget,
  entries: PrCheckEntries,
  tests: ReadonlyMap<string, EntryTest>,
): Promise<EntryFacts[]> {
  const pairs = await listPairNames(
    context.database,
    entries.flatMap((entry) =>
      entry.agentModelId === null ? [] : [entry.agentModelId],
    ),
  );
  const labels = githubLabels(
    pairs.map((pair) => ({
      id: pair.agent_model_id,
      harnessName: pair.harness,
      modelId: pair.model,
    })),
  );
  return entries.map((entry) => {
    const test =
      entry.testId === null ? null : (tests.get(entry.testId) ?? null);
    const sides = sidesOf(test?.result ?? null);
    return {
      workflow: entry.workflow,
      agent: entry.agent,
      label:
        entry.agentModelId === null
          ? null
          : (labels.get(entry.agentModelId) ?? null),
      runs: entry.runs,
      problem: entry.problem,
      result: entryResultOf(entry, test),
      pr:
        sides === null
          ? null
          : { counted: sides.pr.counted, done: sides.pr.done },
      base:
        sides === null || sides.base.runs === 0
          ? null
          : { counted: sides.base.counted, done: sides.base.done },
    };
  });
}

/** Updates the check run; a stage that ends the check also completes it. */
export async function writeCheckRun(
  context: PrCheckContext,
  target: PrCheckTarget,
  stage: CheckStage,
): Promise<void> {
  // The check run is created by the open step; with none (the check ended
  // before it was made) there is nothing to update.
  const row = await readCheck(context, target, target.checkId);
  if (row.github_check_run_id === null) return;
  const github = await openGithub(context, target);
  const facts = await checkFactsOf(context, target);
  await github.updateCheckRun({
    ...repositoryRefOf(target),
    checkRunId: Number(row.github_check_run_id),
    ...(stage.kind === 'ended_early' || stage.kind === 'tested'
      ? { conclusion: stage.conclusion }
      : {}),
    ...checkRunText(facts, stage),
  });
}

/**
 * Writes the PR's summary comment, found by its marker among
 * the app's comments, for the PR's newest tested commit only, in commit
 * order: the check must be the newest check of its own commit that read its
 * file, and no other tested commit of the PR may come after its commit. Created only
 * when runs start (`create`); otherwise only an existing one is edited. A
 * push check never writes it.
 */
export async function writeSummaryComment(
  context: PrCheckContext,
  target: PrCheckTarget,
  stage: CheckStage,
  create: boolean,
): Promise<void> {
  const pr = {
    ...scopeOf(target),
    repositoryId: String(target.repositoryId),
    prNumber: target.prNumber,
  };
  const ofItsCommit = await findLastTestedCheck(context.database, {
    ...pr,
    headSha: target.headSha,
  });
  if (ofItsCommit?.id !== target.checkId) return;
  const github = await openGithub(context, target);
  const ref = pullRequestRefOf(target);
  const others = (await listTestedHeads(context.database, pr)).filter(
    (head) => head !== target.headSha,
  );
  for (const head of others) {
    // A later commit has this one as its merge base with it (GitHub's
    // compare); a few tested commits per PR, read one at a time.
    // eslint-disable-next-line no-await-in-loop
    const base = await github.mergeBase({
      ...repositoryRefOf(target),
      baseRef: target.headSha,
      headSha: head,
    });
    if (base.sha === target.headSha) return;
  }
  const comments = await github.listIssueComments(ref);
  const ours = comments.find(
    (comment) => comment.byApp && comment.body.includes(SUMMARY_MARKER),
  );
  const body = commentText(await checkFactsOf(context, target), stage);
  if (ours !== undefined) {
    await github.updateIssueComment({
      ...repositoryRefOf(target),
      commentId: ours.id,
      body,
    });
    return;
  }
  if (create) await github.createIssueComment({ ...ref, body });
}

/** What a check that is testing shows: its entries and the runs on the PR build. */
export async function testingStage(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<Extract<CheckStage, { kind: 'testing' }>> {
  const row = await readCheck(context, target, target.checkId);
  const entries = entriesOf(row);
  const facts = await entryFactsOf(
    context,
    target,
    entries,
    await entryTestsOf(context.database, target),
  );
  return {
    kind: 'testing',
    entries: facts,
    runs: facts.reduce(
      (sum, entry) => sum + (entry.result === 'unresolved' ? 0 : entry.runs),
      0,
    ),
  };
}

/**
 * The report of a check that ended without a tested result, from its stored
 * ending: a push check names the PR's last tested check; an
 * invalid file shows what is wrong; a check whose entries all failed
 * to resolve lists them.
 */
export async function earlyStage(
  context: PrCheckContext,
  target: PrCheckTarget,
  fileMessage: string | null,
): Promise<Extract<CheckStage, { kind: 'ended_early' }> | null> {
  const row = await readCheck(context, target, target.checkId);
  if (row.state !== 'ended' || row.conclusion === null) return null;
  const entries = entriesOf(row);
  // A check that tested ends with no reason and is reported by the report
  // step; one with entries and no reason ended before any run.
  if (row.reason === null && entries.some((entry) => entry.testId !== null))
    return null;
  const push =
    row.entries === null &&
    row.reason !== 'no_check_file' &&
    row.reason !== 'invalid_check_file';
  let lastTested = null;
  if (push) {
    const found = await findLastTestedCheck(context.database, {
      ...scopeOf(target),
      repositoryId: String(target.repositoryId),
      prNumber: target.prNumber,
    });
    lastTested =
      found === undefined
        ? null
        : {
            headSha: found.head_sha,
            conclusion: found.state === 'ended' ? found.conclusion : null,
          };
  }
  return {
    kind: 'ended_early',
    conclusion: row.conclusion,
    reason: row.reason,
    push: push ? { lastTested } : null,
    fileMessage,
    entries: await entryFactsOf(context, target, entries, new Map()),
  };
}

export type SettleOutcome =
  /** The ended test's entry failed on the PR build: its base runs were queued. */
  | { readonly kind: 'base_runs' }
  /** Another entry is still testing. */
  | { readonly kind: 'waiting' }
  /** The check ended meanwhile (superseded, closed, could not finish). */
  | { readonly kind: 'ended' }
  | { readonly kind: 'concluded'; readonly conclusion: PrCheckConclusion };

/**
 * One test of the check ended. If its entry needs base runs they
 * are queued; otherwise the first run that finds every entry settled ends
 * the check with its conclusion, under the check row's lock and only while
 * it is `testing`, so the conclusion is written once. A run that finds the
 * check already ended with its own conclusion (a retry, or another test's
 * end) reports it again; the writes after are safe to repeat.
 */
export async function settleTest(
  context: PrCheckContext,
  target: PrCheckTarget,
  testId: string,
): Promise<SettleOutcome> {
  const row = await readCheck(context, target, target.checkId);
  const entry = entriesOf(row).find((one) => one.testId === testId);
  if (entry?.scenarioVersionId == null)
    throw new InvariantViolationError(
      `Settling PR check ${target.checkId} failed: test ${testId} is no entry's`,
    );
  const tests = await entryTestsOf(context.database, target);
  if (row.state === 'testing' && needsBaseRuns(tests.get(testId) ?? null)) {
    const added = await addBaseRuns(context, target, {
      testId,
      scenarioVersionId: entry.scenarioVersionId,
    });
    if (added.kind === 'added') return { kind: 'base_runs' };
  }
  return context.database.transaction().execute(async (tx) => {
    const locked = await lockPrCheck(tx, checkScopeOf(target));
    if (locked === undefined)
      throw new InvariantViolationError(
        `Settling PR check ${target.checkId} failed: the check is gone`,
      );
    // Ended with no reason is ended with its own conclusion: this run, a
    // retry after the answer was lost, or a test end that arrived after the
    // conclusion reports it. Every write after is safe to repeat (the
    // review's marker, the check run, the summary edit).
    if (locked.state === 'ended')
      return locked.reason === null && locked.conclusion !== null
        ? ({ kind: 'concluded', conclusion: locked.conclusion } as const)
        : ({ kind: 'ended' } as const);
    if (locked.state !== 'testing') return { kind: 'ended' } as const;
    const current = await entryTestsOf(tx, target);
    const conclusion = conclusionOf(
      entriesOf(locked).map((one) =>
        entryResultOf(
          one,
          one.testId === null ? null : (current.get(one.testId) ?? null),
        ),
      ),
    );
    if (conclusion === null) return { kind: 'waiting' } as const;
    await endPrCheck(tx, {
      ...checkScopeOf(target),
      expectedState: 'testing',
      conclusion,
      reason: null,
      now: context.now(),
    });
    return { kind: 'concluded', conclusion } as const;
  });
}

/**
 * Whether the check still ends with its own tested conclusion: a close or a
 * newer Re-run between the report's steps ends it with a reason first, and
 * from then on the PR shows nothing more for it.
 */
export async function stillConcluded(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<boolean> {
  const row = await readCheck(context, target, target.checkId);
  return row.state === 'ended' && row.reason === null;
}

/**
 * What a tested check shows: its entries, and each failed entry's
 * comment that found no added line, which goes in the summary instead.
 */
export async function testedStage(
  context: PrCheckContext,
  target: PrCheckTarget,
  placed: readonly number[],
): Promise<Extract<CheckStage, { kind: 'tested' }>> {
  const row = await readCheck(context, target, target.checkId);
  if (row.conclusion === null)
    throw new InvariantViolationError(
      `Reporting PR check ${target.checkId} failed: it has not ended`,
    );
  const failures = await failuresOf(context, target);
  const done = new Set(placed);
  return {
    kind: 'tested',
    conclusion: row.conclusion,
    entries: failures.facts,
    unplaced: failures.failed
      .filter((one) => !done.has(one.index))
      .map((one) => one.comment),
  };
}

/** A failed entry, its comment's text, and where its failing place is. */
interface Failure {
  readonly index: number;
  readonly comment: string;
  readonly evidence: RunObservation | undefined;
}

/**
 * The entries as GitHub shows them, and each entry new in this PR with its
 * comment (`diffCommentText`): what the first counted PR-build run that did
 * not do the job did and what the build answered, with links to that run
 * and a base run that did.
 */
async function failuresOf(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<{ facts: EntryFacts[]; failed: Failure[] }> {
  const row = await readCheck(context, target, target.checkId);
  const entries = entriesOf(row);
  const tests = await entryTestsOf(context.database, target);
  const facts = await entryFactsOf(context, target, entries, tests);
  const checkFacts = await checkFactsOf(context, target);
  const failures = facts.flatMap((fact, index) => {
    if (fact.result !== 'new_in_this_pr') return [];
    const testId = entries[index]?.testId ?? null;
    const [pair] =
      testId === null ? [] : (tests.get(testId)?.result?.pairs ?? []);
    const counted = pair?.counted;
    if (testId === null || counted === undefined)
      throw new InvariantViolationError(
        `PR check ${target.checkId}'s failed entry has no counted runs`,
      );
    const prRunId = counted.b.runIds.find(
      (id) => !counted.b.doneRunIds.includes(id),
    );
    if (prRunId === undefined)
      throw new InvariantViolationError(
        `PR check ${target.checkId}'s failed entry has no PR-build run that failed`,
      );
    return [
      {
        index,
        fact,
        testId,
        prRunId,
        baseRunId: counted.a.doneRunIds[0] ?? null,
      },
    ];
  });
  const observations = await observationsOf(
    context,
    target,
    failures.map((one) => ({ testId: one.testId, runId: one.prRunId })),
  );
  const failed = failures.map(({ index, fact, testId, prRunId, baseRunId }) => {
    const evidence = observations.get(testId)?.get(prRunId);
    return {
      index,
      evidence,
      comment: diffCommentText({
        facts: checkFacts,
        entry: fact,
        evidence: evidence ?? null,
        prRunId,
        baseRunId,
        runUrl: (runId) => runUrlOf(context, runId),
      }),
    };
  });
  return { facts, failed };
}

/** What the recommendations pass observed on the given (test, run) pairs, grouped by test then run. */
async function observationsOf(
  context: PrCheckContext,
  target: PrCheckTarget,
  testRuns: readonly { testId: string; runId: string }[],
): Promise<Map<string, Map<string, RunObservation>>> {
  if (testRuns.length === 0) return new Map();
  const scope = scopeOf(target);
  const versionId = await context.snapshots.currentVersionId(scope);
  if (versionId === undefined) return new Map();
  const runs = await analytics.readPassRuns(context.database, scope, {
    testRuns,
  });
  const unique = <T>(values: readonly (T | null)[]) => [
    ...new Set(values.filter((value): value is T => value !== null)),
  ];
  const [snapshot, heads, contents] = await Promise.all([
    context.snapshots.readVaultSnapshot(scope, versionId),
    readWorkflowHeads(
      context.database,
      scope,
      unique(runs.map((run) => run.workflowId)),
    ),
    readVersionContents(
      context.database,
      scope,
      unique(runs.map((run) => run.workflowVersionId)),
    ),
  ]);
  const observations = new Map<string, RunObservation>();
  for (const one of observeRuns(runs, snapshot, { heads, contents }))
    if (!observations.has(one.run.runId))
      observations.set(one.run.runId, {
        runId: one.run.runId,
        whatHappened: one.whatHappened,
        place: one.displayPlace ?? one.place,
        quote: one.quote,
        request: one.request,
        reply: one.reply,
      });
  const byTest = new Map<string, Map<string, RunObservation>>();
  for (const run of runs) {
    const evidence = observations.get(run.runId);
    if (!evidence || !run.testId) continue;
    const entries = byTest.get(run.testId) ?? new Map<string, RunObservation>();
    entries.set(run.runId, evidence);
    byTest.set(run.testId, entries);
  }
  return byTest;
}

/** Marks one check's review, so a retry posts no second one and a Re-run posts its own. */
function reviewMarkerOf(checkId: string): string {
  return `<!-- agentrail:pr-check-review:${checkId} -->`;
}

/**
 * The diff comments: each entry that failed as new in this PR
 * gets one, on the added line its failing place is declared in, all in one
 * review; an entry with no such line goes in the summary. Answers the
 * entry indexes placed.
 */
export async function writeDiffComments(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<number[]> {
  if (!(await stillConcluded(context, target))) return [];
  const { failed } = await failuresOf(context, target);
  if (failed.length === 0) return [];
  const github = await openGithub(context, target);
  const files = await github.pullRequestFiles(pullRequestRefOf(target));
  const added: AddedLine[] = files.flatMap((file) =>
    file.patch === null ? [] : addedLinesOf(file.filename, file.patch),
  );
  const comments = failed.flatMap((one) => {
    const line =
      one.evidence?.place == null
        ? undefined
        : lineFor(one.evidence.place, one.evidence.quote, added);
    return line === undefined
      ? []
      : [
          {
            index: one.index,
            path: line.path,
            line: line.line,
            body: one.comment,
          },
        ];
  });
  if (comments.length === 0) return [];
  const marker = reviewMarkerOf(target.checkId);
  // A retry after GitHub took the review but the answer was lost posts no
  // second one.
  if (!(await github.appReviewedWith({ ...pullRequestRefOf(target), marker })))
    await github.createReview({
      ...pullRequestRefOf(target),
      commitId: target.headSha,
      body: `${marker}\nAgentrail: ${String(comments.length)} listed ${comments.length === 1 ? 'job fails' : 'jobs fail'} with this PR and ${comments.length === 1 ? 'passes' : 'pass'} on the base build.`,
      comments: comments.map(({ path, line, body }) => ({ path, line, body })),
    });
  return comments.map((comment) => comment.index);
}

/** The neutral ending of a check whose job failed for good. */
export async function endUnfinished(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<boolean> {
  const row = await readCheck(context, target, target.checkId);
  if (row.state === 'ended') return false;
  const ended = await endPrCheck(context.database, {
    ...checkScopeOf(target),
    expectedState: row.state,
    conclusion: row.entries === null ? 'skipped' : 'neutral',
    reason: 'could_not_finish' satisfies PrCheckReason,
    now: context.now(),
  });
  return ended !== undefined;
}
