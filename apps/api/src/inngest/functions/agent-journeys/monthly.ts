import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { JourneyStartService } from '../../../modules/agent-journeys/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The job's clock, which its Sentry monitor shares so the two never drift. */
export const AGENT_JOURNEYS_MONTHLY: ScheduledJob = {
  monitor: 'agent-journeys-monthly',
  crontab: '0 6 1 * *',
};

/**
 * On the first of each month: the featured journey of every company the
 * leaderboard ranks in its top 100. Scans start no journey of
 * their own but a visitor's first one, so this is how the leaderboard's
 * best-known companies keep a recent journey.
 *
 * `concurrency: 1` because two copies would contend over the same rows. A
 * retry is safe without it: a company whose featured journey is already
 * waiting or running keeps that one, a start that could not be sent was
 * ended failed, so it is written again, and one an attempt wrote but never
 * sent (it stopped between its commit and its send) is still waiting, so it
 * is sent.
 *
 * Each run that succeeds checks in with Sentry, inside the step; a job that
 * stops running, or keeps failing, goes quiet and Sentry raises it.
 */
export function createAgentJourneysMonthlyFunction(
  inngest: Inngest,
  journeys: Pick<JourneyStartService, 'startMonthly'>,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'agent-journeys-monthly',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: AGENT_JOURNEYS_MONTHLY.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(AGENT_JOURNEYS_MONTHLY),
      );
      return step.run('start-top-companies', async () => {
        const started = await withDatabaseErrorTranslation(() =>
          journeys.startMonthly(),
        );
        telemetry.checkIn(AGENT_JOURNEYS_MONTHLY, checkInId);
        return { started };
      });
    },
  );
}
