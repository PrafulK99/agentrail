import type { Inngest } from 'inngest';

import {
  PR_CHECK_REPORT,
  prCheckReportEventSchema,
  type PrCheckService,
} from '../../../modules/pr-checks/index.js';
import {
  SIMULATION_TEST_ENDED,
  SIMULATION_TEST_RUN_SETTLED,
  simulationTestEndedSchema,
} from '../../../modules/simulation-tests/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { stepWork } from './step-work.js';

/**
 * `pr-check-test-ended`: the engine's `test.ended` for a PR check's test
 * names the check but no PR, so it cannot run in the PR's concurrency group.
 * This hands it on as `pr-check/report` with the PR's key, and writes
 * nothing to GitHub itself.
 */
export function createPrCheckTestEndedFunction(
  inngest: Inngest,
  checks: PrCheckService,
) {
  return inngest.createFunction(
    {
      id: 'pr-check-test-ended',
      retries: 4,
      triggers: [
        { event: SIMULATION_TEST_ENDED, if: 'event.data.prCheckId != null' },
      ],
    },
    async ({ event, step }) => {
      const parsed = simulationTestEndedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('A test ended with an unreadable event', {
          cause: parsed.error,
        });
      const { orgId, workspaceId, prCheckId, testId } = parsed.data;
      if (prCheckId === null)
        throw new EventContractError(
          "A PR check's report was asked for by a test with no PR check",
        );
      const report = await step.run('report-event', () =>
        stepWork(() =>
          checks.reportEventOf({ orgId, workspaceId }, prCheckId, testId),
        ),
      );
      // The app was removed: nothing can be written for the check.
      if (report === null) return { kind: 'no_installation' };
      await step.sendEvent('send-report', {
        name: PR_CHECK_REPORT,
        data: report,
      });
      return { kind: 'handed_on' };
    },
  );
}

/**
 * `pr-check-report`: one of the check's tests ended. Under the check row's lock,
 * its entry's base runs are queued if its PR-build run failed; otherwise,
 * once every entry settled, the check ends with its conclusion (once: the
 * lock and a conditional update decide, not the concurrency key, which
 * limits executing steps, not runs). Then each failed entry is commented
 * on its line, and the check run and the summary comment complete. Each
 * write is its own step and first checks the check still ends with its own
 * conclusion, so a close or a newer Re-run between steps is never
 * overwritten.
 */
export function createPrCheckReportFunction(
  inngest: Inngest,
  checks: PrCheckService,
) {
  return inngest.createFunction(
    {
      id: 'pr-check-report',
      retries: 4,
      concurrency: [
        { limit: 1, scope: 'env', key: '"pr-check:" + event.data.prKey' },
      ],
      triggers: [{ event: PR_CHECK_REPORT }],
      onFailure: async ({ event, step }) => {
        const original = event.data.event as { data: unknown };
        const parsed = prCheckReportEventSchema.safeParse(original.data);
        if (!parsed.success) return { kind: 'no_check' };
        const { orgId, workspaceId, checkId } = parsed.data;
        const target = await step.run('target', () =>
          stepWork(() => checks.target({ orgId, workspaceId }, checkId)),
        );
        if (target === null) return { kind: 'no_installation' };
        // Concluded before a later write failed: the check run is completed
        // from the stored conclusion.
        const completed = await step.run('complete-concluded', () =>
          stepWork(() => checks.completeConcluded(target)),
        );
        if (completed) return { kind: 'completed' };
        const ended = await step.run('end-unfinished', () =>
          stepWork(() => checks.endUnfinished(target)),
        );
        if (!ended) return { kind: 'already_ended' };
        // Could not finish: every test of the check has
        // its queued runs cancelled before the GitHub write, so a GitHub
        // failure never leaves them to start; running runs finish.
        const scope = { orgId, workspaceId };
        const cancelled = await step.run('cancel-tests', () =>
          stepWork(() => checks.cancel(scope, checkId)),
        );
        if (cancelled.length > 0)
          await step.sendEvent(
            'send-settled',
            cancelled.map((one) => ({
              name: SIMULATION_TEST_RUN_SETTLED,
              data: {
                schemaVersion: 1 as const,
                ...scope,
                runId: one.firstRunId,
                testId: one.testId,
              },
            })),
          );
        await step.run('report-unfinished', () =>
          stepWork(() => checks.reportEarly(target, null)),
        );
        return { kind: 'ended' };
      },
    },
    async ({ event, step }) => {
      const parsed = prCheckReportEventSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('PR check report contract failed', {
          cause: parsed.error,
        });
      const { orgId, workspaceId, checkId, testId } = parsed.data;
      const target = await step.run('target', () =>
        stepWork(() => checks.target({ orgId, workspaceId }, checkId)),
      );
      if (target === null) return { kind: 'no_installation' };
      const concluded = await step.run('settle', () =>
        stepWork(() => checks.settle(target, testId)),
      );
      if (concluded.kind !== 'concluded') return { kind: concluded.kind };
      const placed = await step.run('write-diff-comments', () =>
        stepWork(() => checks.writeDiffComments(target)),
      );
      await step.run('write-check-run', () =>
        stepWork(() => checks.writeTestedCheckRun(target, placed)),
      );
      await step.run('write-summary', () =>
        stepWork(() => checks.writeTestedComment(target, placed)),
      );
      return { kind: 'reported', conclusion: concluded.conclusion };
    },
  );
}
