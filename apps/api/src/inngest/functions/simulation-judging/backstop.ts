import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { JudgingHistoryService } from '../../../modules/simulation-judging/history-service.js';
import {
  RUN_JUDGING_REQUESTED,
  type RunJudgingRequested,
} from '../../../modules/simulation-judging/judging-events.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The backstop's clock, which its Sentry monitor shares. */
export const JUDGING_BACKSTOP: ScheduledJob = {
  monitor: 'simulation-judging-backstop',
  crontab: '17 6 * * *',
};

/** Runs of each read one sweep sends; the next day's sends the rest. */
const RUNS_PER_SWEEP = 2_000;

/**
 * Daily, 06:17 UTC: catches what a lost event would leave undone, and what
 * failed on our side.
 *
 * Ended runs that are not baseline runs and that no judging pass has started
 * -- a process that died between the commit and the send, or a send that
 * failed -- are sent with the same id their first request had, so a run is
 * still judged once.
 *
 * Runs whose current answer failed on our side -- the provider refused our
 * account or kept failing, or a key was not set -- are judged again for
 * those kinds, as a backfill judges them: a provider that answers again
 * answers them, and one still refusing leaves them failed for the next day.
 * The id names the pass that failed, so a sweep that runs twice sends each
 * once, and the next day's sweep, finding a newer failed pass, sends again.
 *
 * Judging's two reads across workspaces; each reads ids only and hands each
 * run to a workspace-scoped job.
 */
export function createSimulationJudgingBackstopFunction(
  inngest: Inngest,
  history: JudgingHistoryService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  return inngest.createFunction(
    {
      id: 'simulation-judging-backstop',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: JUDGING_BACKSTOP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(JUDGING_BACKSTOP),
      );
      const runs = await step.run('find-unjudged-runs', () =>
        withDatabaseErrorTranslation(() =>
          history.unjudgedRuns(RUNS_PER_SWEEP),
        ),
      );
      if (runs.length > 0) {
        await step.sendEvent(
          'send-unjudged-runs',
          runs.map(({ executionId, ...run }) => {
            const data: RunJudgingRequested = {
              schemaVersion: 1,
              ...run,
              trigger: 'run_ended',
            };
            return {
              id: `judge-${run.runId}-${executionId}`,
              name: RUN_JUDGING_REQUESTED,
              data,
            };
          }),
        );
      }
      const failed = await step.run('find-runs-failed-on-our-side', () =>
        withDatabaseErrorTranslation(() =>
          history.failedOnOurSide(RUNS_PER_SWEEP),
        ),
      );
      if (failed.length > 0) {
        await step.sendEvent(
          'send-runs-failed-on-our-side',
          failed.map(({ passId, ...run }) => {
            const data: RunJudgingRequested = {
              schemaVersion: 1,
              ...run,
              trigger: 'judged_again',
            };
            return {
              id: `rejudge-${run.runId}-${passId}`,
              name: RUN_JUDGING_REQUESTED,
              data,
            };
          }),
        );
      }
      await step.run('check-in', () => {
        telemetry.checkIn(JUDGING_BACKSTOP, checkInId);
      });
      return { runs: runs.length, failedOnOurSide: failed.length };
    },
  );
}
