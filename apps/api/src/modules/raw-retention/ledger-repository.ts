import { pipelineStorage } from '../../ports/pipeline-storage.js';
import { sql, type DatabaseExecutor, type RawBuilder } from '@agentrail/db';

import type { CallPosition } from './archive-cursor.js';
import { RetentionResultError, type WorkspaceScope } from './repository.js';

/**
 * Retention of the ledger and its daily rollup. Every statement names `org_id` and `workspace_id` on
 * each table it touches, in the outer statement and in every subquery.
 */

/** What decides which ledger rows a pass may delete, from the pass's instant. */
export interface LedgerCutoff {
  /** Calls received before this are old enough (7 days before the pass). */
  readonly before: Date;
  /**
   * When the workspace first entered `clickhouse`: no call received before
   * it is read. Earlier calls are capture's, whose raw rows PostgreSQL keeps
   * until the raw tables are dropped, so none could be deleted anyway.
   */
  readonly since: Date;
  /**
   * Where the raw archive's export of the workspace stands
   * (the export cursor): a call after it is one the archive has not
   * written yet, whose `calls` row, and in `clickhouse` whose landed rows,
   * the export reads by its ledger row. Null where no archive runs.
   */
  readonly archivedThrough: CallPosition | null;
}

/**
 * The calls a pass may delete, as `c`: old enough, archived where an archive
 * runs, linked or with nothing to link, on a UTC day that has its rollup
 * row, with no telemetry work still waiting, and named by no PostgreSQL raw
 * row. `journey_events_call_fkey` refuses the delete of a call its events
 * name; frames, fingerprints, spans and logs carry no foreign key any more,
 * so each is checked here, each its own top-level `not exists` on its
 * `*_call_idx`, so Postgres plans anti-joins.
 */
function deletableCall(scope: WorkspaceScope, cutoff: LedgerCutoff) {
  const archived = cutoff.archivedThrough;
  return sql<boolean>`
    c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
    and c.received_at < ${cutoff.before} and c.received_at >= ${cutoff.since}
    ${
      archived === null
        ? sql``
        : sql`and (c.received_at, c.id) <= (${archived.receivedAt}::timestamptz, ${archived.callId}::uuid)`
    }
    and (
      c.linked_run_id is not null
      or ((c.accepted - c.crawler_events) = 0 and c.frame_batches = 0
        and c.span_records = 0 and c.log_records = 0)
    )
    and exists (
      select 1 from journey_ingest_daily_counts d
      where d.org_id = ${scope.orgId} and d.workspace_id = ${scope.workspaceId}
        and d.day = (c.received_at at time zone 'UTC')::date)
    and not exists (
      select 1 from journey_telemetry_work w
      where w.org_id = ${scope.orgId} and w.workspace_id = ${scope.workspaceId}
        and w.call_id = c.id and w.linked_run_id is null)
    and not exists (
      select 1 from journey_events e
      where e.org_id = ${scope.orgId} and e.workspace_id = ${scope.workspaceId}
        and e.call_id = c.id)
    and not exists (
      select 1 from journey_browser_frames f
      where f.org_id = ${scope.orgId} and f.workspace_id = ${scope.workspaceId}
        and f.call_id = c.id)
    and not exists (
      select 1 from journey_browser_fingerprints p
      where p.org_id = ${scope.orgId} and p.workspace_id = ${scope.workspaceId}
        and p.call_id = c.id)
    and not exists (
      select 1 from journey_telemetry_spans s
      where s.org_id = ${scope.orgId} and s.workspace_id = ${scope.workspaceId}
        and s.call_id = c.id)
    and not exists (
      select 1 from journey_telemetry_logs l
      where l.org_id = ${scope.orgId} and l.workspace_id = ${scope.workspaceId}
        and l.call_id = c.id)
  `;
}

async function countOf(
  executor: DatabaseExecutor,
  query: RawBuilder<{ rows: number }>,
): Promise<number> {
  const result = await query.execute(executor);
  const [row] = result.rows;
  if (row === undefined) throw new RetentionResultError('count');
  return row.rows;
}

export function countLedgerCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: LedgerCutoff,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_ingest_calls c
        where ${deletableCall(scope, cutoff)}
        limit ${limit}
      ) as capped
    `,
  );
}

/**
 * Deletes one batch of the calls a pass may delete, oldest first, and their
 * linked telemetry work before them (its foreign key restricts the call's
 * delete), in the one transaction it is given. Returns the calls deleted.
 */
export async function deleteLedgerCalls(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: LedgerCutoff,
  limit: number,
): Promise<number> {
  const { rows } = await sql<{ id: string }>`
    select c.id
    from journey_ingest_calls c
    where ${deletableCall(scope, cutoff)}
    order by c.received_at, c.id
    limit ${limit}
    for update of c skip locked
  `.execute(tx);
  if (rows.length === 0) return 0;
  const ids = rows.map((row) => row.id);
  await sql`
    delete from journey_telemetry_work
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and call_id = any(${ids}::uuid[])
  `.execute(tx);
  const deleted = await sql`
    delete from journey_ingest_calls
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and id = any(${ids}::uuid[])
  `.execute(tx);
  if (deleted.numAffectedRows === undefined)
    throw new RetentionResultError('delete');
  return Number(deleted.numAffectedRows);
}

/**
 * The runs a dry run counts once the ledger step has deleted what it would:
 * the runs step's own predicate, with a call the ledger step deletes no
 * longer keeping its run.
 */
export function countRunsAfterLedger(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  ledger: LedgerCutoff | null,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_linking_runs u
        where u.org_id = ${scope.orgId} and u.workspace_id = ${scope.workspaceId}
          and u.finished_at < ${cutoff}
          and not exists (
            select 1 from linked_journeys j
            where j.org_id = ${scope.orgId} and j.workspace_id = ${scope.workspaceId}
              and j.run_id = u.id)
          and not exists (
            select 1 from journey_ingest_calls c
            where c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
              and c.linked_run_id = u.id
              ${ledger === null ? sql`` : sql`and not (${deletableCall(scope, ledger)})`})
          and not exists (
            select 1 from journey_telemetry_work w
            join journey_ingest_calls c
              on c.org_id = w.org_id and c.workspace_id = w.workspace_id
              and c.id = w.call_id
            where w.org_id = ${scope.orgId} and w.workspace_id = ${scope.workspaceId}
              and w.linked_run_id = u.id
              ${ledger === null ? sql`` : sql`and not (${deletableCall(scope, ledger)})`})
        limit ${limit}
      ) as capped
    `,
  );
}

// -- journey_ingest_daily_counts ------------------------------------------

/** The newest UTC day the workspace has a rollup row for, `YYYY-MM-DD`. */
export async function findNewestRolledUpDay(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<string | null> {
  const row = await executor
    .selectFrom('journey_ingest_daily_counts')
    .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('day', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.day ?? null;
}

/**
 * The first UTC day, on or after `from`, on which the workspace received a
 * call, `YYYY-MM-DD`; null when none is. Read through
 * `journey_ingest_calls_received_idx`.
 */
export async function findNextCallDay(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  from: string,
): Promise<string | null> {
  const row = await executor
    .selectFrom('journey_ingest_calls')
    .select(
      sql<string>`to_char(received_at at time zone 'UTC', 'YYYY-MM-DD')`.as(
        'day',
      ),
    )
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      'received_at',
      '>=',
      sql<Date>`${from}::date::timestamp at time zone 'UTC'`,
    )
    .orderBy('received_at')
    .limit(1)
    .executeTakeFirst();
  return row?.day ?? null;
}

/** When the workspace first entered `clickhouse`; null for one that never has. */
export async function findClickHouseEnteredAt(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<Date | null> {
  const row = await executor
    .selectFrom('workspaces')
    .select(pipelineStorage(executor).enteredAt.as('enteredAt'))
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.enteredAt ?? null;
}

export function countDailyCounts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  before: string,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_ingest_daily_counts
        where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
          and day < ${before}::date
        limit ${limit}
      ) as capped
    `,
  );
}

/** Rollup rows older than 25 months, a batch at a time. */
export async function deleteDailyCounts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  before: string,
  limit: number,
) {
  const deleted = await sql`
    delete from journey_ingest_daily_counts
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and day in (
        select day from journey_ingest_daily_counts
        where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
          and day < ${before}::date
        order by day
        limit ${limit}
      )
  `.execute(executor);
  if (deleted.numAffectedRows === undefined)
    throw new RetentionResultError('delete');
  return Number(deleted.numAffectedRows);
}
