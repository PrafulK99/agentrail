import type { Inngest } from 'inngest';

import {
  PR_BUILD_SIGNAL,
  PR_CHECK_LOOK,
  prBuildSignalDataSchema,
  prCheckEventSchema,
  prKeyOf,
  type PrCheckService,
  type PrCheckTarget,
} from '../../../modules/pr-checks/index.js';
import { SIMULATION_TEST_RUN_SETTLED } from '../../../modules/simulation-tests/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { stepWork } from './step-work.js';

/**
 * `pr-check-look`: one short look at a check, triggered by the open step's
 * `pr-check/look` or, through a fan-out here, by a GitHub build signal for
 * the check's head or base commit. A build still being made ends this run;
 * the next build signal starts the next look (no wait, no timer: a long wait
 * would pass Inngest's 1,000 steps per function). Otherwise the builds are
 * compared and what changed shown at once. A push check ends there, skipped; a check that tests starts every entry's runs on the PR build
 * and creates the summary comment. A check that ends early is reported here.
 */
export function createPrCheckLookFunction(
  inngest: Inngest,
  checks: PrCheckService,
) {
  return inngest.createFunction(
    {
      id: 'pr-check-look',
      retries: 4,
      // One PR's events run one at a time across every PR checks function: Inngest scopes a limit to its function unless
      // told otherwise.
      concurrency: [
        { limit: 1, scope: 'env', key: '"pr-check:" + event.data.prKey' },
      ],
      triggers: [{ event: PR_CHECK_LOOK }, { event: PR_BUILD_SIGNAL }],
      onFailure: async ({ event, step }) => {
        const original = event.data.event as { data: unknown };
        const parsed = prCheckEventSchema.safeParse(original.data);
        // A build signal's fan-out failed: no check was being looked at.
        if (!parsed.success) return { kind: 'no_check' };
        const { checkId, ...rest } = parsed.data;
        const scope = { orgId: rest.orgId, workspaceId: rest.workspaceId };
        const target = await step.run('target', () =>
          stepWork(() => checks.target(scope, checkId)),
        );
        if (target === null) return { kind: 'no_installation' };
        const ended = await step.run('end-unfinished', () =>
          stepWork(() => checks.endUnfinished(target)),
        );
        if (!ended) return { kind: 'already_ended' };
        // Decided 2026-11-16: "cancel it". Tests this look started
        // have their queued runs cancelled; running runs finish.
        // Before the GitHub write, so a GitHub failure never leaves them.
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
      if (event.name === PR_BUILD_SIGNAL) {
        const signal = prBuildSignalDataSchema.safeParse(event.data);
        if (!signal.success)
          throw new EventContractError('PR build signal contract failed', {
            cause: signal.error,
          });
        const data = signal.data;
        const waiting = await step.run('checks-awaiting-build', () =>
          stepWork(() => checks.checksAwaitingBuild(data)),
        );
        if (waiting.length > 0)
          await step.sendEvent(
            'send-looks',
            waiting.map((check) => ({
              name: PR_CHECK_LOOK,
              data: {
                schemaVersion: 1 as const,
                orgId: data.orgId,
                workspaceId: data.workspaceId,
                prKey: prKeyOf(
                  data.installationId,
                  Number(check.repository_id),
                  check.pr_number,
                ),
                checkId: check.id,
              },
            })),
          );
        return { kind: 'fanned_out', checks: waiting.length };
      }

      const parsed = prCheckEventSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError('PR check look contract failed', {
          cause: parsed.error,
        });
      const scope = {
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
      };
      const checkId = parsed.data.checkId;
      const target = await step.run('target', () =>
        stepWork(() => checks.target(scope, checkId)),
      );
      if (target === null) return { kind: 'no_installation' };
      const reportEarly = async (at: PrCheckTarget) => {
        await step.run('report-early', () =>
          stepWork(() => checks.reportEarly(at, null)),
        );
        return { kind: 'ended_early' } as const;
      };

      const matched = await step.run('match', () =>
        stepWork(() => checks.match(target)),
      );
      if (matched.kind === 'ended') return reportEarly(target);
      const surfaces = matched.surfaces;
      const found = await step.run('find-builds', () =>
        stepWork(() => checks.findBuilds(target, surfaces)),
      );
      if (found.kind === 'waiting') return { kind: 'waiting' };
      if (found.kind === 'ended') return reportEarly(target);
      const builds = found.builds;
      const compared = await step.run('what-changed', () =>
        stepWork(() => checks.compare(target, surfaces, builds)),
      );
      if (compared.kind === 'ended') return reportEarly(target);
      const changed = compared.changed;
      await step.run('write-changed', () =>
        stepWork(() => checks.writeChanged(target)),
      );
      // A push check stops here: what changed, then skipped.
      const push = await step.run('is-push-check', () =>
        stepWork(() => checks.isPushCheck(target)),
      );
      if (push) {
        await step.run('end-push-check', () =>
          stepWork(() => checks.endPushCheck(target)),
        );
        return reportEarly(target);
      }
      const started = await step.run('start-tests', () =>
        stepWork(() => checks.start(target, { surfaces, builds, changed })),
      );
      if (started.kind === 'nothing_to_run') return reportEarly(target);
      if (started.kind === 'ended') return { kind: 'ended' };
      if (started.kind === 'workspace_gone') return { kind: 'workspace_gone' };
      await step.run('write-testing', () =>
        stepWork(() => checks.writeTesting(target)),
      );
      return { kind: 'testing', testIds: started.testIds };
    },
  );
}
