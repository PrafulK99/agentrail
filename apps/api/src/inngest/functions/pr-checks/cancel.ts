import type { Inngest } from 'inngest';

import {
  PR_CHANGED,
  PR_CHECK_SUPERSEDED,
  prChangedDataSchema,
  prCheckEventSchema,
  type PrCheckService,
} from '../../../modules/pr-checks/index.js';
import { SIMULATION_TEST_RUN_SETTLED } from '../../../modules/simulation-tests/index.js';
import { EventContractError } from '../../event-contract-error.js';
import { stepWork } from './step-work.js';

/**
 * `pr-check-cancel`: a superseded check, or every open check of a PR that was
 * closed or merged (ended `pr_closed`, its check run completed), has the
 * runs of its tests that have not started cancelled; runs already running
 * finish. Per test, one cancelled run is sent as settled, so the engine
 * works the result out on what finished; the PR shows nothing more.
 */
export function createPrCheckCancelFunction(
  inngest: Inngest,
  checks: PrCheckService,
) {
  return inngest.createFunction(
    {
      id: 'pr-check-cancel',
      retries: 4,
      concurrency: [
        { limit: 1, scope: 'env', key: '"pr-check:" + event.data.prKey' },
      ],
      triggers: [
        { event: PR_CHECK_SUPERSEDED },
        { event: PR_CHANGED, if: "event.data.trigger == 'closed'" },
      ],
    },
    async ({ event, step }) => {
      let scope: { orgId: string; workspaceId: string };
      let checkIds: string[];
      if (event.name === PR_CHANGED) {
        const parsed = prChangedDataSchema.safeParse(event.data);
        if (!parsed.success || parsed.data.trigger !== 'closed')
          throw new EventContractError('PR closed event contract failed', {
            cause: parsed.error,
          });
        const data = parsed.data;
        scope = { orgId: data.orgId, workspaceId: data.workspaceId };
        const closed = await step.run('close', () =>
          stepWork(() => checks.close(data)),
        );
        if (closed.checkIds.length === 0) return { kind: 'no_open_check' };
        checkIds = closed.checkIds;
      } else {
        const parsed = prCheckEventSchema.safeParse(event.data);
        if (!parsed.success)
          throw new EventContractError('PR check superseded contract failed', {
            cause: parsed.error,
          });
        scope = {
          orgId: parsed.data.orgId,
          workspaceId: parsed.data.workspaceId,
        };
        checkIds = [parsed.data.checkId];
      }
      const at = scope;
      let cancelledRuns = 0;
      for (const checkId of checkIds) {
        // eslint-disable-next-line no-await-in-loop -- one step per check
        const cancelled = await step.run(`cancel-tests-${checkId}`, () =>
          stepWork(() => checks.cancel(at, checkId)),
        );
        cancelledRuns += cancelled.length;
        if (cancelled.length > 0)
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `send-settled-${checkId}`,
            cancelled.map((one) => ({
              name: SIMULATION_TEST_RUN_SETTLED,
              data: {
                schemaVersion: 1 as const,
                ...at,
                runId: one.firstRunId,
                testId: one.testId,
              },
            })),
          );
        // A closed PR's check runs are completed only after their runs are
        // cancelled: a GitHub failure never leaves them to start.
        if (event.name === PR_CHANGED) {
          // eslint-disable-next-line no-await-in-loop
          const target = await step.run(`target-${checkId}`, () =>
            stepWork(() => checks.target(at, checkId)),
          );
          if (target !== null)
            // eslint-disable-next-line no-await-in-loop
            await step.run(`write-closed-check-run-${checkId}`, () =>
              stepWork(() => checks.writeClosedCheckRun(target)),
            );
        }
      }
      return { kind: 'cancelled', tests: cancelledRuns };
    },
  );
}
