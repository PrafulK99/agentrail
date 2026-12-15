import type { WakeRunner } from '../../../modules/simulations/work-events.js';
import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { SimulationPreparationService } from '../../../modules/simulations/preparation-service.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/**
 * Mondays and Thursdays, 07:00 UTC: an hour after Monday's base image refresh.
 * Its Sentry monitor shares the clock.
 */
export const REPOSITORY_CHECK: ScheduledJob = {
  monitor: 'simulation-repository-check',
  crontab: '0 7 * * 1,4',
};

/**
 * Twice a week, every repository is checked for a new commit on its ref.
 *
 * Nothing tells us a public repository moved -- there is no webhook without a
 * GitHub connection -- so each idle repository is queued, and the runner that
 * takes it resolves the ref and builds only when the commit changed. A
 * repository already queued or building is left alone.
 */
export function createSimulationRepositoryCheckFunction(
  inngest: Inngest,
  service: Pick<SimulationPreparationService, 'checkEveryRepository'>,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  wakeRunner?: WakeRunner,
) {
  return inngest.createFunction(
    {
      id: 'simulation-repository-check',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: REPOSITORY_CHECK.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(REPOSITORY_CHECK),
      );
      return step.run('queue-repository-checks', async () => {
        await withDatabaseErrorTranslation(() =>
          service.checkEveryRepository(),
        );
        await wakeRunner?.();
        telemetry.checkIn(REPOSITORY_CHECK, checkInId);
      });
    },
  );
}
