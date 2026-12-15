import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  RAW_RETENTION_WORKSPACE_REQUESTED,
  type RawRetentionService,
  type RawRetentionWorkspaceRequested,
} from '../../../modules/raw-retention/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The job's clock, which its Sentry monitor shares. */
export const RAW_RETENTION_SWEEP: ScheduledJob = {
  monitor: 'raw-retention-sweep',
  crontab: '0 3 * * *',
};

/** Workspaces read and sent per step, so no step's saved result grows. */
const WORKSPACES_PER_PAGE = 500;

/**
 * Daily: asks for the retention pass of every live workspace. The only
 * retention read across workspaces; it reads scopes alone and hands each to
 * the workspace-scoped job.
 */
export function createRawRetentionSweepFunction(
  inngest: Inngest,
  retention: RawRetentionService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  pageSize = WORKSPACES_PER_PAGE,
) {
  return inngest.createFunction(
    {
      id: 'raw-retention-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: RAW_RETENTION_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(RAW_RETENTION_SWEEP),
      );
      let after: string | null = null;
      let workspaces = 0;
      for (let index = 0; ; index += 1) {
        const page: { after: string | null; limit: number } = {
          after,
          limit: pageSize,
        };
        // Sequential: each page starts after the last workspace of the one before.
        // eslint-disable-next-line no-await-in-loop
        const scopes = await step.run(`find-workspaces-${String(index)}`, () =>
          withDatabaseErrorTranslation(() => retention.liveWorkspaces(page)),
        );
        if (scopes.length > 0)
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `ask-for-retention-${String(index)}`,
            scopes.map((scope) => {
              const data: RawRetentionWorkspaceRequested = {
                schemaVersion: 1,
                ...scope,
              };
              return { name: RAW_RETENTION_WORKSPACE_REQUESTED, data };
            }),
          );
        workspaces += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < pageSize || last === undefined) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(RAW_RETENTION_SWEEP, checkInId);
      });
      return { workspaces };
    },
  );
}
