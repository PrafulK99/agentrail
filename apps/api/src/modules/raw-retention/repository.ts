import type { DatabaseExecutor } from '@agentrail/db';
import { sql, type RawBuilder } from '@agentrail/db';

/** A statement that always answers did not: the driver changed under us. */
export class RetentionResultError extends Error {
  constructor(statement: string) {
    super(`Retention's ${statement} returned no result.`);
    this.name = 'RetentionResultError';
  }
}

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Every statement below names `org_id` and `workspace_id` on each table it
 * touches, in the outer statement and in its batch subquery.
 */

/** Live workspaces after the cursor, by id: the one read across tenants. */
export function findLiveWorkspaces(
  executor: DatabaseExecutor,
  page: { readonly after: string | null; readonly limit: number },
) {
  let query = executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.org_id as orgId', 'workspaces.id as workspaceId'])
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active');
  if (page.after !== null)
    query = query.where('workspaces.id', '>', page.after);
  return query.orderBy('workspaces.id').limit(page.limit).execute();
}

/** The workspace's linking window in minutes; absent only if it is gone. */
export async function findJourneyWindowMinutes(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  const row = await executor
    .selectFrom('workspaces')
    .select('journey_window_minutes')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.journey_window_minutes;
}

/** What one statement did: rows counted (dry run) or deleted. */
function rowsOf(result: {
  readonly numAffectedRows?: bigint | undefined;
}): number {
  if (result.numAffectedRows === undefined)
    throw new RetentionResultError('delete');
  return Number(result.numAffectedRows);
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

// -- linked_journey_keys -------------------------------------------------

export function countKeys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from linked_journey_keys k
        join linked_journeys j
          on j.org_id = k.org_id and j.workspace_id = k.workspace_id
          and j.id = k.journey_id
        where k.org_id = ${scope.orgId} and k.workspace_id = ${scope.workspaceId}
          and j.last_received_at < ${cutoff}
        limit ${limit}
      ) as capped
    `,
  );
}

export async function deleteKeys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      delete from linked_journey_keys
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and (key_sha256, journey_id) in (
          select k.key_sha256, k.journey_id
          from linked_journey_keys k
          join linked_journeys j
            on j.org_id = k.org_id and j.workspace_id = k.workspace_id
            and j.id = k.journey_id
          where k.org_id = ${scope.orgId} and k.workspace_id = ${scope.workspaceId}
            and j.last_received_at < ${cutoff}
          limit ${limit}
        )
    `.execute(executor),
  );
}

// -- journey_linking_revisions and journey_linking_coverage --------------
// Neither has a time of its own: a row is as old as the run that wrote it.

export function countRevisions(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_linking_revisions r
        join journey_linking_runs u
          on u.org_id = r.org_id and u.workspace_id = r.workspace_id
          and u.id = r.run_id
        where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
          and u.finished_at < ${cutoff}
        limit ${limit}
      ) as capped
    `,
  );
}

export async function deleteRevisions(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      delete from journey_linking_revisions
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and (run_id, kind, journey_id) in (
          select r.run_id, r.kind, r.journey_id
          from journey_linking_revisions r
          join journey_linking_runs u
            on u.org_id = r.org_id and u.workspace_id = r.workspace_id
            and u.id = r.run_id
          where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
            and u.finished_at < ${cutoff}
          limit ${limit}
        )
    `.execute(executor),
  );
}

export function countCoverage(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_linking_coverage c
        join journey_linking_runs u
          on u.org_id = c.org_id and u.workspace_id = c.workspace_id
          and u.id = c.run_id
        where c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
          and u.finished_at < ${cutoff}
        limit ${limit}
      ) as capped
    `,
  );
}

export async function deleteCoverage(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      delete from journey_linking_coverage
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and (run_id, surface) in (
          select c.run_id, c.surface
          from journey_linking_coverage c
          join journey_linking_runs u
            on u.org_id = c.org_id and u.workspace_id = c.workspace_id
            and u.id = c.run_id
          where c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
            and u.finished_at < ${cutoff}
          limit ${limit}
        )
    `.execute(executor),
  );
}

// -- journey_linking_runs ------------------------------------------------

/**
 * The rows that keep a run: nothing of these tables may name it. One
 * top-level `and not exists` per table, the shape Postgres turns into an
 * anti-join; folded into one `not (a or b or c)` it runs once per old run
 * against columns the delete's own FK check also has to read.
 */
function notReferencedByLedger(scope: WorkspaceScope) {
  return sql`
    and not exists (
      select 1 from linked_journeys j
      where j.org_id = ${scope.orgId} and j.workspace_id = ${scope.workspaceId}
        and j.run_id = u.id)
    and not exists (
      select 1 from journey_ingest_calls c
      where c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
        and c.linked_run_id = u.id)
    and not exists (
      select 1 from journey_telemetry_work w
      where w.org_id = ${scope.orgId} and w.workspace_id = ${scope.workspaceId}
        and w.linked_run_id = u.id)
  `;
}

function notReferencedByDerivedRows(scope: WorkspaceScope) {
  return sql`
    and not exists (
      select 1 from journey_linking_coverage c
      where c.org_id = ${scope.orgId} and c.workspace_id = ${scope.workspaceId}
        and c.run_id = u.id)
    and not exists (
      select 1 from journey_linking_revisions r
      where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
        and r.run_id = u.id)
  `;
}

/**
 * What a dry run counts. Coverage and revisions are as old as their run, so
 * those of every run counted here are deleted earlier in the same pass and
 * cannot keep it: counting without them is what the real pass then deletes.
 */
export function countRuns(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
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
          ${notReferencedByLedger(scope)}
        limit ${limit}
      ) as capped
    `,
  );
}

export async function deleteRuns(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      delete from journey_linking_runs
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and id in (
          select u.id
          from journey_linking_runs u
          where u.org_id = ${scope.orgId} and u.workspace_id = ${scope.workspaceId}
            and u.finished_at < ${cutoff}
            ${notReferencedByLedger(scope)}
            ${notReferencedByDerivedRows(scope)}
          limit ${limit}
        )
    `.execute(executor),
  );
}

// -- linked_journeys -----------------------------------------------------

export function countJourneys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from linked_journeys
        where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
          and last_received_at < ${cutoff}
        limit ${limit}
      ) as capped
    `,
  );
}

/**
 * Members and keys follow by cascade, alert outcomes in the same statement;
 * alert stops stay. The count is the journeys'.
 */
export async function deleteJourneys(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      with batch as (
        select id from linked_journeys
        where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
          and last_received_at < ${cutoff}
        limit ${limit}
      ),
      outcomes as (
        delete from journey_alert_outcomes
        where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
          and journey_id in (select id from batch)
      )
      delete from linked_journeys
      where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
        and id in (select id from batch)
    `.execute(executor),
  );
}

// -- journey_alert_outcomes (pruned journeys) ----------------------------
// In `clickhouse_settled`, the hot-window prune deletes settled rows from
// `linked_journeys` while keeping their `journey_alert_outcomes`
// (`202611271300_decouple_alert_outcomes_fk`). Once past the journey
// retention cutoff, those outcomes are no longer paired with a PG journey
// row for `deleteJourneys` to take with it, so they expire here by
// `ended_at` (`journey_alert_outcomes_period_idx`).

export function countAlertOutcomes(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return countOf(
    executor,
    sql<{ rows: number }>`
      select count(*)::int as rows
      from (
        select 1
        from journey_alert_outcomes o
        where o.org_id = ${scope.orgId}
          and o.workspace_id = ${scope.workspaceId}
          and o.ended_at < ${cutoff}
          and not exists (
            select 1 from linked_journeys j
            where j.org_id = o.org_id
              and j.workspace_id = o.workspace_id
              and j.id = o.journey_id
          )
        limit ${limit}
      ) as capped
    `,
  );
}

export async function deleteAlertOutcomes(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  cutoff: Date,
  limit: number,
) {
  return rowsOf(
    await sql`
      delete from journey_alert_outcomes
      where org_id = ${scope.orgId}
        and workspace_id = ${scope.workspaceId}
        and id in (
          select o.id
          from journey_alert_outcomes o
          where o.org_id = ${scope.orgId}
            and o.workspace_id = ${scope.workspaceId}
            and o.ended_at < ${cutoff}
            and not exists (
              select 1 from linked_journeys j
              where j.org_id = o.org_id
                and j.workspace_id = o.workspace_id
                and j.id = o.journey_id
            )
          limit ${limit}
        )
    `.execute(executor),
  );
}
