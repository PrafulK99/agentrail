import type {
  AgentToolCallList,
  AgentToolCallsQuery,
  AgentToolClientList,
  AgentToolHealthList,
  AgentToolPageQuery,
  AgentToolPayload,
  AgentToolPeriod,
  AgentToolSummary,
  AgentToolsQuery,
  AgentToolUsage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampTextCursor,
  encodeTimestampTextCursor,
} from '../../domain/keyset-cursor.js';
import { recordNotFound } from '../../errors/index.js';
import type { PayloadRange, PayloadStore } from '../../ports/payload-store.js';
import { decodeTableCursor, encodeTableCursor } from './cursor.js';
import {
  callExists,
  clients,
  findPayload,
  health,
  journeyCounts,
  listCalls,
  surfaceCounts,
  totals,
  usage,
  type CallFilter,
  type TotalsRow,
} from './repository.js';

const HOUR_MS = 60 * 60 * 1000;

/** Each period's length, and the bucket its chart is drawn in. */
const PERIODS: Record<
  AgentToolPeriod,
  {
    readonly ms: number;
    readonly bucket: AgentToolUsage['bucket'];
    readonly interval: '1 hour' | '6 hours' | '1 day';
  }
> = {
  '24h': { ms: 24 * HOUR_MS, bucket: '1h', interval: '1 hour' },
  '7d': { ms: 7 * 24 * HOUR_MS, bucket: '6h', interval: '6 hours' },
  '28d': { ms: 28 * 24 * HOUR_MS, bucket: '1d', interval: '1 day' },
  '90d': { ms: 90 * 24 * HOUR_MS, bucket: '1d', interval: '1 day' },
  '30d': { ms: 30 * 24 * HOUR_MS, bucket: '1d', interval: '1 day' },
};

/**
 * The key length each table's cursor carries: the start of each grouping
 * column, and a digest of the whole grouping.
 */
const TOOL_KEY = 3;
const CLIENT_KEY = 4;

/**
 * The page after this one, when the query read one row more than a page:
 * over the same period as this one, which ended at `to`.
 */
function nextOf<Row extends { calls: number; sort_key: string[] }>(
  kind: 'agent_tool_tools' | 'agent_tool_clients',
  rows: readonly Row[],
  limit: number,
  to: Date,
): string | null {
  const last = rows.slice(0, limit).at(-1);
  return rows.length > limit && last !== undefined
    ? encodeTableCursor(kind, {
        calls: last.calls,
        key: last.sort_key,
        to: to.getTime(),
      })
    : null;
}

/** A result's size over four: what it costs a model to read, as an estimate. */
const BYTES_PER_TOKEN = 4;

function rate(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole;
}

function journeyBand(
  share: number | null,
): AgentToolSummary['journeys']['discoverBand'] {
  if (share === null) return null;
  if (share < 0.25) return 'losing_here';
  if (share < 0.7) return 'half_drop';
  return 'steady';
}

function totalsOf(row: TotalsRow): AgentToolSummary['current'] {
  return {
    calls: row.calls,
    errorRate: rate(row.errors, row.calls),
    toolErrorRate: rate(row.tool_errors, row.calls),
    p50Ms: row.p50,
    p95Ms: row.p95,
    p99Ms: row.p99,
    activeClients: row.active_clients,
    estimatedOutputTokens:
      row.response_bytes === null
        ? null
        : Math.floor(Number(row.response_bytes) / BYTES_PER_TOKEN),
  };
}

/** Where a stored part sits, from its row's bigint columns; null for none. */
function rangeOf(
  offset: string | null,
  length: string | null,
): PayloadRange | null {
  return offset === null || length === null
    ? null
    : { offset: Number(offset), length: Number(length) };
}

function bytesOf(value: string | null): number | null {
  return value === null ? null : Number(value);
}

export interface AgentToolAnalyticsService {
  summary(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolsQuery,
  ): Promise<AgentToolSummary>;
  usage(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolsQuery,
  ): Promise<AgentToolUsage>;
  tools(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolPageQuery,
  ): Promise<AgentToolHealthList>;
  clients(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolPageQuery,
  ): Promise<AgentToolClientList>;
  calls(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolCallsQuery,
  ): Promise<AgentToolCallList>;
  payload(
    context: OrganizationAccessContext,
    workspaceId: string,
    eventId: string,
    signal?: AbortSignal,
  ): Promise<AgentToolPayload>;
}

export function createAgentToolAnalyticsService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly payloads: PayloadStore;
  readonly accessContext?: AccessContextService;
  readonly now?: () => Date;
}): AgentToolAnalyticsService {
  const {
    database: db,
    payloads,
    accessContext = accessContextService,
    now = () => new Date(),
  } = deps;

  /**
   * The filter a query names, over the period ending now, or for a later
   * page of a table, when its first page was read.
   */
  async function filterOf(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: AgentToolsQuery & { readonly outcome?: CallFilter['outcome'] },
    end?: number,
  ): Promise<CallFilter> {
    const workspace = await accessContext.requireWorkspace(
      db,
      context,
      workspaceId,
    );
    const to = end === undefined ? now() : new Date(end);
    return {
      orgId: workspace.orgId,
      workspaceId: workspace.workspaceId,
      surface: query.surface,
      from: new Date(to.getTime() - PERIODS[query.period].ms),
      to,
      includeScanners: query.includeScanners,
      ...(query.service === undefined ? {} : { service: query.service }),
      ...(query.client === undefined ? {} : { client: query.client }),
      ...(query.tool === undefined ? {} : { tool: query.tool }),
      ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
    };
  }

  const windowOf = (filter: CallFilter) => ({
    from: filter.from.toISOString(),
    to: filter.to.toISOString(),
  });

  return {
    async summary(context, workspaceId, query) {
      const filter = await filterOf(context, workspaceId, query);
      const length = filter.to.getTime() - filter.from.getTime();
      const before = new Date(filter.from.getTime() - length);
      const [current, previous, counts, journeys] = await Promise.all([
        totals(db, filter, filter.from, filter.to),
        totals(db, filter, before, filter.from),
        surfaceCounts(db, filter),
        journeyCounts(db, filter),
      ]);
      return {
        window: windowOf(filter),
        current: totalsOf(current),
        journeys: {
          total: journeys.journeys,
          listedTools: journeys.listed_tools,
          calledTool: journeys.called_tool,
          discoverBand: journeyBand(
            rate(journeys.listed_tools, journeys.journeys),
          ),
          callBand: journeyBand(rate(journeys.called_tool, journeys.journeys)),
        },
        surfaceCounts: counts,
        previous: totalsOf(previous),
        unsupportedTransport: current.unsupported_transport,
        authChallenges: current.auth_challenges,
      };
    },

    async usage(context, workspaceId, query) {
      const filter = await filterOf(context, workspaceId, query);
      const period = PERIODS[query.period];
      const rows = await usage(db, filter, period.interval);
      return {
        window: windowOf(filter),
        bucket: period.bucket,
        points: rows.map((row) => ({
          start: row.start.toISOString(),
          method: row.method,
          calls: row.calls,
          errors: row.errors,
        })),
      };
    },

    async tools(context, workspaceId, query) {
      const after = decodeTableCursor(
        'agent_tool_tools',
        TOOL_KEY,
        query.cursor,
      );
      const filter = await filterOf(context, workspaceId, query, after?.to);
      const rows = await health(db, filter, {
        ...(after === undefined ? {} : { after }),
        limit: query.limit,
      });
      return {
        window: windowOf(filter),
        nextCursor: nextOf('agent_tool_tools', rows, query.limit, filter.to),
        items: rows.slice(0, query.limit).map((row) => ({
          name: row.name,
          method: row.method,
          calls: row.calls,
          errorRate: rate(row.errors, row.calls),
          toolErrorRate: rate(row.tool_errors, row.calls),
          p50Ms: row.p50,
          p95Ms: row.p95,
          p99Ms: row.p99,
          alwaysFails: row.calls > 0 && row.errors === row.calls,
          averageResultBytes: row.average_result_bytes,
          p95ResultBytes: row.p95_result_bytes,
          averageEstimatedTokens:
            row.average_result_bytes === null
              ? null
              : row.average_result_bytes / BYTES_PER_TOKEN,
        })),
      };
    },

    async clients(context, workspaceId, query) {
      const after = decodeTableCursor(
        'agent_tool_clients',
        CLIENT_KEY,
        query.cursor,
      );
      const filter = await filterOf(context, workspaceId, query, after?.to);
      const rows = await clients(db, filter, {
        ...(after === undefined ? {} : { after }),
        limit: query.limit,
      });
      return {
        window: windowOf(filter),
        nextCursor: nextOf('agent_tool_clients', rows, query.limit, filter.to),
        items: rows.slice(0, query.limit).map((row) => ({
          clientName: row.client_name,
          clientVersion: row.client_version,
          protocol: row.protocol,
          harness: row.harness,
          clientClass: row.client_class,
          calls: row.calls,
          errorRate: rate(row.errors, row.calls),
          p95Ms: row.p95,
          unsupportedTransport: row.unsupported_transport,
          journeys: {
            total: row.journeys,
            listedTools: row.listed_tools,
            calledTool: row.called_tool,
          },
        })),
      };
    },

    async calls(context, workspaceId, query) {
      const filter = await filterOf(context, workspaceId, query);
      const cursor = decodeTimestampTextCursor(
        'agent_tool_calls',
        query.cursor,
      );
      const rows = await listCalls(db, filter, {
        ...(cursor === undefined ? {} : { cursor }),
        limit: query.limit,
      });
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => ({
          eventId: row.event_id,
          occurredAt: row.occurred_at.toISOString(),
          surface: row.surface,
          method: row.method,
          name: row.name,
          service: row.service,
          clientName: row.client_name,
          clientVersion: row.client_version,
          harness: row.harness,
          clientClass: row.client_class,
          outcome: row.outcome,
          httpStatus: row.http_status,
          jsonrpcErrorCode: row.jsonrpc_error_code,
          errorType: row.error_type,
          durationMs: row.duration_ms,
          requestBytes: bytesOf(row.request_bytes),
          responseBytes: bytesOf(row.response_bytes),
          journeyId: row.journey_id,
          hasPayload: row.has_payload,
          verified: row.verified,
        })),
        nextCursor:
          rows.length > query.limit && last !== undefined
            ? encodeTimestampTextCursor('agent_tool_calls', {
                at: last.occurred_at,
                key: last.event_id,
              })
            : null,
      };
    },

    async payload(context, workspaceId, eventId, signal) {
      const workspace = await accessContext.requireWorkspace(
        db,
        context,
        workspaceId,
      );
      const scope = { orgId: workspace.orgId, workspaceId, eventId };
      const row = await findPayload(db, scope);
      if (row === undefined) {
        // A call that captured nothing has no payload, as an unknown call has none.
        if (await callExists(db, scope)) throw recordNotFound('payload');
        throw recordNotFound('call');
      }
      const base = {
        eventId: row.event_id,
        requestTruncated: row.request_truncated,
        responseTruncated: row.response_truncated,
        verified: row.verified,
        expiresAt: row.expires_at.toISOString(),
      };
      if (row.expires_at.getTime() <= now().getTime())
        return { ...base, state: 'expired', request: null, response: null };
      const { request, response } = await payloads.read({
        objectKey: row.object_key,
        parts: {
          request: rangeOf(row.request_offset, row.request_length),
          response: rangeOf(row.response_offset, row.response_length),
        },
        ...(signal === undefined ? {} : { signal }),
      });
      return { ...base, state: 'available', request, response };
    },
  };
}
