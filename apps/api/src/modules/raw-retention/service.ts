import type { DatabaseRuntime } from '@agentrail/db';

import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import { findOldestPendingReceivedAt } from '../journey-linking/repository.js';
import { findExportCursor } from './archive-cursor.js';
import { rollUpDay } from './daily-counts-repository.js';
import { journeyCutoff, linkingHistoryCutoff } from './horizons.js';
import {
  countDailyCounts,
  countLedgerCalls,
  countRunsAfterLedger,
  deleteDailyCounts,
  deleteLedgerCalls,
  findClickHouseEnteredAt,
  findNewestRolledUpDay,
  findNextCallDay,
  type LedgerCutoff,
} from './ledger-repository.js';
import {
  countAlertOutcomes,
  countCoverage,
  countJourneys,
  countKeys,
  countRevisions,
  countRuns,
  deleteAlertOutcomes,
  deleteCoverage,
  deleteJourneys,
  deleteKeys,
  deleteRevisions,
  deleteRuns,
  findJourneyWindowMinutes,
  findLiveWorkspaces,
  type WorkspaceScope,
} from './repository.js';

export type { WorkspaceScope };

/**
 * What one workspace's pass does, in order: the usage rollup of closed days
 * first, since the ledger step deletes only rolled-up days, then the deletes.
 */
export const RETENTION_STEPS = [
  'rollup',
  'ledger',
  'keys',
  'revisions',
  'coverage',
  'runs',
  'journeys',
  'alert-outcomes',
  'daily-counts',
] as const;
export type RetentionStep = (typeof RETENTION_STEPS)[number];

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/**
 * Keys go only for journeys older than the window before the earliest of: the
 * oldest call still waiting, the queue's oldest message less this margin, and
 * a 4-day floor that keeps keys through a queue outage shorter than the
 * queue's own retention.
 */
const KEY_SAFETY_MARGIN_MS = 5 * MINUTE_MS;
const KEY_QUEUE_FLOOR_MS = 4 * DAY_MS;
/** A queue whose oldest message is older than this is backed up. */
export const QUEUE_BACKLOG_SECONDS = 60;

/** Ledger rows are kept this long after they are received. */
const LEDGER_DAYS = 7;
/**
 * A UTC day is closed, and rolled up, once it is more than two days past:
 * `day < current_date - 2` (database design 3.1a).
 */
const ROLLUP_CLOSED_DAYS = 2;
/** Days one rollup chunk writes, a statement each. */
export const ROLLUP_DAYS_PER_CHUNK = 31;
/** Rollup rows are kept this long (25 months, matching `counts_hourly`). */
const DAILY_COUNT_MONTHS = 25;

/** `YYYY-MM-DD` of a UTC instant. */
function dayOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  return dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS));
}

/** Rows one delete statement removes. */
export const ROWS_PER_BATCH = 10_000;
/** Maximum rows one dry-run count statement scans before stopping. */
export const DRY_RUN_COUNT_LIMIT = ROWS_PER_BATCH;
/**
 * Journeys per statement. Each takes its members, keys and alert outcomes
 * with it, so a statement removes many times as many rows.
 */
export const JOURNEYS_PER_BATCH = 1_000;
/** Statements one chunk runs before handing back, so a step stays short. */
export const BATCHES_PER_CHUNK = 20;

export type RetentionOutcome =
  | {
      /** Rows deleted (or, in a dry run, that would be). */
      readonly kind: 'chunk';
      readonly rows: number;
      /** More remain to delete: ask again. Always false in a dry run. */
      readonly more: boolean;
    }
  | {
      readonly kind: 'skipped';
      readonly reason: 'queue-backlog' | 'workspace-missing' | LedgerSkip;
    };

/**
 * Why a ledger step deletes nothing: the workspace was never in
 * `clickhouse`, or the raw archive has not written any of its days yet.
 */
type LedgerSkip = 'never-in-clickhouse' | 'not-archived';

export interface RetentionMode {
  readonly dryRun: boolean;
  /**
   * The instant the workspace's pass measures every age from. One instant for
   * all its steps, so a dry run counts what the real pass then deletes.
   */
  readonly at: Date;
}

export interface RawRetentionService {
  liveWorkspaces(page: {
    readonly after: string | null;
    readonly limit: number;
  }): Promise<WorkspaceScope[]>;
  /**
   * One bounded chunk of one step for one workspace. A dry run deletes
   * nothing: each delete step counts with the predicate the real chunk
   * deletes by. The rollup step still writes its `journey_ingest_daily_counts`
   * rows in a dry run, since it only adds rows and the ledger step's count
   * depends on them.
   */
  retain(
    scope: WorkspaceScope,
    step: RetentionStep,
    mode: RetentionMode,
  ): Promise<RetentionOutcome>;
}

export function createRawRetentionService(input: {
  database: DatabaseRuntime['db'];
  queue: QueueBacklogProbe;
  /**
   * The raw archive is exported here (`RAW_ARCHIVE_ENABLED`): the ledger step
   * keeps every call its export has not passed, since the export reads a
   * call's archived rows by its ledger row.
   */
  archived: boolean;
  rowsPerBatch?: number;
  journeysPerBatch?: number;
  batchesPerChunk?: number;
  dryRunCountLimit?: number;
}): RawRetentionService {
  const db = input.database;
  const rowsPerBatch = input.rowsPerBatch ?? ROWS_PER_BATCH;
  const journeysPerBatch = input.journeysPerBatch ?? JOURNEYS_PER_BATCH;
  const batchesPerChunk = input.batchesPerChunk ?? BATCHES_PER_CHUNK;
  const dryRunCountLimit = input.dryRunCountLimit ?? DRY_RUN_COUNT_LIMIT;

  /** Deletes batch by batch, each its own statement and transaction. */
  async function chunk(
    scope: WorkspaceScope,
    cutoff: Date,
    batch: number,
    mode: RetentionMode,
    count: (
      executor: typeof db,
      scope: WorkspaceScope,
      cutoff: Date,
      limit: number,
    ) => Promise<number>,
    remove: (
      executor: typeof db,
      scope: WorkspaceScope,
      cutoff: Date,
      limit: number,
    ) => Promise<number>,
  ): Promise<RetentionOutcome> {
    if (mode.dryRun)
      return {
        kind: 'chunk',
        rows: await count(db, scope, cutoff, dryRunCountLimit),
        more: false,
      };
    let rows = 0;
    for (let index = 0; index < batchesPerChunk; index += 1) {
      // Sequential: a batch ends before the next starts.
      // eslint-disable-next-line no-await-in-loop
      const deleted = await remove(db, scope, cutoff, batch);
      rows += deleted;
      if (deleted < batch) return { kind: 'chunk', rows, more: false };
    }
    return { kind: 'chunk', rows, more: true };
  }

  async function keyCutoff(
    scope: WorkspaceScope,
    at: number,
  ): Promise<Date | RetentionOutcome> {
    const windowMinutes = await findJourneyWindowMinutes(db, scope);
    if (windowMinutes === undefined)
      return { kind: 'skipped', reason: 'workspace-missing' };
    const queueAgeSeconds = await input.queue.oldestMessageAgeSeconds();
    if (queueAgeSeconds > QUEUE_BACKLOG_SECONDS)
      return { kind: 'skipped', reason: 'queue-backlog' };
    const oldestPending = await findOldestPendingReceivedAt(db, [scope]);
    const reach = Math.min(
      oldestPending === null ? Infinity : oldestPending.getTime(),
      at - queueAgeSeconds * 1000 - KEY_SAFETY_MARGIN_MS,
      at - KEY_QUEUE_FLOOR_MS,
    );
    return new Date(reach - windowMinutes * MINUTE_MS);
  }

  /**
   * The ledger step's cutoff; or why it deletes nothing: a workspace never in
   * `clickhouse` (capture wrote its every call with its raw rows), or one the
   * archive, where it runs, has written no day of yet.
   */
  async function ledgerCutoff(
    scope: WorkspaceScope,
    at: Date,
  ): Promise<LedgerCutoff | LedgerSkip> {
    const since = await findClickHouseEnteredAt(db, scope);
    if (since === null) return 'never-in-clickhouse';
    const archivedThrough = input.archived
      ? await findExportCursor(db, scope)
      : null;
    if (input.archived && archivedThrough === null) return 'not-archived';
    return {
      since,
      before: new Date(at.getTime() - LEDGER_DAYS * DAY_MS),
      archivedThrough,
    };
  }

  /**
   * One chunk of the ledger step: batches of the calls a pass may delete,
   * each in its own transaction; in a dry run, their count.
   */
  async function retainLedger(
    scope: WorkspaceScope,
    mode: RetentionMode,
  ): Promise<RetentionOutcome> {
    const cutoff = await ledgerCutoff(scope, mode.at);
    if (typeof cutoff === 'string') return { kind: 'skipped', reason: cutoff };
    if (mode.dryRun)
      return {
        kind: 'chunk',
        rows: await countLedgerCalls(db, scope, cutoff, dryRunCountLimit),
        more: false,
      };
    let rows = 0;
    for (let index = 0; index < batchesPerChunk; index += 1) {
      // Sequential: a batch commits before the next starts.
      // eslint-disable-next-line no-await-in-loop
      const deleted = await db
        .transaction()
        .execute((tx) => deleteLedgerCalls(tx, scope, cutoff, rowsPerBatch));
      rows += deleted;
      if (deleted < rowsPerBatch) return { kind: 'chunk', rows, more: false };
    }
    return { kind: 'chunk', rows, more: true };
  }

  /**
   * How the runs step counts. A dry run deletes no ledger row, so it counts
   * as if the ledger step had: a call that step deletes no longer keeps its
   * run.
   */
  async function runCount(scope: WorkspaceScope, mode: RetentionMode) {
    const ledger = mode.dryRun ? await ledgerCutoff(scope, mode.at) : null;
    if (ledger === null || typeof ledger === 'string') return countRuns;
    return (
      executor: typeof db,
      workspace: WorkspaceScope,
      cutoff: Date,
      limit: number,
    ) => countRunsAfterLedger(executor, workspace, cutoff, ledger, limit);
  }

  /**
   * Rolls up the next closed UTC days with calls the workspace has no row
   * for, from the day after its newest row (or its first call), up to a
   * chunk. Days before its newest row are the daily-counts backfill's. It only
   * adds rows, so a dry run writes them too: the ledger step's count then
   * equals what the real pass deletes. Held while the queue is behind: in
   * `clickhouse` mode the worker writes a call's ledger row when it flushes
   * it, which may be a day the rollup has already closed.
   */
  async function rollUp(
    scope: WorkspaceScope,
    at: Date,
  ): Promise<RetentionOutcome> {
    if ((await input.queue.oldestMessageAgeSeconds()) > QUEUE_BACKLOG_SECONDS)
      return { kind: 'skipped', reason: 'queue-backlog' };
    const lastClosed = addDays(dayOf(at), -(ROLLUP_CLOSED_DAYS + 1));
    const newest = await findNewestRolledUpDay(db, scope);
    let day: string | null =
      newest === null ? '0001-01-01' : addDays(newest, 1);
    let rows = 0;
    for (let index = 0; index < ROLLUP_DAYS_PER_CHUNK; index += 1) {
      // Day by day in order; a day with no call has nothing to roll up.
      // eslint-disable-next-line no-await-in-loop
      day = await findNextCallDay(db, scope, day);
      if (day === null || day > lastClosed)
        return { kind: 'chunk', rows, more: false };
      // eslint-disable-next-line no-await-in-loop
      if (await rollUpDay(db, scope, { day, now: at })) rows += 1;
      day = addDays(day, 1);
    }
    return { kind: 'chunk', rows, more: true };
  }

  function dailyCountsCutoff(at: Date): string {
    const cutoff = new Date(Date.parse(`${dayOf(at)}T00:00:00Z`));
    cutoff.setUTCMonth(cutoff.getUTCMonth() - DAILY_COUNT_MONTHS);
    return dayOf(cutoff);
  }

  return {
    liveWorkspaces: (page) => findLiveWorkspaces(db, page),

    async retain(scope, step, mode) {
      switch (step) {
        case 'rollup':
          return rollUp(scope, mode.at);
        case 'ledger':
          return retainLedger(scope, mode);
        case 'daily-counts':
          return chunk(
            scope,
            mode.at,
            rowsPerBatch,
            mode,
            (executor, workspace, _cutoff, limit) =>
              countDailyCounts(
                executor,
                workspace,
                dailyCountsCutoff(mode.at),
                limit,
              ),
            (executor, workspace, _cutoff, limit) =>
              deleteDailyCounts(
                executor,
                workspace,
                dailyCountsCutoff(mode.at),
                limit,
              ),
          );
        case 'keys': {
          const cutoff = await keyCutoff(scope, mode.at.getTime());
          if (!(cutoff instanceof Date)) return cutoff;
          return chunk(
            scope,
            cutoff,
            rowsPerBatch,
            mode,
            countKeys,
            deleteKeys,
          );
        }
        case 'revisions':
          return chunk(
            scope,
            linkingHistoryCutoff(mode.at),
            rowsPerBatch,
            mode,
            countRevisions,
            deleteRevisions,
          );
        case 'coverage':
          return chunk(
            scope,
            linkingHistoryCutoff(mode.at),
            rowsPerBatch,
            mode,
            countCoverage,
            deleteCoverage,
          );
        case 'runs':
          return chunk(
            scope,
            linkingHistoryCutoff(mode.at),
            rowsPerBatch,
            mode,
            await runCount(scope, mode),
            deleteRuns,
          );
        case 'journeys':
          return chunk(
            scope,
            journeyCutoff(mode.at),
            journeysPerBatch,
            mode,
            countJourneys,
            deleteJourneys,
          );
        case 'alert-outcomes':
          return chunk(
            scope,
            journeyCutoff(mode.at),
            rowsPerBatch,
            mode,
            countAlertOutcomes,
            deleteAlertOutcomes,
          );
      }
    },
  };
}
