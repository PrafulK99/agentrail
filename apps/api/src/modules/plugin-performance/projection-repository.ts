import {
  sql,
  type DatabaseExecutor,
  type DB,
  type Insertable,
} from '@agentrail/db';
import type { TrackingScope } from './tracking-repository.js';

export function liveWorkspace(db: DatabaseExecutor, scope: TrackingScope) {
  return db
    .selectFrom('workspaces as w')
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select('w.id')
    .where('w.org_id', '=', scope.orgId)
    .where('w.id', '=', scope.workspaceId)
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .executeTakeFirst();
}
export function latestRun(db: DatabaseExecutor, scope: TrackingScope) {
  return db
    .selectFrom('plugin_performance_runs')
    .select(['id', 'revision', 'evaluation_as_of'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('revision', 'desc')
    .limit(1)
    .executeTakeFirst();
}
export function readSnapshot(db: DatabaseExecutor) {
  return db
    .selectNoFrom(sql<string>`pg_current_snapshot()::text`.as('snapshot'))
    .executeTakeFirstOrThrow();
}
export function pendingWork(
  db: DatabaseExecutor,
  scope: TrackingScope,
  limit: number,
) {
  return db
    .selectFrom('plugin_projection_work')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('processed_run_id', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .limit(limit)
    .execute();
}
export function factsForWork(
  db: DatabaseExecutor,
  scope: TrackingScope,
  ids: string[],
  limit: number,
) {
  const operations = db
    .selectFrom('plugin_projection_work')
    .select(['namespace_id', 'environment', 'hash_key_id', 'operation_hash'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .distinct()
    .as('w');
  return db
    .selectFrom(operations)
    .innerJoin('workflow_event_facts as f', (join) =>
      join
        .onRef('w.namespace_id', '=', 'f.namespace_id')
        .onRef('w.environment', '=', 'f.environment')
        .onRef('w.hash_key_id', '=', 'f.hash_key_id')
        .onRef('w.operation_hash', '=', 'f.operation_hash'),
    )
    .select([
      'f.event_id',
      'f.event_name',
      'f.role',
      'f.occurred_at',
      'f.received_at',
      'f.namespace_id',
      'f.environment',
      'f.hash_key_id',
      'f.operation_hash',
    ])
    .where('f.org_id', '=', scope.orgId)
    .where('f.workspace_id', '=', scope.workspaceId)
    .orderBy('f.received_at')
    .orderBy('f.event_id')
    .limit(limit)
    .execute();
}
export function attemptsForWork(
  db: DatabaseExecutor,
  scope: TrackingScope,
  ids: string[],
  limit: number,
) {
  return db
    .selectFrom('workflow_attempts as a')
    .selectAll('a')
    .where('a.org_id', '=', scope.orgId)
    .where('a.workspace_id', '=', scope.workspaceId)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('plugin_projection_work as w')
          .select('w.id')
          .where('w.org_id', '=', scope.orgId)
          .where('w.workspace_id', '=', scope.workspaceId)
          .where('w.id', 'in', ids)
          .whereRef('w.namespace_id', '=', 'a.namespace_id')
          .whereRef('w.environment', '=', 'a.environment')
          .whereRef('w.hash_key_id', '=', 'a.hash_key_id')
          .whereRef('w.operation_hash', '=', 'a.operation_hash'),
      ),
    )
    .orderBy('a.id')
    .limit(limit)
    .execute();
}
export function configurationsForWork(
  db: DatabaseExecutor,
  scope: TrackingScope,
  ids: string[],
  limit: number,
) {
  return db
    .selectFrom('workflow_tracking_versions as v')
    .innerJoin('workflows as f', (j) =>
      j
        .onRef('f.org_id', '=', 'v.org_id')
        .onRef('f.workspace_id', '=', 'v.workspace_id')
        .onRef('f.id', '=', 'v.workflow_id'),
    )
    .selectAll('v')
    .select('f.deleted_at as workflow_deleted_at')
    .where('v.org_id', '=', scope.orgId)
    .where('v.workspace_id', '=', scope.workspaceId)
    .where(
      'v.namespace_id',
      'in',
      db
        .selectFrom('plugin_projection_work')
        .select('namespace_id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('id', 'in', ids),
    )
    .where(
      sql<boolean>`(
      exists (select 1 from workflow_attempts a join plugin_projection_work p
        on p.org_id=a.org_id and p.workspace_id=a.workspace_id
        and p.namespace_id=a.namespace_id and p.environment=a.environment
        and p.hash_key_id=a.hash_key_id and p.operation_hash=a.operation_hash
        where a.org_id=${scope.orgId}::uuid and a.workspace_id=${scope.workspaceId}::uuid
          and a.tracking_version_id=v.id and p.id=any(${ids}::uuid[]))
      or (f.deleted_at is null and exists (
        select 1 from workflow_event_facts start join plugin_projection_work p
          on p.org_id=start.org_id and p.workspace_id=start.workspace_id
          and p.namespace_id=start.namespace_id and p.environment=start.environment
          and p.hash_key_id=start.hash_key_id and p.operation_hash=start.operation_hash
        where start.org_id=${scope.orgId}::uuid and start.workspace_id=${scope.workspaceId}::uuid
          and p.id=any(${ids}::uuid[]) and start.role='start'
          and start.namespace_id=v.namespace_id
          and v.id=(select chosen.id from workflow_tracking_versions chosen
            where chosen.org_id=${scope.orgId}::uuid and chosen.workspace_id=${scope.workspaceId}::uuid
              and chosen.workflow_id=v.workflow_id and chosen.namespace_id=start.namespace_id
              and chosen.effective_at <= least(start.occurred_at,start.received_at)
            order by chosen.version desc limit 1)
      ))
    )`,
    )
    .orderBy('v.version', 'desc')
    .orderBy('v.id')
    .limit(limit)
    .execute();
}
export async function lockProjection(
  db: DatabaseExecutor,
  scope: TrackingScope,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`plugin-performance:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    db,
  );
}
export function insertRun(
  db: DatabaseExecutor,
  row: Insertable<DB['plugin_performance_runs']>,
) {
  return db
    .insertInto('plugin_performance_runs')
    .values(row)
    .returning('id')
    .executeTakeFirstOrThrow();
}
export function saveAttempts(
  db: DatabaseExecutor,
  rows: Insertable<DB['workflow_attempts']>[],
) {
  return db
    .insertInto('workflow_attempts')
    .values(rows)
    .onConflict((oc) =>
      oc
        .columns(['org_id', 'workspace_id', 'workflow_id', 'attempt_key'])
        .doUpdateSet((eb) => ({
          state: eb.ref('excluded.state'),
          diagnostic: eb.ref('excluded.diagnostic'),
          completed_at: eb.ref('excluded.completed_at'),
          completed_within_window: eb.ref('excluded.completed_within_window'),
          next_evaluation_at: eb.ref('excluded.next_evaluation_at'),
          projection_run_id: eb.ref('excluded.projection_run_id'),
        })),
    )
    .execute();
}
export function saveAssignments(
  db: DatabaseExecutor,
  rows: Insertable<DB['workflow_attempt_facts']>[],
) {
  return db
    .insertInto('workflow_attempt_facts')
    .values(rows)
    .onConflict((oc) =>
      oc
        .columns(['org_id', 'workspace_id', 'attempt_id', 'event_id'])
        .doUpdateSet((eb) => ({
          milestone_key: eb.ref('excluded.milestone_key'),
          projection_run_id: eb.ref('excluded.projection_run_id'),
        })),
    )
    .execute();
}
export function acknowledge(
  db: DatabaseExecutor,
  scope: TrackingScope,
  ids: string[],
  runId: string,
) {
  return db
    .updateTable('plugin_projection_work')
    .set({ processed_run_id: runId })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .where('processed_run_id', 'is', null)
    .executeTakeFirst();
}
/** Settle only this operation's work that was committed in the captured snapshot. */
export function acknowledgeLimitedOperation(
  db: DatabaseExecutor,
  scope: TrackingScope,
  operation: Pick<
    DB['plugin_projection_work'],
    'namespace_id' | 'environment' | 'hash_key_id' | 'operation_hash'
  >,
  snapshot: string,
  runId: string,
) {
  return db
    .updateTable('plugin_projection_work')
    .set({ processed_run_id: runId })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('namespace_id', '=', operation.namespace_id)
    .where('environment', '=', operation.environment)
    .where('hash_key_id', '=', operation.hash_key_id)
    .where('operation_hash', '=', operation.operation_hash)
    .where('processed_run_id', 'is', null)
    .where(
      sql<boolean>`pg_visible_in_snapshot(created_xid, ${snapshot}::pg_snapshot)`,
    )
    .executeTakeFirst();
}
export function enqueueDue(
  db: DatabaseExecutor,
  scope: TrackingScope,
  asOf: Date,
  limit: number,
) {
  return sql`insert into plugin_projection_work (org_id, workspace_id, namespace_id, environment, hash_key_id, operation_hash, work_key)
    select a.org_id, a.workspace_id, a.namespace_id, a.environment, a.hash_key_id, a.operation_hash,
      'deadline:' || a.id::text || ':' || a.next_evaluation_at::text
    from workflow_attempts a where a.org_id = ${scope.orgId}::uuid and a.workspace_id = ${scope.workspaceId}::uuid
      and a.next_evaluation_at <= ${asOf}
      and not exists (select 1 from plugin_projection_work p
        where p.org_id = ${scope.orgId}::uuid and p.workspace_id = ${scope.workspaceId}::uuid
          and p.work_key = 'deadline:' || a.id::text || ':' || a.next_evaluation_at::text)
      order by a.next_evaluation_at, a.id limit ${limit}
    on conflict (org_id, workspace_id, work_key) do nothing`.execute(db);
}

/** The job's cross-tenant sweep returns only scopes, never customer evidence. */
export function pendingWorkspaces(
  db: DatabaseExecutor,
  asOf: Date,
  after: string | null,
  limit: number,
) {
  let query = db
    .selectFrom('workspaces as w')
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select(['w.org_id as orgId', 'w.id as workspaceId'])
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .where((eb) =>
      eb.or([
        eb.exists(
          eb
            .selectFrom('plugin_projection_work as p')
            .select('p.id')
            .whereRef('p.org_id', '=', 'w.org_id')
            .whereRef('p.workspace_id', '=', 'w.id')
            .where('p.processed_run_id', 'is', null),
        ),
        eb.exists(
          eb
            .selectFrom('workflow_attempts as a')
            .select('a.id')
            .whereRef('a.org_id', '=', 'w.org_id')
            .whereRef('a.workspace_id', '=', 'w.id')
            .where('a.next_evaluation_at', '<=', asOf),
        ),
      ]),
    );
  if (after !== null) query = query.where('w.id', '>', after);
  return query.orderBy('w.id').limit(limit).execute();
}

/** Operator-only oldest outstanding item, for the independent lag monitor. */
export async function oldestPending(db: DatabaseExecutor) {
  const work = await db
    .selectFrom('plugin_projection_work as p')
    .innerJoin('workspaces as w', (j) =>
      j.onRef('w.org_id', '=', 'p.org_id').onRef('w.id', '=', 'p.workspace_id'),
    )
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select('p.created_at as at')
    .where('p.processed_run_id', 'is', null)
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .orderBy('p.created_at')
    .limit(1)
    .executeTakeFirst();
  const due = await db
    .selectFrom('workflow_attempts as a')
    .innerJoin('workspaces as w', (j) =>
      j.onRef('w.org_id', '=', 'a.org_id').onRef('w.id', '=', 'a.workspace_id'),
    )
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select('a.next_evaluation_at as at')
    .where('a.next_evaluation_at', 'is not', null)
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .orderBy('a.next_evaluation_at')
    .limit(1)
    .executeTakeFirst();
  return { workAt: work?.at ?? null, dueAt: due?.at ?? null };
}
