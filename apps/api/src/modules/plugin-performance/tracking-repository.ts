import {
  sql,
  type DatabaseExecutor,
  type DB,
  type Insertable,
} from '@agentrail/db';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
export interface TrackingScope {
  orgId: string;
  workspaceId: string;
}

export function workflow(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return executor
    .selectFrom('workflows')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
export function workflowVersion(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  workflowId: string,
  id: string,
) {
  return executor
    .selectFrom('workflow_versions')
    .select(['id', 'content'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', workflowId)
    .where('id', '=', id)
    .executeTakeFirst();
}
export function versions(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  workflowId: string,
) {
  return executor
    .selectFrom('workflow_tracking_versions')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', workflowId)
    .orderBy('version', 'desc')
    .limit(20)
    .execute();
}
export function namespace(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return executor
    .selectFrom('attempt_namespaces')
    .select(['id', 'name'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .executeTakeFirst();
}
export function sources(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  ids: string[],
) {
  return executor
    .selectFrom('journey_sources')
    .select(['id', 'kind'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .where('revoked_at', 'is', null)
    .execute();
}
export function namespaces(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  cursor: TimestampIdCursor | undefined,
  limit: number,
) {
  let query = executor
    .selectFrom('attempt_namespaces')
    .select(['id', 'name', 'created_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
  if (cursor) {
    const boundary = executor
      .selectFrom('attempt_namespaces as boundary')
      .select('created_at')
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('id', '=', cursor.id);
    query = query.where(
      sql<boolean>`(created_at, id) > (${boundary}, ${cursor.id}::uuid)`,
    );
  }
  return query.orderBy('created_at').orderBy('id').limit(limit).execute();
}
export function grants(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  namespaceIds: string[],
) {
  if (namespaceIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('attempt_namespace_sources as grants')
    .innerJoin('journey_sources as sources', (join) =>
      join
        .onRef('sources.org_id', '=', 'grants.org_id')
        .onRef('sources.workspace_id', '=', 'grants.workspace_id')
        .onRef('sources.id', '=', 'grants.source_id'),
    )
    .select(['grants.namespace_id', 'grants.source_id', 'grants.role'])
    .where('grants.org_id', '=', scope.orgId)
    .where('grants.workspace_id', '=', scope.workspaceId)
    .where('grants.namespace_id', 'in', namespaceIds)
    .where('sources.revoked_at', 'is', null)
    .orderBy('grants.source_id')
    .orderBy('grants.role')
    .execute();
}
export function insertNamespace(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  name: string,
) {
  return executor
    .insertInto('attempt_namespaces')
    .values({ org_id: scope.orgId, workspace_id: scope.workspaceId, name })
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow();
}
export function insertGrants(
  executor: DatabaseExecutor,
  rows: Insertable<DB['attempt_namespace_sources']>[],
) {
  return executor
    .insertInto('attempt_namespace_sources')
    .values(rows)
    .onConflict((conflict) =>
      conflict
        .columns([
          'org_id',
          'workspace_id',
          'namespace_id',
          'source_id',
          'role',
        ])
        .doNothing(),
    )
    .execute();
}
export function insertVersion(
  executor: DatabaseExecutor,
  row: Insertable<DB['workflow_tracking_versions']>,
) {
  return executor
    .insertInto('workflow_tracking_versions')
    .values(row)
    .returningAll()
    .executeTakeFirstOrThrow();
}
