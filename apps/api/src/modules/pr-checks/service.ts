import type {
  PrCheckChanged,
  PrCheckSurface,
  PrCheckSurfaceBuilds,
} from '@agentrail/contracts';

import { listTestsOfPrCheck } from '../simulation-tests/repository.js';
import {
  prKeyOf,
  type PrBuildSignalData,
  type PrChangedData,
} from './events.js';
import { checkRunText } from './domain/report-text.js';
import { endEarly, findBuilds, matchRepository } from './find-builds.js';
import {
  checkScopeOf,
  checkUrlOf,
  openGithub,
  readCheck,
  repositoryRefOf,
  targetOf,
  type PrCheckContext,
  type PrCheckDependencies,
  type PrCheckTarget,
} from './job-context.js';
import {
  createCheckRun,
  markCheckRunSuperseded,
  openCheck,
  testsOn,
  type SupersededCheck,
} from './open-check.js';
import {
  checkFactsOf,
  earlyStage,
  endUnfinished,
  entriesOf,
  settleTest,
  stillConcluded,
  testedStage,
  testingStage,
  writeCheckRun,
  writeDiffComments,
  writeSummaryComment,
} from './report.js';
import {
  endPrCheck,
  findChecksAwaitingBuild,
  listOpenPrChecks,
  type OpenPrCheckState,
} from './repository.js';
import { buildRules, startEntryTests } from './start-test.js';
import { compareBuilds } from './what-changed.js';

type Scope = { readonly orgId: string; readonly workspaceId: string };

/**
 * PR checks' commands, each
 * one Inngest step of `pr-check-open`, `pr-check-look`, `pr-check-report` or
 * `pr-check-cancel`. Every answer is plain JSON: step answers cross Inngest.
 */
export function createPrCheckService(deps: PrCheckDependencies) {
  const context: PrCheckContext = {
    ...deps,
    now: deps.now ?? (() => new Date()),
  };

  return {
    open: (data: Exclude<PrChangedData, { trigger: 'closed' }>) =>
      openCheck(context, data),
    target: (scope: Scope, checkId: string) =>
      targetOf(context, scope, checkId),
    markSuperseded: (
      newer: PrCheckTarget,
      superseded: SupersededCheck & { githubCheckRunId: string },
    ) => markCheckRunSuperseded(context, newer, superseded),
    createCheckRun: (target: PrCheckTarget) => createCheckRun(context, target),

    /** The checks a build signal makes look again. */
    checksAwaitingBuild: (data: PrBuildSignalData) =>
      findChecksAwaitingBuild(context.database, {
        orgId: data.orgId,
        workspaceId: data.workspaceId,
        repositoryId: String(data.repositoryId),
        sha: data.sha,
      }),

    /**
     * Whether the check is a push check: its row was inserted
     * without entries, which a check that tests always has from its first
     * moment.
     */
    async isPushCheck(target: PrCheckTarget): Promise<boolean> {
      const row = await readCheck(context, target, target.checkId);
      return row.entries === null;
    },

    match: (target: PrCheckTarget) => matchRepository(context, target),
    findBuilds: (target: PrCheckTarget, surfaces: readonly PrCheckSurface[]) =>
      findBuilds(context, target, surfaces),
    compare: (
      target: PrCheckTarget,
      surfaces: readonly PrCheckSurface[],
      builds: readonly PrCheckSurfaceBuilds[],
    ) => compareBuilds(context, target, surfaces, builds),

    /** What changed, on the check run at once, before any run. */
    async writeChanged(target: PrCheckTarget): Promise<void> {
      // A close or a newer check between steps ended it: its own ending
      // stands on the check run.
      const row = await readCheck(context, target, target.checkId);
      if (row.state !== 'finding_builds') return;
      await writeCheckRun(context, target, { kind: 'changed' });
    },

    /** A push check ends after what changed, skipped. */
    endPushCheck: (target: PrCheckTarget) =>
      endEarly(context, target, 'not_tested_on_push'),

    /**
     * Starts every resolved entry's test, side B only. With no
     * entry resolved the check ends neutral with no reason, before any run.
     */
    async start(
      target: PrCheckTarget,
      input: {
        readonly surfaces: readonly PrCheckSurface[];
        readonly builds: readonly PrCheckSurfaceBuilds[];
        readonly changed: PrCheckChanged;
      },
    ) {
      const row = await readCheck(context, target, target.checkId);
      const rules = await buildRules(
        context,
        input.surfaces,
        input.builds,
        input.changed,
      );
      const started = await startEntryTests(context, target, {
        entries: entriesOf(row),
        rules,
      });
      if (started.kind === 'nothing_to_run')
        await endPrCheck(context.database, {
          ...checkScopeOf(target),
          expectedState: 'finding_builds',
          conclusion: 'neutral',
          reason: null,
          now: context.now(),
        });
      return started;
    },

    /**
     * The check run states each entry and the runs on the PR build, and the summary comment is created now that runs started.
     */
    async writeTesting(target: PrCheckTarget): Promise<void> {
      // A close or a newer check between steps ended it: an earlier stage
      // never overwrites its ending.
      const row = await readCheck(context, target, target.checkId);
      if (row.state !== 'testing') return;
      const stage = await testingStage(context, target);
      await writeCheckRun(context, target, stage);
      await writeSummaryComment(context, target, stage, true);
    },

    /**
     * A check that ended without a tested result: its check run completes
     * with why. A superseded check's run already says "Superseded by
     * <sha>", written by the step that superseded it. A push check and a
     * check with no runs never write the summary comment; an existing one
     * is edited only for a check that read its file.
     */
    async reportEarly(
      target: PrCheckTarget,
      fileMessage: string | null,
    ): Promise<void> {
      const stage = await earlyStage(context, target, fileMessage);
      if (stage === null || stage.reason === 'superseded') return;
      await writeCheckRun(context, target, stage);
      if (
        stage.push === null &&
        stage.reason !== 'pr_closed' &&
        stage.reason !== 'no_check_file' &&
        stage.reason !== 'invalid_check_file'
      )
        await writeSummaryComment(context, target, stage, false);
    },

    settle: (target: PrCheckTarget, testId: string) =>
      settleTest(context, target, testId),
    writeDiffComments: (target: PrCheckTarget) =>
      writeDiffComments(context, target),
    async writeTestedCheckRun(
      target: PrCheckTarget,
      placed: readonly number[],
    ): Promise<void> {
      if (!(await stillConcluded(context, target))) return;
      await writeCheckRun(
        context,
        target,
        await testedStage(context, target, placed),
      );
    },
    async writeTestedComment(
      target: PrCheckTarget,
      placed: readonly number[],
    ): Promise<void> {
      if (!(await stillConcluded(context, target))) return;
      await writeSummaryComment(
        context,
        target,
        await testedStage(context, target, placed),
        true,
      );
    },

    /**
     * Every test of the check has its runs still queued ended
     * `cancelled`; running runs finish. Per test, one cancelled run, which
     * the caller sends as settled so its result is worked out on what
     * finished.
     */
    async cancel(
      scope: Scope,
      checkId: string,
    ): Promise<{ testId: string; firstRunId: string }[]> {
      const tests = await listTestsOfPrCheck(context.database, {
        ...scope,
        prCheckId: checkId,
      });
      const settled: { testId: string; firstRunId: string }[] = [];
      for (const test of tests) {
        // One test at a time: each cancel is its own transaction.
        // eslint-disable-next-line no-await-in-loop
        const [first] = await context.tests.cancelTest({
          ...scope,
          testId: test.id,
        });
        if (first !== undefined)
          settled.push({ testId: test.id, firstRunId: first });
      }
      return settled;
    },

    /**
     * The PR was closed or merged: every open check of the PR
     * ends `pr_closed` (neutral; a push check skipped). Answers the checks
     * it ended.
     */
    async close(
      data: Extract<PrChangedData, { trigger: 'closed' }>,
    ): Promise<{ checkIds: string[] }> {
      const scope = { orgId: data.orgId, workspaceId: data.workspaceId };
      // A PR with no open check, as every PR of an installation without
      // Checks write is, costs no GitHub call.
      const open = await listOpenPrChecks(context.database, {
        ...scope,
        repositoryId: String(data.repository.id),
        prNumber: data.pullRequest.number,
      });
      if (open.length === 0) return { checkIds: [] };
      // Webhook order is not guaranteed: a close that arrives after the PR
      // was reopened ends nothing.
      const github = await context.github.openInstallation(data.installationId);
      const pull = await github.readPullRequest({
        owner: data.repository.owner,
        repo: data.repository.name,
        number: data.pullRequest.number,
      });
      if (pull.open) return { checkIds: [] };
      const ended: string[] = [];
      for (const check of open) {
        // A look may move a check on (finding builds → testing) between
        // the read and the end: the end is tried again from the state it
        // is in, while it is open.
        for (let state: OpenPrCheckState = check.state; ;) {
          // eslint-disable-next-line no-await-in-loop -- each try reads the state the last one missed
          const done = await endPrCheck(context.database, {
            ...scope,
            checkId: check.id,
            expectedState: state,
            conclusion: check.entries === null ? 'skipped' : 'neutral',
            reason: 'pr_closed',
            now: context.now(),
          });
          if (done !== undefined) {
            ended.push(check.id);
            break;
          }
          // eslint-disable-next-line no-await-in-loop
          const row = await readCheck(context, scope, check.id);
          if (row.state === 'ended') break;
          state = row.state;
        }
      }
      return { checkIds: ended };
    },

    async writeClosedCheckRun(target: PrCheckTarget): Promise<void> {
      if (target.githubCheckRunId === null) return;
      const row = await readCheck(context, target, target.checkId);
      if (row.conclusion === null) return;
      const github = await openGithub(context, target);
      await github.updateCheckRun({
        ...repositoryRefOf(target),
        checkRunId: target.githubCheckRunId,
        conclusion: row.conclusion,
        ...checkRunText(await checkFactsOf(context, target), {
          kind: 'ended_early',
          conclusion: row.conclusion,
          reason: 'pr_closed',
          push: null,
          fileMessage: null,
          entries: [],
        }),
      });
    },

    endUnfinished: (target: PrCheckTarget) => endUnfinished(context, target),

    /**
     * The report event of a check whose test ended, carrying the PR's
     * concurrency key; null when the workspace no longer holds the GitHub
     * installation, so nothing can be written for it.
     */
    async reportEventOf(scope: Scope, checkId: string, testId: string) {
      const target = await targetOf(context, scope, checkId);
      if (target === null) return null;
      return {
        schemaVersion: 1 as const,
        ...scope,
        prKey: prKeyOf(
          target.installationId,
          target.repositoryId,
          target.prNumber,
        ),
        checkId,
        testId,
      };
    },

    /**
     * A report that failed for good after the check was concluded: its
     * check run is completed from the stored conclusion, so nothing on the
     * PR stays in progress. False when the check was not concluded.
     */
    async completeConcluded(target: PrCheckTarget): Promise<boolean> {
      const row = await readCheck(context, target, target.checkId);
      if (row.state !== 'ended' || row.reason !== null) return false;
      await writeCheckRun(
        context,
        target,
        await testedStage(context, target, []),
      );
      return true;
    },

    /** The PR's open check of the event's head and kind, if opening got that far. */
    async openCheckOf(
      data: Exclude<PrChangedData, { trigger: 'closed' }>,
    ): Promise<string | null> {
      const open = await listOpenPrChecks(context.database, {
        orgId: data.orgId,
        workspaceId: data.workspaceId,
        repositoryId: String(data.repository.id),
        prNumber: data.pullRequest.number,
      });
      const tests = testsOn(data);
      return (
        open.find(
          (one) =>
            one.head_sha === data.pullRequest.headSha &&
            (one.entries !== null) === tests,
        )?.id ?? null
      );
    },
    checkUrl: (checkId: string) => checkUrlOf(context, checkId),
  };
}

export type PrCheckService = ReturnType<typeof createPrCheckService>;
