import type {
  PaginationQuery,
  PluginBinding,
  PluginBindingCreate,
  PluginCreate,
  PluginMcpSurface,
  PluginMcpSurfacePut,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import {
  ConflictError,
  InvariantViolationError,
  recordNotFound,
  ValidationError,
} from '../../errors/index.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  findLiveCredentialKind,
  mcpCredentialKindOf,
} from '../simulation-credentials/index.js';
import * as repository from './plugin-registry-repository.js';
import { sources } from './tracking-repository.js';
const PLUGIN_CREATED = 'plugin.created';
const DEPLOYMENT_CREATED = 'plugin.deployment_created';
const MCP_SURFACE_SET = 'plugin.mcp_surface_set';
const PLUGIN_RESOURCE = 'plugin';
type Params = { workspaceId: string; pluginId: string };
type DatabaseExecutor = DatabaseRuntime['db'];

/**
 * What a plugin's submission check signs in to: the Brand Vault MCP server
 * chosen for it, or else the one whose address is exactly its latest
 * deployment's server URL; and the address to inspect, the surface's or that
 * deployment's. Undefined for a plugin this scope does not hold.
 */
export async function pluginMcpTarget(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
  pluginId: string,
) {
  const link = await repository.pluginMcpLink(executor, scope, pluginId);
  if (!link) return undefined;
  if (link.mcp_surface_id !== null && link.linked_key !== null)
    return {
      surface: { id: link.mcp_surface_id, url: link.linked_key, linked: true },
      serverUrl: link.linked_key,
    };
  if (link.server_url === null) return { surface: null, serverUrl: null };
  const matched = await repository.mcpServerEntityByKey(
    executor,
    scope,
    link.server_url,
  );
  return {
    surface: matched
      ? { id: matched.id, url: matched.key, linked: false }
      : null,
    serverUrl: link.server_url,
  };
}

/** The plugin's MCP server and the kind of test account saved for it. */
async function mcpSurfaceOf(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
  pluginId: string,
): Promise<PluginMcpSurface | null> {
  const target = await pluginMcpTarget(executor, scope, pluginId);
  if (!target?.surface) return null;
  return {
    ...target.surface,
    credential: await findLiveCredentialKind(executor, {
      ...scope,
      surfaceEntityId: target.surface.id,
    }).then((kind) => (kind === null ? null : mcpCredentialKindOf(kind))),
  };
}
export function createPluginRegistryService({
  database,
}: {
  database: DatabaseRuntime['db'];
}) {
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const admin = accessContextService.requireAdmin(
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      ),
    );
    if (
      !(await accessContextService.shareLiveWorkspace(tx, {
        orgId: admin.orgId,
        workspaceId,
      }))
    )
      throw recordNotFound('workspace');
    return { orgId: admin.orgId, workspaceId, admin };
  }
  const service = {
    async list(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: PaginationQuery,
    ) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const rows = await repository.plugins(
        database,
        scope,
        decodeTimestampIdCursor('plugins', query.cursor),
        query.limit + 1,
      );
      const page = rows.slice(0, query.limit),
        last = page.at(-1);
      return {
        items: page.map(({ id, name, platform, server_url, updated_at }) => ({
          id,
          name,
          platform,
          serverUrl: server_url,
          updatedAt: updated_at.toISOString(),
        })),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('plugins', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },
    async get(context: OrganizationAccessContext, params: Params) {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const plugin = await repository.plugin(database, scope, params.pluginId);
      if (!plugin) throw recordNotFound('plugin');
      const rows = await repository.bindings(database, scope, plugin.id);
      const bindings: PluginBinding[] = rows.map((row) => {
        let release: PluginBinding['release'] = null;
        if (row.release_id !== null) {
          if (row.label === null || row.artifact_sha256 === null)
            throw new InvariantViolationError(
              'A plugin deployment release has no identity.',
            );
          release = {
            id: row.release_id,
            label: row.label,
            artifactSha256: row.artifact_sha256,
          };
        }
        return {
          id: row.id,
          pluginId: row.plugin_id,
          sourceId: row.source_id,
          environment: row.environment,
          deploymentRef: row.deployment_ref,
          serverUrl: row.server_url,
          release,
        };
      });
      return {
        ...plugin,
        bindings,
        mcpSurface: await mcpSurfaceOf(database, scope, plugin.id),
      };
    },
    /**
     * Chooses the Brand Vault MCP server the plugin's submission check signs
     * in to, or, with null, goes back to the one its deployment's address
     * names.
     */
    async setMcpSurface(
      context: OrganizationAdminContext,
      params: Params,
      request: PluginMcpSurfacePut,
    ) {
      await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        if (!(await repository.plugin(tx, scope, params.pluginId)))
          throw recordNotFound('plugin');
        if (
          request.surfaceId !== null &&
          !(await repository.mcpServerEntity(tx, scope, request.surfaceId))
        )
          throw recordNotFound('MCP server');
        await repository.setPluginMcpSurface(
          tx,
          scope,
          params.pluginId,
          request.surfaceId,
        );
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: MCP_SURFACE_SET,
          resourceType: PLUGIN_RESOURCE,
          resourceId: params.pluginId,
          metadata: {
            workspaceId: scope.workspaceId,
            surfaceId: request.surfaceId,
          },
          correlationId: null,
        });
      });
      return service.get(context, params);
    },
    async create(
      context: OrganizationAdminContext,
      workspaceId: string,
      request: PluginCreate,
    ) {
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const plugin = await repository.insertPlugin(tx, {
          org_id: scope.orgId,
          workspace_id: workspaceId,
          ...request,
        });
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PLUGIN_CREATED,
          resourceType: PLUGIN_RESOURCE,
          resourceId: plugin.id,
          metadata: { workspaceId },
          correlationId: null,
        });
        return plugin;
      });
    },
    async bind(
      context: OrganizationAdminContext,
      params: Params,
      request: PluginBindingCreate,
    ): Promise<PluginBinding> {
      const url = new URL(request.serverUrl);
      if (url.username || url.password || url.search || url.hash)
        throw new ValidationError(
          'Use a server URL without credentials, query parameters or a fragment.',
        );
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        if (!(await repository.plugin(tx, scope, params.pluginId)))
          throw recordNotFound('plugin');
        const [source] = await sources(tx, scope, [request.sourceId]);
        if (!source) throw recordNotFound('journey source');
        if (source.kind === 'browser')
          throw new ValidationError(
            'Use an authenticated server source for plugin performance.',
          );
        let release: PluginBinding['release'] = null;
        if (request.release !== null) {
          const existing = await repository.release(
            tx,
            scope,
            params.pluginId,
            request.release.artifactSha256,
          );
          if (existing && existing.label !== request.release.label)
            throw new ConflictError(
              'This package digest already has a different release label. Use its existing label.',
            );
          const row =
            existing ??
            (await repository.insertRelease(tx, {
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              plugin_id: params.pluginId,
              label: request.release.label,
              artifact_sha256: request.release.artifactSha256,
            }));
          release = {
            id: row.id,
            label: row.label,
            artifactSha256: row.artifact_sha256,
          };
        }
        const binding = await repository.insertBinding(tx, {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          plugin_id: params.pluginId,
          source_id: request.sourceId,
          release_id: release?.id ?? null,
          environment: request.environment,
          deployment_ref: request.deploymentRef,
          server_url: url.toString(),
        });
        await auditWriter.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: DEPLOYMENT_CREATED,
          resourceType: PLUGIN_RESOURCE,
          resourceId: params.pluginId,
          metadata: { workspaceId: scope.workspaceId, bindingId: binding.id },
          correlationId: null,
        });
        return {
          ...request,
          id: binding.id,
          pluginId: params.pluginId,
          serverUrl: url.toString(),
          release,
        };
      });
    },
  };
  return service;
}
export type PluginRegistryService = ReturnType<
  typeof createPluginRegistryService
>;
