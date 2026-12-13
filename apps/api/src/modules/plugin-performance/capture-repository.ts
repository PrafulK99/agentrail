import type { DatabaseExecutor, DB, Insertable } from '@agentrail/db';
import type { TrackingScope } from './tracking-repository.js';
export function sourceGrants(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  sourceId: string,
  namespaceIds?: readonly string[],
) {
  if (namespaceIds?.length === 0) return Promise.resolve([]);
  const query = executor
    .selectFrom('attempt_namespace_sources')
    .select(['id', 'namespace_id', 'role'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('source_id', '=', sourceId);
  return (
    namespaceIds === undefined
      ? query
      : query.where('namespace_id', 'in', namespaceIds)
  ).execute();
}
export function sourceBindings(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  sourceId: string,
  ids?: readonly string[],
) {
  if (ids?.length === 0) return Promise.resolve([]);
  const query = executor
    .selectFrom('plugin_bindings')
    .select(['id', 'environment'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('source_id', '=', sourceId);
  return (ids === undefined ? query : query.where('id', 'in', ids)).execute();
}
/**
 * An event's fact is written once: a resend, or the ingest worker's
 * redelivery of a call it already committed, keeps the first.
 */
export function insertFacts(
  executor: DatabaseExecutor,
  rows: Insertable<DB['workflow_event_facts']>[],
) {
  return executor
    .insertInto('workflow_event_facts')
    .values(rows)
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id', 'event_id']).doNothing(),
    )
    .execute();
}
export function insertWork(
  executor: DatabaseExecutor,
  rows: Insertable<DB['plugin_projection_work']>[],
) {
  return executor
    .insertInto('plugin_projection_work')
    .values(rows)
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id', 'work_key']).doNothing(),
    )
    .execute();
}
