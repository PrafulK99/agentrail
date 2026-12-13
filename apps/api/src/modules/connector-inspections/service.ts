import type { WakeRunner } from '../simulations/work-events.js';
import { isIP } from 'node:net';

import {
  classifyIpAddress,
  connectorCheckRuleResultSchema,
  type ConnectorInspection,
  type PaginationQuery,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { z } from 'zod';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  ApplicationError,
  recordNotFound,
  ValidationError,
} from '../../errors/index.js';
import { findPlugin, pluginMcpTarget } from '../plugin-performance/index.js';
import {
  findActiveInspection,
  findInspection,
  insertInspection,
  listInspectionsPage,
} from './repository.js';
import { connectorRuleArea } from './scoring/rules.js';

const INSPECTION_REQUESTED = 'plugin.inspection_requested';
const PLUGIN_RESOURCE = 'plugin';
const CURSOR_NAMESPACE = 'connector_inspections';

const storedResultsSchema = z.array(connectorCheckRuleResultSchema);
/** What the runner is handed as the server to read: the claim answer's rule. */
const serverAddress = z.url({ protocol: /^https?$/ });

/**
 * A plugin whose MCP server is plainly not public: `localhost`, or a literal
 * private or internal address. The runner refuses every such address it is
 * sent to, a name that resolves to one included; this refuses the ones the
 * address alone shows before a check is queued.
 */
export class InspectionAddressPrivateError extends ApplicationError {
  readonly code = 'INSPECTION_ADDRESS_PRIVATE';
  readonly statusCode = 400;

  constructor() {
    super(
      "This plugin's MCP server is at a private or local address. A submission check reaches only public addresses.",
    );
  }
}

function plainlyPrivate(serverUrl: string): boolean {
  const host = new URL(serverUrl).hostname.replace(/^\[|\]$/gu, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return isIP(host) !== 0 && classifyIpAddress(host) === 'blocked';
}

type Row = NonNullable<Awaited<ReturnType<typeof findInspection>>>;

function inspectionOf(row: Row): ConnectorInspection {
  return {
    id: row.id,
    pluginId: row.plugin_id,
    platform: row.platform,
    state: row.state,
    outcome: row.outcome,
    // Written by this module from the same schema; parsed so a row that
    // drifted fails here rather than on the page. Each result's area comes
    // from its rule, so a check stored before areas existed groups too.
    results:
      row.results === null
        ? null
        : storedResultsSchema.parse(row.results).map((result) => ({
            ...result,
            area: connectorRuleArea(result.id),
          })),
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

type PluginParams = { readonly workspaceId: string; readonly pluginId: string };

/**
 * A plugin's submission checks, for anyone in the workspace: ask for one, and read them.
 * The runner's side is `runner-service.ts`.
 */
export interface ConnectorInspectionService {
  request(
    context: OrganizationAccessContext,
    params: PluginParams,
  ): Promise<{
    readonly kind: 'created' | 'already_running';
    readonly inspection: ConnectorInspection;
  }>;
  list(
    context: OrganizationAccessContext,
    params: PluginParams,
    query: PaginationQuery,
  ): Promise<{ items: ConnectorInspection[]; nextCursor: string | null }>;
  get(
    context: OrganizationAccessContext,
    params: PluginParams & { readonly inspectionId: string },
  ): Promise<ConnectorInspection>;
}

export function createConnectorInspectionService(input: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly accessContext?: AccessContextService;
  readonly audits?: BulkAuditWriter;
}): ConnectorInspectionService {
  const {
    database,
    accessContext = accessContextService,
    audits = auditWriter,
  } = input;

  return {
    async request(context, params) {
      const outcome = await database.transaction().execute(async (tx) => {
        // Access is re-resolved inside the transaction, so a membership
        // removed after the route guard ran cannot still start one.
        const fresh = await accessContext.requireOrganizationForMutation(
          tx,
          context.principal,
          context.orgId,
        );
        const scope = { orgId: fresh.orgId, workspaceId: params.workspaceId };
        if (!(await accessContext.shareLiveWorkspace(tx, scope)))
          throw recordNotFound('workspace');
        const plugin = await findPlugin(tx, scope, params.pluginId);
        if (!plugin) throw recordNotFound('plugin');
        const where = { ...scope, pluginId: plugin.id };
        const active = await findActiveInspection(tx, where);
        if (active)
          return {
            kind: 'already_running' as const,
            inspection: inspectionOf(active),
          };
        const target = await pluginMcpTarget(tx, scope, plugin.id);
        if (!target || target.serverUrl === null)
          throw new ValidationError(
            'Add a deployment to this plugin, or choose its MCP server, before checking it.',
          );
        if (!serverAddress.safeParse(target.serverUrl).success)
          throw new ValidationError(
            "This plugin's MCP server has no web address to check. Choose an MCP server with an http or https address in Brand Vault.",
          );
        if (plainlyPrivate(target.serverUrl))
          throw new InspectionAddressPrivateError();
        const inserted = await insertInspection(tx, {
          ...where,
          requestedBy: fresh.userId,
          platform: plugin.platform,
          serverUrl: target.serverUrl,
          surfaceId: target.surface?.id ?? null,
        });
        if (!inserted) {
          const racing = await findActiveInspection(tx, where);
          if (racing)
            return {
              kind: 'already_running' as const,
              inspection: inspectionOf(racing),
            };
          throw recordNotFound('submission check');
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: fresh.attribution,
          action: INSPECTION_REQUESTED,
          resourceType: PLUGIN_RESOURCE,
          resourceId: plugin.id,
          metadata: {
            workspaceId: scope.workspaceId,
            inspectionId: inserted.id,
          },
          correlationId: null,
        });
        return { kind: 'created' as const, inspection: inspectionOf(inserted) };
      });
      if (outcome.kind === 'created') await input.wakeRunner?.();
      return outcome;
    },

    async list(context, params, query) {
      const scope = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      if (!(await findPlugin(database, scope, params.pluginId)))
        throw recordNotFound('plugin');
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listInspectionsPage(database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        pluginId: params.pluginId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(inspectionOf),
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async get(context, params) {
      const scope = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const row = await findInspection(database, {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        pluginId: params.pluginId,
        id: params.inspectionId,
      });
      if (!row) throw recordNotFound('submission check');
      return inspectionOf(row);
    },
  };
}

/**
 * Queues the daily re-check of one plugin: the same check a person asks
 * for, by the same rules, with nobody who requested it. Run in the caller's
 * transaction, whose scope came from the plugin's own row.
 */
export async function queueDailyInspection(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly pluginId: string;
  },
): Promise<
  | { readonly kind: 'queued'; readonly inspectionId: string }
  | { readonly kind: 'already_running' | 'no_server' | 'not_public' }
> {
  const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
  const plugin = await findPlugin(executor, scope, input.pluginId);
  if (!plugin) return { kind: 'no_server' };
  const where = { ...scope, pluginId: plugin.id };
  if (await findActiveInspection(executor, where))
    return { kind: 'already_running' };
  const target = await pluginMcpTarget(executor, scope, plugin.id);
  if (
    !target ||
    target.serverUrl === null ||
    !serverAddress.safeParse(target.serverUrl).success
  )
    return { kind: 'no_server' };
  if (plainlyPrivate(target.serverUrl)) return { kind: 'not_public' };
  const inserted = await insertInspection(executor, {
    ...where,
    requestedBy: null,
    platform: plugin.platform,
    serverUrl: target.serverUrl,
    surfaceId: target.surface?.id ?? null,
  });
  return inserted
    ? { kind: 'queued', inspectionId: inserted.id }
    : { kind: 'already_running' };
}
