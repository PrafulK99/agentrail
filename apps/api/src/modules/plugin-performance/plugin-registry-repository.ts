import {
  sql,
  type DatabaseExecutor,
  type DB,
  type Insertable,
} from '@agentrail/db';
import type { TrackingScope } from './tracking-repository.js';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
export function plugin(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return executor
    .selectFrom('plugins')
    .select(['id', 'name', 'platform'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .executeTakeFirst();
}
export function plugins(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  cursor: TimestampIdCursor | undefined,
  limit: number,
) {
  let query = executor
    .selectFrom('plugins')
    .select(['id', 'name', 'platform', 'created_at'])
    .select((eb) => {
      const latestBinding = eb
        .selectFrom('plugin_bindings')
        .select('server_url')
        .whereRef('plugin_bindings.org_id', '=', 'plugins.org_id')
        .whereRef('plugin_bindings.workspace_id', '=', 'plugins.workspace_id')
        .whereRef('plugin_bindings.plugin_id', '=', 'plugins.id')
        .orderBy('plugin_bindings.created_at', 'desc')
        .orderBy('plugin_bindings.id', 'desc')
        .limit(1);
      const latestRelease = eb
        .selectFrom('plugin_releases')
        .select((release) =>
          release.fn.max('plugin_releases.created_at').as('created_at'),
        )
        .whereRef('plugin_releases.org_id', '=', 'plugins.org_id')
        .whereRef('plugin_releases.workspace_id', '=', 'plugins.workspace_id')
        .whereRef('plugin_releases.plugin_id', '=', 'plugins.id');
      return [
        latestBinding.as('server_url'),
        sql<Date>`greatest(plugins.created_at, ${latestRelease})`.as(
          'updated_at',
        ),
      ];
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
  if (cursor) {
    const boundary = executor
      .selectFrom('plugins as boundary')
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
export function bindings(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  pluginId: string,
) {
  return executor
    .selectFrom('plugin_bindings as b')
    .leftJoin('plugin_releases as r', (j) =>
      j
        .onRef('r.org_id', '=', 'b.org_id')
        .onRef('r.workspace_id', '=', 'b.workspace_id')
        .onRef('r.plugin_id', '=', 'b.plugin_id')
        .onRef('r.id', '=', 'b.release_id'),
    )
    .select([
      'b.id',
      'b.plugin_id',
      'b.source_id',
      'b.environment',
      'b.deployment_ref',
      'b.server_url',
      'r.id as release_id',
      'r.label',
      'r.artifact_sha256',
    ])
    .where('b.org_id', '=', scope.orgId)
    .where('b.workspace_id', '=', scope.workspaceId)
    .where('b.plugin_id', '=', pluginId)
    .orderBy('b.created_at', 'desc')
    .orderBy('b.id', 'desc')
    .limit(100)
    .execute();
}
export function release(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  pluginId: string,
  digest: string,
) {
  return executor
    .selectFrom('plugin_releases')
    .select(['id', 'label', 'artifact_sha256'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plugin_id', '=', pluginId)
    .where('artifact_sha256', '=', digest)
    .executeTakeFirst();
}
export function insertPlugin(
  executor: DatabaseExecutor,
  row: Insertable<DB['plugins']>,
) {
  return executor
    .insertInto('plugins')
    .values(row)
    .returning(['id', 'name', 'platform'])
    .executeTakeFirstOrThrow();
}
export function insertRelease(
  executor: DatabaseExecutor,
  row: Insertable<DB['plugin_releases']>,
) {
  return executor
    .insertInto('plugin_releases')
    .values(row)
    .returning(['id', 'label', 'artifact_sha256'])
    .executeTakeFirstOrThrow();
}
export function insertBinding(
  executor: DatabaseExecutor,
  row: Insertable<DB['plugin_bindings']>,
) {
  return executor
    .insertInto('plugin_bindings')
    .values(row)
    .returning('id')
    .executeTakeFirstOrThrow();
}

/**
 * A plugin's chosen Brand Vault MCP server (its id and address, the address
 * null when the entity is gone), and its latest deployment's server URL.
 */
export function pluginMcpLink(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  pluginId: string,
) {
  return executor
    .selectFrom('plugins as p')
    .leftJoin('brand_entities as e', (j) =>
      j
        .onRef('e.org_id', '=', 'p.org_id')
        .onRef('e.workspace_id', '=', 'p.workspace_id')
        .onRef('e.id', '=', 'p.mcp_surface_id'),
    )
    .select((eb) => [
      'p.mcp_surface_id',
      'e.key as linked_key',
      eb
        .selectFrom('plugin_bindings as b')
        .select('b.server_url')
        .whereRef('b.org_id', '=', 'p.org_id')
        .whereRef('b.workspace_id', '=', 'p.workspace_id')
        .whereRef('b.plugin_id', '=', 'p.id')
        .orderBy('b.created_at', 'desc')
        .orderBy('b.id', 'desc')
        .limit(1)
        .as('server_url'),
    ])
    .where('p.org_id', '=', scope.orgId)
    .where('p.workspace_id', '=', scope.workspaceId)
    .where('p.id', '=', pluginId)
    .executeTakeFirst();
}

/** This workspace's Brand Vault MCP server at exactly `key`, or none. */
export function mcpServerEntityByKey(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  key: string,
) {
  return executor
    .selectFrom('brand_entities')
    .select(['id', 'key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'mcp_server')
    .where('key', '=', key)
    .executeTakeFirst();
}

/** One of this workspace's Brand Vault MCP servers, or none. */
export function mcpServerEntity(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  id: string,
) {
  return executor
    .selectFrom('brand_entities')
    .select(['id', 'key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'mcp_server')
    .where('id', '=', id)
    .executeTakeFirst();
}

export function setPluginMcpSurface(
  executor: DatabaseExecutor,
  scope: TrackingScope,
  pluginId: string,
  surfaceId: string | null,
) {
  return executor
    .updateTable('plugins')
    .set({ mcp_surface_id: surfaceId })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', pluginId)
    .execute();
}
