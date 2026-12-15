import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  JOURNEY_EVENTS_ARRIVED,
  JOURNEY_LINKING_CONTINUATION,
  type JourneyEventsArrived,
  type JourneyLinkingService,
  type WorkspacePage,
} from '../../../modules/journey-linking/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** The sweep's clock, which its Sentry monitor shares. */
export const JOURNEY_LINKING_SWEEP: ScheduledJob = {
  monitor: 'journey-linking-sweep',
  crontab: '*/15 * * * *',
};

/** Workspaces read and sent per step, so no step's saved result grows with them. */
const WORKSPACES_PER_PAGE = 500;

/**
 * How long work may wait in a workspace that stores no run before the sweep
 * restarts its linking. Longer than the slowest stretch a healthy chain
 * stores nothing in: a window the worker refuses at its five minutes
 * is halved, a run at a time, down to one call, then tried by proofs alone
 * and skipped, some 17 attempts and under 90 minutes from 10,000 calls.
 */
const JOURNEY_LINKING_STALL_MS = 2 * 60 * 60_000;

/**
 * Every 15 minutes: asks again for every workspace that has a call no run
 * has linked. That catches what a lost request leaves undone: a send that
 * failed after its call committed, a process that died between the two, or
 * a run that failed for good. The arrived function coalesces these signals
 * with ingest arrivals. Saved continuations remain separate.
 *
 * A workspace whose work has waited `JOURNEY_LINKING_STALL_MS`, with no run
 * stored in that time, is restarted as well, with a continuation from the
 * normal size. A fresh call in a quiet workspace gets the ordinary arrival
 * wake. A restart bypasses arrival admission and shares the workspace
 * concurrency limit. Its event id names the workspace and stall window,
 * so repeated sweeps and retries enqueue at most one restart per window.
 *
 * The one linking read across workspaces; it reads scopes only and hands
 * each to the workspace-scoped job.
 */
export function createJourneyLinkingSweepFunction(
  inngest: Inngest,
  linking: JourneyLinkingService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  pageSize = WORKSPACES_PER_PAGE,
) {
  return inngest.createFunction(
    {
      id: 'journey-linking-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: JOURNEY_LINKING_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(JOURNEY_LINKING_SWEEP),
      );
      // Workspaces in pages, each read and sent in its own steps.
      let after: string | null = null;
      let workspaces = 0;
      let stalledWorkspaces = 0;
      for (let index = 0; ; index += 1) {
        const page: WorkspacePage = { after, limit: pageSize };
        // Sequential: each page starts after the last workspace of the one before.
        // eslint-disable-next-line no-await-in-loop
        const scopes = await step.run(
          `find-pending-workspaces-${String(index)}`,
          () =>
            withDatabaseErrorTranslation(() => linking.pendingWorkspaces(page)),
        );
        if (scopes.length > 0) {
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `ask-for-links-${String(index)}`,
            scopes.map((scope) => {
              const data: JourneyEventsArrived = { schemaVersion: 1, ...scope };
              return { name: JOURNEY_EVENTS_ARRIVED, data };
            }),
          );
          // Its own clock, read once and replayed with the step: the cutoff
          // and the window the restarts' ids name.
          // eslint-disable-next-line no-await-in-loop
          const stalled = await step.run(
            `find-stalled-workspaces-${String(index)}`,
            async () => {
              const checkedAt = Date.now();
              const found = await withDatabaseErrorTranslation(() =>
                linking.workspacesStalledSince(
                  scopes,
                  new Date(checkedAt - JOURNEY_LINKING_STALL_MS),
                ),
              );
              if (found.length > 0)
                inngest.logger.warn(
                  {
                    stalledWorkspaces: found.length,
                    workspaceIds: found.map((scope) => scope.workspaceId),
                  },
                  'journey linking restarting stalled workspaces',
                );
              return {
                window: Math.floor(checkedAt / JOURNEY_LINKING_STALL_MS),
                scopes: found,
              };
            },
          );
          if (stalled.scopes.length > 0)
            // eslint-disable-next-line no-await-in-loop
            await step.sendEvent(
              `restart-stalled-${String(index)}`,
              stalled.scopes.map((scope) => ({
                id: `journey-linking-stalled-${scope.workspaceId}-${String(stalled.window)}`,
                name: JOURNEY_LINKING_CONTINUATION,
                data: {
                  schemaVersion: 1,
                  orgId: scope.orgId,
                  workspaceId: scope.workspaceId,
                  attempt: null,
                },
              })),
            );
          stalledWorkspaces += stalled.scopes.length;
        }
        workspaces += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < pageSize || last === undefined) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(JOURNEY_LINKING_SWEEP, checkInId);
      });
      return { workspaces, stalledWorkspaces };
    },
  );
}
