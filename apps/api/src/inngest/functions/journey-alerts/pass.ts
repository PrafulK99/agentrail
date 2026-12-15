import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  duePassEventOf,
  JOURNEY_ALERTS_PASS_DUE,
  JOURNEY_ALERTS_PASS_REQUESTED,
  JOURNEY_ALERTS_STOPS_ALREADY_SEEN,
  JOURNEY_ALERTS_STOPS_FIRST_SEEN,
  journeyAlertsPassDueSchema,
  journeyAlertsPassRequestedSchema,
  type JourneyAlertsPassRequested,
  type JourneyAlertsPassService,
  type JourneyAlertsStopsAlreadySeen,
  type JourneyAlertsStopsFirstSeen,
  type JourneyCursor,
  type PassPage,
  type WorkspaceScope,
} from '../../../modules/journey-alerts/index.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';
import { EventContractError } from '../../event-contract-error.js';

/**
 * The alerts pass's clock: every 15 minutes, 5 minutes after each linking
 * pass.
 */
export const JOURNEY_ALERTS_PASS: ScheduledJob = {
  monitor: 'journey-alerts-pass',
  crontab: '5,20,35,50 * * * *',
};

/** Workspaces read and sent per step, so no step's saved result grows with them. */
const WORKSPACES_PER_PAGE = 500;
/** Journeys matched and written per transaction, so each stays short. */
const JOURNEYS_PER_PAGE = 200;

/**
 * Every 15 minutes: asks for a pass of each workspace holding an agent
 * journey that is over and not yet evaluated. The one read across
 * workspaces; it reads scopes only and hands each to the workspace's pass.
 */
export function createJourneyAlertsPassSweepFunction(
  inngest: Inngest,
  pass: JourneyAlertsPassService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-pass-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: JOURNEY_ALERTS_PASS.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(JOURNEY_ALERTS_PASS),
      );
      let after: string | null = null;
      let workspaces = 0;
      for (let index = 0; ; index += 1) {
        const page = { after, limit: WORKSPACES_PER_PAGE };
        // Sequential: each page starts after the last workspace of the one before.
        // eslint-disable-next-line no-await-in-loop
        const scopes: WorkspaceScope[] = await step.run(
          `find-workspaces-${String(index)}`,
          () =>
            withDatabaseErrorTranslation(() => pass.workspacesToEvaluate(page)),
        );
        if (scopes.length > 0)
          // eslint-disable-next-line no-await-in-loop
          await step.sendEvent(
            `ask-for-passes-${String(index)}`,
            scopes.map((scope) => {
              const data: JourneyAlertsPassRequested = {
                schemaVersion: 1,
                ...scope,
              };
              return { name: JOURNEY_ALERTS_PASS_REQUESTED, data };
            }),
          );
        workspaces += scopes.length;
        const last = scopes.at(-1);
        if (scopes.length < WORKSPACES_PER_PAGE || last === undefined) break;
        after = last.workspaceId;
      }
      await step.run('check-in', () => {
        telemetry.checkIn(JOURNEY_ALERTS_PASS, checkInId);
      });
      return { workspaces };
    },
  );
}

// Inngest reserves singleton keys at enqueue, even for future timestamps.
export function createJourneyAlertsDueDispatcherFunction(inngest: Inngest) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-pass-due',
      retries: 4,
      triggers: [{ event: JOURNEY_ALERTS_PASS_DUE }],
    },
    async ({ event, step, runId }) => {
      const parsed = journeyAlertsPassDueSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A journey alerts timer names no workspace',
          { cause: parsed.error },
        );
      await step.sendEvent('request-alerts-pass', {
        id: `journey-alerts-request-${runId}`,
        name: JOURNEY_ALERTS_PASS_REQUESTED,
        data: parsed.data,
      });
    },
  );
}

/**
 * One workspace's pass, in three steps:
 *
 * 1. `start` saves the database's time and whether this is the workspace's
 *    first pass (no journey evaluated yet).
 * 2. `evaluate` reads every page of settled journeys, each page's outcomes
 *    and stops written in a short transaction of its own. A step cut short
 *    and retried goes on from the journeys still unevaluated.
 * 3. `alert` reads the stops stored since the start, never what step 2
 *    returned, so a retried step 2 that finds its journeys done still
 *    alerts every stop it stored; it asks for one first alert listing them
 *    (decision 7), or on a first pass one message listing them as already
 *    there. A job's sign-in stops never alert (decision 3).
 *
 * Singleton per workspace, mode `skip`: one run at a time, so "stored since
 * the start" is this run's stops; a pass asked for while one runs is
 * skipped, and its journeys are read by the next.
 */
export function createJourneyAlertsPassFunction(
  inngest: Inngest,
  pass: JourneyAlertsPassService,
  pageSize = JOURNEYS_PER_PAGE,
) {
  return inngest.createFunction(
    {
      id: 'journey-alerts-pass',
      retries: 4,
      singleton: { key: 'event.data.workspaceId', mode: 'skip' },
      triggers: [{ event: JOURNEY_ALERTS_PASS_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = journeyAlertsPassRequestedSchema.safeParse(event.data);
      if (!parsed.success)
        throw new EventContractError(
          'A journey alerts pass was asked for with an event that names no workspace',
          { cause: parsed.error },
        );
      const scope = {
        orgId: parsed.data.orgId,
        workspaceId: parsed.data.workspaceId,
      };
      const started = await step.run('start', () =>
        withDatabaseErrorTranslation(() => pass.start(scope)),
      );
      // A step's saved result comes back as JSON: the date as text.
      const startedAt = new Date(started.startedAt);
      const result = await step.run(
        'evaluate',
        async (): Promise<number | { total: number; deferred: number }> => {
          let after: JourneyCursor | null = null;
          let total = 0;
          let deferred = 0;
          for (;;) {
            const cursor: JourneyCursor | null = after;
            // Sequential: each page starts after the last journey of the one before.
            // eslint-disable-next-line no-await-in-loop
            const page: PassPage = await withDatabaseErrorTranslation(() =>
              pass.evaluate(scope, { after: cursor, limit: pageSize }),
            );
            total += page.evaluated;
            deferred += page.later;
            if (page.after === null) return { total, deferred };
            after = page.after;
          }
        },
      );
      const stopIds = await step.run('alert', () =>
        withDatabaseErrorTranslation(() => pass.stopsToAlert(scope, startedAt)),
      );
      if (stopIds.length > 0 && started.firstPass) {
        const data: JourneyAlertsStopsAlreadySeen = {
          schemaVersion: 1,
          ...scope,
          stopIds,
        };
        await step.sendEvent('tell-stops-already-seen', {
          id: `journey-alerts-already-seen-${scope.workspaceId}`,
          name: JOURNEY_ALERTS_STOPS_ALREADY_SEEN,
          data,
        });
      } else if (stopIds.length > 0) {
        const data: JourneyAlertsStopsFirstSeen = {
          schemaVersion: 1,
          ...scope,
          stopIds,
        };
        await step.sendEvent('ask-for-first-alert', {
          id: `journey-alerts-first-seen-${scope.workspaceId}-${String(startedAt.getTime())}`,
          name: JOURNEY_ALERTS_STOPS_FIRST_SEEN,
          data,
        });
      }
      // Schedule the earliest remaining future deadline (whether from staggered
      // unsettled journeys or deferred attempts), excluding overdue candidates
      // at or before `startedAt` so stalled projections stay on the sweep.
      const dueAt = await step.run('next-alerts-due', async () => {
        const deadline = await withDatabaseErrorTranslation(() =>
          pass.nextDueAt(scope, { after: startedAt }),
        );
        return deadline !== null && deadline.getTime() > startedAt.getTime()
          ? deadline
          : null;
      });
      if (dueAt !== null)
        await step.sendEvent(
          'schedule-deferred-alerts-pass',
          duePassEventOf(scope, new Date(dueAt)),
        );
      return {
        evaluated: typeof result === 'number' ? result : result.total,
        newStops: stopIds.length,
        firstPass: started.firstPass,
      };
    },
  );
}
