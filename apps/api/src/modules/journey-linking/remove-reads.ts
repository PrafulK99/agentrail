import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import type { ClickHouseSettledJourneysMaintainer } from '../../adapters/raw-store/index.js';
import type { RawStoreMode } from '../../ports/raw-event-store.js';

import {
  deleteEvents,
  deleteJourneysOfRuns,
  findCallDaysOfEvents,
  findHeldJourneys,
  findJourneysHolding,
  findOtherSenders,
  findReadsPage,
  findReferencedEvents,
  lockEvents,
  lockJourneys,
  type HeldJourney,
  type ReadSelection,
} from './remove-reads-repository.js';
import {
  findLiveWorkspaceLinking,
  findOldestPendingReceivedAt,
  lockRunWrites,
} from './repository.js';
import { readAll, type WorkspaceScope } from './service.js';

/**
 * Removes API reads the recorder should never have kept: one user agent's
 * reads of one host's path prefix, made before a time, such as the reads
 * Agentrail's own website server made of the leaderboard before it proved
 * itself first-party. It deletes a stored journey, and its events,
 * only when every event it holds is such a read, when no run can reopen it,
 * and when nothing else names its events or it; everything else it keeps
 * and counts. Each page is deleted under the workspace's run lock with its
 * events locked, after reading again that its journeys are still the ones
 * the run that wrote them did and that nothing names them yet, so it can run
 * again, and a second run removes nothing. Where the raw archive is
 * configured it then writes again the archive's days the removal touched, so
 * a removed read is not left in an archived file.
 */

/* Sequential throughout: an operator's command, one page after another, so
   it never races its own writes. It holds every matched read's id, about
   250,000 for the reads it was written for. */
/* eslint-disable no-await-in-loop */

/** Events or journeys one read names. */
const PAGE = 2_000;
/** Journeys one transaction deletes. */
const JOURNEYS_PER_WRITE = 500;
const MINUTE_MS = 60_000;

export class JourneyRemoveReadsModeError extends Error {
  override readonly name = 'JourneyRemoveReadsModeError';
}

function requireReadRemovalMode(mode: RawStoreMode) {
  if (mode === 'dual' || mode === 'clickhouse_reads')
    throw new JourneyRemoveReadsModeError(
      `Journey read removal is unavailable in ${mode} mode because it would leave the ClickHouse copy intact.`,
    );
}

/**
 * The raw archive's way of writing days again
 * (`modules/raw-pipeline/archive-service.ts`), as removal needs it.
 */
export interface ArchiveRefresh {
  reexportDays(
    scope: WorkspaceScope,
    days: {
      readonly rawDays: readonly string[];
      readonly journeyDays: readonly string[];
    },
  ): Promise<void>;
}

export interface ReadRemoval {
  /** The selection's reads made before the time. */
  readonly matched: number;
  /** Kept: they name no address (`soleSender`). */
  readonly noAddress: number;
  /** Kept: their address sent the workspace something else (`soleSender`). */
  readonly otherSender: number;
  /** Kept: another record names them. */
  readonly referenced: number;
  /** Kept: no journey holds them yet. */
  readonly unlinked: number;
  /** Kept: their journey holds a step that is no such read. */
  readonly sharedJourney: number;
  /** Kept: a run may still reopen their journey. */
  readonly open: number;
  /** Kept: an alert names their journey. */
  readonly alerted: number;
  /** Journeys deleted, or that would be on a dry run. */
  readonly journeys: number;
  /** Events deleted with them, or that would be. */
  readonly events: number;
  /**
   * Journeys left alone because, by the time their page was locked, a run had
   * relinked them, or a record or an alert had come to name them.
   */
  readonly changed: number;
  /** Archive days written again after the deletes; 0 with no archive. */
  readonly archiveDays: number;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size)
    out.push(items.slice(at, at + size));
  return out;
}

/**
 * The reads to remove, and those kept where `soleSender` asks: one that
 * names no address, or whose address sent anything else. An address our
 * servers read from sends nothing else, and a person's or an agent's does.
 */
async function readsOf(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  selection: ReadSelection & { readonly beforeMs: number },
  soleSender: boolean,
) {
  const reads = await readAll(
    (after) =>
      findReadsPage(db, { ...scope, ...selection, after, limit: PAGE }),
    (read) => read.eventId,
    PAGE,
  );
  if (!soleSender)
    return {
      matched: reads.length,
      chosen: reads.map((read) => read.eventId),
      noAddress: 0,
      otherSender: 0,
    };
  const egresses = [
    ...new Set(
      reads.flatMap((read) => (read.egress === null ? [] : [read.egress])),
    ),
  ];
  const others = new Set<string>();
  for (const page of chunks(egresses, PAGE))
    for (const egress of await findOtherSenders(db, {
      ...scope,
      ...selection,
      egresses: page,
    }))
      others.add(egress);
  const noAddress = reads.filter((read) => read.egress === null).length;
  const chosen = reads.flatMap((read) =>
    read.egress === null || others.has(read.egress) ? [] : [read.eventId],
  );
  return {
    matched: reads.length,
    chosen,
    noAddress,
    otherSender: reads.length - noAddress - chosen.length,
  };
}

/** Of these events, the ones another record names. */
async function referencedOf(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  eventIds: readonly string[],
): Promise<Set<string>> {
  const named = new Set<string>();
  for (const page of chunks(eventIds, PAGE))
    for (const id of await findReferencedEvents(executor, {
      ...scope,
      eventIds: page,
    }))
      named.add(id);
  return named;
}

/**
 * Deletes these journeys and their events, under the workspace's run lock and
 * with their events and them locked, each only if it is still as it was read:
 * written by the same run, holding the same events, named by no record or
 * alert. Each lock is its own statement, before the reads that follow it, so
 * those reads see what a writer that held a lock committed. Returns the counts
 * deleted along with the ids of deleted journeys (used by ClickHouse read
 * removal so only deleted journeys propagate to ClickHouse and archive
 * re-export).
 */
export async function deletePageReturningIds(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  going: readonly HeldJourney[],
): Promise<{
  readonly journeys: number;
  readonly events: number;
  readonly deletedIds: string[];
}> {
  return db.transaction().execute(async (tx) => {
    await lockRunWrites(tx, scope);
    const linking = await findLiveWorkspaceLinking(tx, scope, {
      lockWorkspace: true,
    });
    if (linking === null) return { journeys: 0, events: 0, deletedIds: [] };
    requireReadRemovalMode(linking.mode);
    await lockEvents(tx, {
      ...scope,
      eventIds: going.flatMap((journey) => journey.eventIds),
    });
    await lockJourneys(tx, {
      ...scope,
      journeyIds: going.map((journey) => journey.id),
    });
    const now = new Map(
      (
        await findHeldJourneys(tx, {
          ...scope,
          journeyIds: going.map((journey) => journey.id),
        })
      ).map((journey) => [journey.id, journey]),
    );
    const named = await referencedOf(
      tx,
      scope,
      going.flatMap((journey) => journey.eventIds),
    );
    const still = going.filter((journey) => {
      const current = now.get(journey.id);
      return (
        current !== undefined &&
        current.runId === journey.runId &&
        !current.alerted &&
        current.eventIds.length === journey.eventIds.length &&
        current.eventIds.every((id) => journey.eventIds.includes(id)) &&
        !current.eventIds.some((id) => named.has(id))
      );
    });
    const deletedIds = await deleteJourneysOfRuns(tx, scope, still);
    const deleted = new Set(deletedIds);
    const events = await deleteEvents(tx, {
      ...scope,
      eventIds: still.flatMap((journey) =>
        deleted.has(journey.id) ? journey.eventIds : [],
      ),
    });
    return { journeys: deleted.size, events, deletedIds };
  });
}

export async function deletePage(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  going: readonly HeldJourney[],
): Promise<{ readonly journeys: number; readonly events: number }> {
  const { journeys, events } = await deletePageReturningIds(db, scope, going);
  return { journeys, events };
}

/**
 * Adds the archive days these journeys' deletion touches: those of the calls
 * that carried their events, and of their last steps. Read before the events
 * go.
 */
async function noteArchiveDays(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  going: readonly HeldJourney[],
  days: { readonly rawDays: Set<string>; readonly journeyDays: Set<string> },
): Promise<void> {
  for (const day of await findCallDaysOfEvents(db, {
    ...scope,
    eventIds: going.flatMap((journey) => journey.eventIds),
  }))
    days.rawDays.add(day);
  for (const journey of going)
    days.journeyDays.add(journey.lastReceivedAt.toISOString().slice(0, 10));
}

/** One workspace's reads, removed unless asked only to say; null when the workspace is not live. */
export async function removeReads(
  db: DatabaseRuntime['db'],
  scope: WorkspaceScope,
  selection: ReadSelection & { readonly beforeMs: number },
  options: {
    readonly soleSender: boolean;
    readonly dryRun: boolean;
    readonly now: Date;
    /** Where the raw archive is configured: its touched days are written again. */
    readonly archive?: ArchiveRefresh;
    /** Required when `journeyStorageMode !== 'postgres'` to delete settled copies in ClickHouse. */
    readonly settled?: Pick<
      ClickHouseSettledJourneysMaintainer,
      'deleteSettledJourneys'
    >;
  },
): Promise<ReadRemoval | null> {
  const linking = await findLiveWorkspaceLinking(db, scope);
  if (linking === null) return null;
  requireReadRemovalMode(linking.mode);
  if (
    linking.journeyStorageMode !== 'postgres' &&
    options.settled === undefined
  )
    throw new JourneyRemoveReadsModeError(
      `Journey read removal in ${linking.journeyStorageMode} mode requires ClickHouse maintain credentials.`,
    );
  const { matched, chosen, noAddress, otherSender } = await readsOf(
    db,
    scope,
    selection,
    options.soleSender,
  );
  const referenced = await referencedOf(db, scope, chosen);
  const removable = new Set(chosen.filter((id) => !referenced.has(id)));

  // A run reopens only journeys that last received at or after its earliest
  // pending call less the window (`service.ts`, `settledBefore`): one before
  // that, as of now, no run can reopen, however late it comes.
  const oldestPending = await findOldestPendingReceivedAt(db, [scope]);
  const settledBefore =
    (oldestPending ?? options.now).getTime() -
    linking.windowMinutes * MINUTE_MS;

  const journeyIds = new Set<string>();
  for (const page of chunks([...removable], PAGE))
    for (const id of await findJourneysHolding(db, {
      ...scope,
      eventIds: page,
    }))
      journeyIds.add(id);

  const counts = {
    held: 0,
    sharedJourney: 0,
    open: 0,
    alerted: 0,
    journeys: 0,
    events: 0,
    changed: 0,
  };
  // The archive's days the deletes touch: those of the calls that carried
  // the events, and of the journeys' last steps. Read before the events go.
  const rawDays = new Set<string>();
  const journeyDays = new Set<string>();
  for (const page of chunks([...journeyIds], JOURNEYS_PER_WRITE)) {
    const held = await findHeldJourneys(db, { ...scope, journeyIds: page });
    const going: HeldJourney[] = [];
    for (const journey of held) {
      const reads = journey.eventIds.filter((id) => removable.has(id)).length;
      counts.held += reads;
      if (reads < journey.eventIds.length) counts.sharedJourney += reads;
      else if (journey.lastReceivedAt.getTime() >= settledBefore)
        counts.open += reads;
      else if (journey.alerted) counts.alerted += reads;
      else going.push(journey);
    }
    if (options.dryRun) {
      counts.journeys += going.length;
      counts.events += going.reduce(
        (n, journey) => n + journey.eventIds.length,
        0,
      );
    } else if (going.length > 0) {
      if (options.archive !== undefined)
        await noteArchiveDays(db, scope, going, { rawDays, journeyDays });
      if (
        linking.journeyStorageMode !== 'postgres' &&
        options.settled !== undefined
      ) {
        // Verify removable journeys under the run lock, then delete ClickHouse
        // settled copies BEFORE `deletePage` deletes PG journeys and raw
        // events so a crash in between leaves PG intact and re-running removes
        // them cleanly.
        const removableIds = await db.transaction().execute(async (tx) => {
          await lockRunWrites(tx, scope);
          const now = new Map(
            (
              await findHeldJourneys(tx, {
                ...scope,
                journeyIds: going.map((journey) => journey.id),
              })
            ).map((journey) => [journey.id, journey]),
          );
          const named = await referencedOf(
            tx,
            scope,
            going.flatMap((journey) => journey.eventIds),
          );
          return going
            .filter((journey) => {
              const current = now.get(journey.id);
              return (
                current !== undefined &&
                current.runId === journey.runId &&
                !current.alerted &&
                current.eventIds.length === journey.eventIds.length &&
                current.eventIds.every((id) => journey.eventIds.includes(id)) &&
                !current.eventIds.some((id) => named.has(id))
              );
            })
            .map((journey) => journey.id);
        });
        if (removableIds.length > 0)
          await options.settled.deleteSettledJourneys(scope, removableIds);
      }
      const written = await deletePage(db, scope, going);
      counts.journeys += written.journeys;
      counts.events += written.events;
      counts.changed += going.length - written.journeys;
    }
  }
  // Every delete is committed: the archive's days are written again from
  // what PostgreSQL now holds.
  if (options.archive !== undefined && counts.journeys > 0)
    await options.archive.reexportDays(scope, {
      rawDays: [...rawDays],
      journeyDays: [...journeyDays],
    });
  return {
    matched,
    noAddress,
    otherSender,
    referenced: referenced.size,
    unlinked: removable.size - counts.held,
    sharedJourney: counts.sharedJourney,
    open: counts.open,
    alerted: counts.alerted,
    journeys: counts.journeys,
    events: counts.events,
    changed: counts.changed,
    archiveDays: rawDays.size + journeyDays.size,
  };
}
