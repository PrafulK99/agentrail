import type { DatabaseRuntime } from '@agentrail/db';
import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import { accessContextService } from '../../access/access-context-service.js';
import {
  rawStoreForWorkspace,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import { InvariantViolationError } from '../../errors/index.js';
import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import { attemptForAlerts, correctedOutcome } from './attempts.js';
import { queueSettledAt } from '../journey-linking/settlement.js';
import {
  alertJobsOf,
  matchJourney,
  stopKindOf,
  type JourneyOutcome,
} from './matcher.js';
import {
  findStopIds,
  hasOutcomes,
  insertNewStops,
  insertOutcomes,
  listJourneysToEvaluate,
  listProductionAttempts,
  listJobsInUse,
  listStopsStoredSince,
  listWorkspacesToEvaluate,
  hasQueueOnlyWorkspace,
  nextAlertDueAt,
  readDatabaseNow,
  shareStoredJourneys,
  type JourneyCursor,
  type OutcomeRow,
  type StopRow,
  type WorkspacePage,
  type WorkspaceScope,
} from './repository.js';
import { readAlertPausedJourneyWindows } from '../journey-linking/hidden-windows-repository.js';

/**
 * The alerts pass:
 * Matches newly settled journeys and corrects earlier job stops.
 * Writes outcomes and the stops they name in one transaction per page.
 * The stops stored since the pass started are new: their first alert is
 * the caller's to ask for, after the commits.
 */
/**
 * Journeys whose last step arrived in the last 30 days are evaluated; older
 * ones never are (database design, section 8).
 */
export const EVALUATED_WITHIN_MS = 30 * 24 * 3_600_000;

export interface PassPage {
  /** Where the next page starts; null when this page was the last. */
  readonly after: JourneyCursor | null;
  readonly evaluated: number;
  /** Journeys whose production attempt is pending: read on a later pass. */
  readonly later: number;
  /** Journeys the linker replaced while they were read: read on a later pass. */
  readonly replaced: number;
  readonly newStopIds: string[];
}

/** A pass's start, saved before it evaluates anything. */
export interface PassStart {
  /** The database's clock: stops whose `created_at` is at or after it are new. */
  readonly startedAt: Date;
  /**
   * No journey of the workspace evaluated yet: the stops this pass stores
   * were there before alerts watched.
   */
  readonly firstPass: boolean;
}

export interface JourneyAlertsPassService {
  /** The cross-tenant scan: workspaces holding a journey to evaluate. */
  workspacesToEvaluate(page: WorkspacePage): Promise<WorkspaceScope[]>;
  nextDueAt(
    scope: WorkspaceScope,
    options?: { readonly after?: Date },
  ): Promise<Date | null>;
  start(scope: WorkspaceScope): Promise<PassStart>;
  /**
   * The ids of the stops stored at or after `since` that raise an alert:
   * every one but a job's sign-in stop (decision 3).
   */
  stopsToAlert(scope: WorkspaceScope, since: Date): Promise<string[]>;
  /** One page of a workspace's journeys to evaluate, after `after`. */
  evaluate(
    scope: WorkspaceScope,
    page: { readonly after: JourneyCursor | null; readonly limit: number },
  ): Promise<PassPage>;
}

interface Evaluated {
  readonly journeyId: string;
  /** The run that stored the journey as it was read. */
  readonly runId: string;
  readonly lastReceivedAt: Date;
  readonly endedAt: Date;
  readonly outcomes: readonly JourneyOutcome[];
}

/** What the write stored; null when the workspace was gone by then. */
type Written = { readonly evaluated: number; readonly newStopIds: string[] };

/**
 * Which stop an outcome names: a job's step, or an outside group's host and
 * answer alone (decision 6). An outside group's surface is the surface of
 * the failed call that first made it, and never splits a group.
 */
const stopKeyOf = (stop: {
  readonly kind: 'job' | 'outside';
  readonly workflowId: string | null;
  readonly stopKey: string;
}) => JSON.stringify([stop.kind, stop.workflowId, stop.stopKey]);

/** The stop an outcome names, if any. */
function stopOf(
  outcome: JourneyOutcome,
): Omit<StopRow, 'firstJourneyId' | 'firstSeenAt'> | null {
  if (outcome.kind === 'outside')
    return {
      kind: 'outside',
      workflowId: null,
      entrySurface: outcome.surface,
      stopKey: outcome.stopKey,
    };
  if (outcome.kind === 'job' && outcome.result === 'stopped')
    return {
      kind: 'job',
      workflowId: outcome.workflowId,
      entrySurface: null,
      stopKey: outcome.stopKey,
    };
  return null;
}

export function createJourneyAlertsPassService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly rawReader?: RawStoreReader | undefined;
  /**
   * How far behind the raw-event queue is: a `clickhouse`-mode workspace's
   * journeys settle no later than its backlog allows (`queueSettledAt`).
   */
  readonly queue: QueueBacklogProbe;
  readonly now?: () => Date;
}): JourneyAlertsPassService {
  const { database: db, now = () => new Date() } = deps;

  /** The queue's settlement bound, read only where the workspace needs it. */
  async function queueBound(
    scope: WorkspaceScope,
    at: Date,
  ): Promise<Date | 'paused'> {
    return (await hasQueueOnlyWorkspace(db, scope))
      ? queueSettledAt(deps.queue, at)
      : at;
  }

  /** Corrections use the stored job and stop. Only new journeys need raw steps. */
  async function readMatches(scope: WorkspaceScope, journeyIds: string[]) {
    const steps = new Map<string, LinkageEvent[]>();
    if (journeyIds.length === 0) return { steps, attempts: [], jobs: [] };
    const raw = await rawStoreForWorkspace(db, scope, deps.rawReader);
    const [stepRows, jobRows] = await Promise.all([
      raw.journeyStepEvents(scope, journeyIds),
      listJobsInUse(db, scope),
    ]);

    for (const row of stepRows) {
      const list = steps.get(row.journey_id) ?? [];
      steps.set(row.journey_id, list);
      list.push(linkageEventSchema.parse(row.event));
    }
    const attempts = (
      await listProductionAttempts(db, {
        ...scope,
        eventIds: [...steps.values()].flat().map((event) => event.id),
      })
    ).map(attemptForAlerts);
    return { steps, attempts, jobs: alertJobsOf(jobRows) };
  }

  /**
   * The outcomes and the stops they name, in one transaction, for the
   * journeys still stored as they were read; the ids of the stops it
   * inserted.
   */
  function write(
    scope: WorkspaceScope,
    read: readonly Evaluated[],
  ): Promise<Written | null> {
    return db.transaction().execute(async (tx) => {
      // Shared, as the linker and the collector take it: a deletion or a
      // status change waits for the commit.
      if (!(await accessContextService.shareLiveWorkspace(tx, scope)))
        return null;
      // The linker replaces a journey by deleting its row and storing a new
      // one under the same id, from another run. Locked here, a journey
      // still stored by the run this pass read stays so until the commit;
      // one gone or stored again is left out, and its new row is read on a
      // later pass. Without this, the outcome of the journey as it was read
      // would attach to its replacement.
      const stored = new Map(
        (
          await shareStoredJourneys(tx, {
            ...scope,
            journeyIds: read.map((journey) => journey.journeyId),
          })
        ).map((row) => [row.id, row]),
      );
      const evaluated = read.filter((journey) => {
        const row = stored.get(journey.journeyId);
        return (
          row !== undefined &&
          row.run_id === journey.runId &&
          row.last_received_at.getTime() === journey.lastReceivedAt.getTime()
        );
      });
      // The first journey to stop at a place is the earliest to end there.
      const named = new Map<string, StopRow>();
      for (const journey of [...evaluated].sort(
        (a, b) => a.endedAt.getTime() - b.endedAt.getTime(),
      ))
        for (const outcome of journey.outcomes) {
          const stop = stopOf(outcome);
          if (stop === null) continue;
          const key = stopKeyOf(stop);
          if (!named.has(key))
            named.set(key, {
              ...stop,
              firstJourneyId: journey.journeyId,
              firstSeenAt: journey.endedAt,
            });
        }
      // An outside group already stored under another surface is the same
      // group, so only the stops not yet stored are inserted.
      const idsOf = async () => {
        const ids = new Map<string, string>();
        // Oldest first: the first stop stored for a key keeps it.
        for (const stop of await findStopIds(tx, scope, [...named.values()])) {
          const key = stopKeyOf({
            kind: stop.kind,
            workflowId: stop.workflow_id,
            stopKey: stop.stop_key,
          });
          if (!ids.has(key)) ids.set(key, stop.id);
        }
        return ids;
      };
      const known = await idsOf();
      const inserted = await insertNewStops(
        tx,
        scope,
        [...named.entries()]
          .filter(([key]) => !known.has(key))
          .map(([, stop]) => stop),
      );
      const stopIds = inserted.length === 0 ? known : await idsOf();
      const rows = evaluated.flatMap((journey) =>
        journey.outcomes.map((outcome): OutcomeRow => {
          const stop = stopOf(outcome);
          const stopId = stop === null ? null : stopIds.get(stopKeyOf(stop));
          // Inserted above, or stored before.
          if (stopId === undefined)
            throw new InvariantViolationError(
              'A journey alert stop was neither inserted nor already stored.',
            );
          const base = {
            journeyId: journey.journeyId,
            endedAt: journey.endedAt,
            stopId,
          };
          switch (outcome.kind) {
            case 'probe':
            case 'none':
              return {
                ...base,
                kind: outcome.kind,
                workflowId: null,
                workflowVersionId: null,
                result: null,
                answer: null,
              };
            case 'outside':
              return {
                ...base,
                kind: 'outside',
                workflowId: null,
                workflowVersionId: null,
                result: null,
                answer: outcome.answer,
              };
            case 'job':
              return {
                ...base,
                kind: 'job',
                workflowId: outcome.workflowId,
                workflowVersionId: outcome.workflowVersionId,
                result: outcome.result,
                answer: outcome.result === 'stopped' ? outcome.answer : null,
              };
          }
        }),
      );
      await insertOutcomes(tx, scope, rows);
      return {
        evaluated: evaluated.length,
        newStopIds: inserted.map((row) => row.id),
      };
    });
  }

  return {
    async workspacesToEvaluate(page) {
      const at = new Date(now().getTime());
      // The scan reads no probe: a queue-only workspace is listed by the
      // clock and its own pass holds what the queue has not settled
      // (`evaluate`), so a probe that fails costs only that workspace's
      // pass, never the alerts of every `postgres` one.
      return listWorkspacesToEvaluate(db, {
        ...page,
        now: at,
        since: new Date(at.getTime() - EVALUATED_WITHIN_MS),
        queueSettledAt: at,
      });
    },

    async nextDueAt(scope, options) {
      const at = now();
      return db
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (tx) =>
          nextAlertDueAt(tx, {
            ...scope,
            now: at,
            since: new Date(at.getTime() - EVALUATED_WITHIN_MS),
            ...(options?.after !== undefined ? { after: options.after } : {}),
            pausedWindows: await readAlertPausedJourneyWindows(tx, scope.orgId),
          }),
        );
    },

    async start(scope) {
      const [startedAt, evaluatedBefore] = await Promise.all([
        readDatabaseNow(db),
        hasOutcomes(db, scope),
      ]);
      return { startedAt, firstPass: !evaluatedBefore };
    },

    async stopsToAlert(scope, since) {
      const stops = await listStopsStoredSince(db, { ...scope, since });
      return stops
        .filter(
          (stop) =>
            stop.kind === 'outside' ||
            stopKindOf(stop.stop_key) !== 'waiting_on_sign_in',
        )
        .map((stop) => stop.id);
    },

    async evaluate(scope, page) {
      const at = now().getTime();
      const queueSettledAt = await queueBound(scope, new Date(at));
      const journeys = await db
        .transaction()
        .setIsolationLevel('repeatable read')
        .setAccessMode('read only')
        .execute(async (tx) =>
          listJourneysToEvaluate(tx, {
            ...scope,
            now: new Date(at),
            since: new Date(at - EVALUATED_WITHIN_MS),
            queueSettledAt,
            after: page.after,
            limit: page.limit,
            pausedWindows: await readAlertPausedJourneyWindows(tx, scope.orgId),
          }),
        );
      const last = journeys.at(-1);
      const after =
        journeys.length < page.limit || last === undefined
          ? null
          : { lastReceivedAt: last.last_received_at, id: last.id };
      if (journeys.length === 0)
        return { after, evaluated: 0, later: 0, replaced: 0, newStopIds: [] };

      const journeyIds = journeys
        .filter((journey) => journey.corrections.length === 0)
        .map((journey) => journey.id);
      const { steps, attempts, jobs } = await readMatches(scope, journeyIds);
      const evaluated: Evaluated[] = [];
      let later = 0;
      let replacedOnRead = 0;
      for (const journey of journeys) {
        const base = {
          journeyId: journey.id,
          runId: journey.run_id,
          lastReceivedAt: journey.last_received_at,
          endedAt: new Date(journey.end_ms),
        };
        if (journey.corrections.length > 0) {
          evaluated.push({
            ...base,
            outcomes: journey.corrections.map(correctedOutcome),
          });
          continue;
        }
        const journeySteps = steps.get(journey.id);
        // Every stored journey has members; none left means the linker
        // deleted it between the two reads. Its new row is read next pass.
        if (journeySteps === undefined) {
          replacedOnRead += 1;
          continue;
        }
        const match = matchJourney(
          { actorName: journey.actor_name, steps: journeySteps },
          jobs,
          attempts,
        );
        if (match.kind === 'evaluate_later') {
          later += 1;
          continue;
        }
        evaluated.push({ ...base, outcomes: match.outcomes });
      }

      const written = await write(scope, evaluated);
      // A workspace deleted, or whose organization stopped, since the scan
      // has nothing more to evaluate.
      if (written === null)
        return {
          after: null,
          evaluated: 0,
          later,
          replaced: replacedOnRead,
          newStopIds: [],
        };
      return {
        after,
        evaluated: written.evaluated,
        later,
        replaced: replacedOnRead + evaluated.length - written.evaluated,
        newStopIds: written.newStopIds,
      };
    },
  };
}
