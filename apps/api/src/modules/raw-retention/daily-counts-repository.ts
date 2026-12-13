import { sql, type DatabaseExecutor } from '@agentrail/db';

/**
 * The queries of `support:usage-daily-counts-backfill`
 * (`daily-counts-backfill.ts`): operator work with no tenant, as
 * `journey-relabel` is (agentrail/packages/db/AGENTS.md). Every read and write after
 * the workspace listing takes both predicates from the workspace's own row.
 */

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * A page of workspaces across tenants by (org, workspace) id, deleted ones
 * too: an organization's usage counts the calls a deleted workspace made.
 * Ids only.
 */
export function findWorkspaces(
  executor: DatabaseExecutor,
  input: {
    readonly after: WorkspaceScope | null;
    readonly limit: number;
    readonly workspaceId: string | null;
  },
): Promise<WorkspaceScope[]> {
  let query = executor
    .selectFrom('workspaces')
    .select(['org_id as orgId', 'id as workspaceId'])
    .orderBy('org_id')
    .orderBy('id')
    .limit(input.limit);
  if (input.after !== null)
    query = query.where(
      sql<boolean>`(org_id, id) > (${input.after.orgId}::uuid, ${input.after.workspaceId}::uuid)`,
    );
  if (input.workspaceId !== null)
    query = query.where('id', '=', input.workspaceId);
  return query.execute();
}

/** The UTC day of the workspace's first ledger call, `YYYY-MM-DD`; null with none. */
export async function findFirstCallDay(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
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
    .orderBy('received_at')
    .limit(1)
    .executeTakeFirst();
  return row?.day ?? null;
}

/** The days in the range the workspace already has a row for, `YYYY-MM-DD`. */
export async function findRolledUpDays(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  range: { readonly from: string; readonly to: string },
): Promise<Set<string>> {
  const rows = await executor
    .selectFrom('journey_ingest_daily_counts')
    .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('day', '>=', sql<Date>`${range.from}::date`)
    .where('day', '<=', sql<Date>`${range.to}::date`)
    .execute();
  return new Set(rows.map((row) => row.day));
}

/**
 * Writes the workspace's row for one UTC day from its ledger calls, unless it
 * has one. `accepted_events` is `readOrganizationActivity`'s figure: only
 * calls that added events (`accepted > 0`), as `sum(accepted)`. `accepted_calls`
 * is a new figure, the number of those calls, that nothing reads yet.
 * A day with calls that added none still gets a row, of zeros, since a row is
 * what says the day is rolled up; a day with no calls gets none. One
 * statement, read through `journey_ingest_calls_received_idx`, so a day is
 * bounded by what the workspace received in it. Whether it wrote a row.
 */
export async function rollUpDay(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: { readonly day: string; readonly now: Date },
): Promise<boolean> {
  const { rows } = await sql<{ day: string }>`
    insert into journey_ingest_daily_counts
      (org_id, workspace_id, day, accepted_events, accepted_calls, rolled_up_at)
    select org_id, workspace_id, ${input.day}::date,
      coalesce(sum(accepted) filter (where accepted > 0), 0),
      count(*) filter (where accepted > 0),
      ${input.now}::timestamptz
    from journey_ingest_calls
    where org_id = ${scope.orgId}
      and workspace_id = ${scope.workspaceId}
      and received_at >= ${input.day}::date::timestamp at time zone 'UTC'
      and received_at < (${input.day}::date + 1)::timestamp at time zone 'UTC'
    group by org_id, workspace_id
    on conflict (org_id, workspace_id, day) do nothing
    returning day
  `.execute(executor);
  return rows.length > 0;
}
