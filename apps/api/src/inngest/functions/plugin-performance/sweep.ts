import type { Inngest } from 'inngest';
import {
  PERFORMANCE_EVIDENCE_ARRIVED,
  type PerformanceProjectionService,
} from '../../../modules/plugin-performance/index.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';
export const PERFORMANCE_SWEEP: ScheduledJob = {
  monitor: 'plugin-performance-sweep',
  crontab: '*/5 * * * *',
};
export const PERFORMANCE_LAG: ScheduledJob = {
  monitor: 'plugin-performance-lag',
  crontab: '*/5 * * * *',
};
class PerformanceProjectionLagError extends Error {
  constructor(seconds: number) {
    super(
      `Plugin performance has outstanding work older than ${String(Math.floor(seconds))} seconds.`,
    );
    this.name = 'PerformanceProjectionLagError';
  }
}
export function createPerformanceSweepFunction(
  inngest: Inngest,
  performance: PerformanceProjectionService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'plugin-performance-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: PERFORMANCE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(PERFORMANCE_SWEEP),
      );
      let after: string | null = null;
      let count = 0;
      for (let index = 0; ; index += 1) {
        const page: { after: string | null; limit: number } = {
          after,
          limit: 500,
        };
        // eslint-disable-next-line no-await-in-loop -- keyset pages advance in order
        const scopes = await step.run(`pending-${String(index)}`, () =>
          withDatabaseErrorTranslation(() =>
            performance.pendingWorkspaces(page),
          ),
        );
        if (scopes.length > 0) {
          // eslint-disable-next-line no-await-in-loop -- persist each bounded page's handoff before advancing
          await step.sendEvent(
            `wake-${String(index)}`,
            scopes.map((scope) => ({
              name: PERFORMANCE_EVIDENCE_ARRIVED,
              data: { schemaVersion: 1, ...scope },
            })),
          );
        }
        count += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < 500 || !last) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () =>
        telemetry.checkIn(PERFORMANCE_SWEEP, checkInId),
      );
      return { workspaces: count };
    },
  );
}
/** Runs independently of both projector and sweep; Sentry alerts if this stops too. */
export function createPerformanceLagFunction(
  inngest: Inngest,
  performance: PerformanceProjectionService,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'plugin-performance-lag',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: PERFORMANCE_LAG.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(PERFORMANCE_LAG),
      );
      const lag = await step.run('observe-lag', () =>
        withDatabaseErrorTranslation(() => performance.lag()),
      );
      await step.run('report', () => {
        if (lag.seconds > 900) {
          const err = new PerformanceProjectionLagError(lag.seconds);
          inngest.logger.error(
            { err },
            'Plugin performance processing is overdue',
          );
          reportException(telemetry, err);
        }
        telemetry.checkIn(PERFORMANCE_LAG, checkInId);
      });
      return lag;
    },
  );
}
