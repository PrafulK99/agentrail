import type { AgentToolOutcome, AgentToolSurface } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql, type RawBuilder } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';

import type { TimestampTextCursor } from '../../domain/keyset-cursor.js';
import type { AgentToolCallRow } from './capture.js';
import type { TableCursor } from './cursor.js';

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** One statement's rows: few enough to stay well under PostgreSQL's parameters. */
const ROWS_PER_INSERT = 1_000;

/** A period of one surface's calls, with the view's filters. */
export interface CallFilter extends WorkspaceScope {
  readonly surface: AgentToolSurface;
  readonly from: Date;
  readonly to: Date;
  readonly service?: string;
  readonly client?: string;
  readonly tool?: string;
  readonly includeScanners: boolean;
  readonly outcome?: AgentToolOutcome;
}

/** Outcomes that are no call of their own: protocol housekeeping and sign-in. */
const NOT_CALLS = sql`('unsupported_transport', 'auth_challenge')`;

/**
 * Adds the rows whose events the workspace holds no row for yet: a resent
 * event keeps the row its first delivery made.
 */
export async function insertCalls(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly sourceId: string;
    readonly callId: string;
    readonly rows: readonly AgentToolCallRow[];
  },
): Promise<void> {
  // In event id order, as events are, so two calls never deadlock.
  const rows = [...input.rows].sort((a, b) =>
    a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0,
  );
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    // One transaction's connection runs one statement at a time.
    // eslint-disable-next-line no-await-in-loop
    await executor
      .insertInto('agent_tool_calls')
      .values(
        rows.slice(at, at + ROWS_PER_INSERT).map((row) => ({
          org_id: input.orgId,
          workspace_id: input.workspaceId,
          event_id: row.eventId,
          source_id: input.sourceId,
          call_id: input.callId,
          surface: row.surface,
          occurred_at: row.occurredAt,
          duration_ms: row.durationMs,
          method: row.method,
          name: row.name,
          service: row.service,
          client_name: row.clientName,
          client_version: row.clientVersion,
          protocol: row.protocol,
          user_agent: row.userAgent,
          client_class: row.clientClass,
          harness: row.harness,
          classifier_version: row.classifierVersion,
          session_id: row.sessionId,
          outcome: row.outcome,
          http_status: row.httpStatus,
          jsonrpc_error_code: row.jsonrpcErrorCode,
          error_type: row.errorType,
          request_bytes: row.requestBytes,
          response_bytes: row.responseBytes,
          trace_id: row.traceId,
          span_id: row.spanId,
          verified: row.verified,
        })),
      )
      .onConflict((conflict) =>
        conflict.columns(['org_id', 'workspace_id', 'event_id']).doNothing(),
      )
      .execute();
  }
}

export interface PayloadRow {
  readonly eventId: string;
  readonly objectKey: string;
  readonly request: { readonly offset: number; readonly length: number } | null;
  readonly response: {
    readonly offset: number;
    readonly length: number;
  } | null;
  readonly requestTruncated: boolean;
  readonly responseTruncated: boolean;
  readonly expiresAt: Date;
}

/**
 * Adds where each payload sits, for calls that have a row: a payload of a
 * step that makes no call is not kept. A resent payload keeps the first.
 */
export async function insertPayloads(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly rows: readonly PayloadRow[] },
): Promise<number> {
  if (input.rows.length === 0) return 0;
  const held = new Set(
    (
      await executor
        .selectFrom('agent_tool_calls')
        .select('event_id')
        .where('org_id', '=', input.orgId)
        .where('workspace_id', '=', input.workspaceId)
        .where(
          'event_id',
          'in',
          input.rows.map((row) => row.eventId),
        )
        .execute()
    ).map((row) => row.event_id),
  );
  const rows = input.rows
    .filter((row) => held.has(row.eventId))
    .sort((a, b) =>
      a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0,
    );
  let added = 0;
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    // One transaction's connection runs one statement at a time.
    // eslint-disable-next-line no-await-in-loop
    const inserted = await executor
      .insertInto('agent_tool_payloads')
      .values(
        rows.slice(at, at + ROWS_PER_INSERT).map((row) => ({
          org_id: input.orgId,
          workspace_id: input.workspaceId,
          event_id: row.eventId,
          object_key: row.objectKey,
          request_offset: row.request?.offset ?? null,
          request_length: row.request?.length ?? null,
          response_offset: row.response?.offset ?? null,
          response_length: row.response?.length ?? null,
          request_truncated: row.requestTruncated,
          response_truncated: row.responseTruncated,
          expires_at: row.expiresAt,
        })),
      )
      .onConflict((conflict) =>
        conflict.columns(['org_id', 'workspace_id', 'event_id']).doNothing(),
      )
      .returning('event_id')
      .execute();
    added += inserted.length;
  }
  return added;
}

/** The filter's predicate over `agent_tool_calls` aliased `c`. */
function where(
  filter: CallFilter,
  from: Date,
  to: Date,
  includeSurface = true,
): RawBuilder<unknown> {
  return sql`c.org_id = ${filter.orgId}
    and c.workspace_id = ${filter.workspaceId}
    ${includeSurface ? sql`and c.surface = ${filter.surface}` : sql``}
    and c.occurred_at >= ${from} and c.occurred_at < ${to}
    ${filter.service === undefined ? sql`` : sql`and c.service = ${filter.service}`}
    ${filter.client === undefined ? sql`` : sql`and c.client_name = ${filter.client}`}
    ${filter.tool === undefined ? sql`` : sql`and c.name = ${filter.tool}`}
    ${filter.includeScanners ? sql`` : sql`and c.client_class not in ('scanner', 'internal')`}
    ${filter.outcome === undefined ? sql`` : sql`and c.outcome = ${filter.outcome}`}`;
}

export interface TotalsRow {
  readonly calls: number;
  readonly errors: number;
  readonly tool_errors: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly active_clients: number;
  readonly response_bytes: string | null;
  readonly unsupported_transport: number;
  readonly auth_challenges: number;
}

const JOURNEY_COUNTS = sql`
      count(distinct coalesce(m.journey_id, c.settled_journey_id))
        filter (where c.outcome not in ${NOT_CALLS})::int as journeys,
      count(distinct coalesce(m.journey_id, c.settled_journey_id))
        filter (where c.outcome not in ${NOT_CALLS}
          and c.method = 'tools/list')::int
        as listed_tools,
      count(distinct coalesce(m.journey_id, c.settled_journey_id))
        filter (where c.outcome not in ${NOT_CALLS}
          and c.method in ('tools/call', 'execute'))::int
        as called_tool
`;

function journeyMembership(filter: CallFilter) {
  return sql`
    left join linked_journey_members m
      on m.org_id = ${filter.orgId}
      and m.workspace_id = ${filter.workspaceId}
      and m.event_id = c.event_id
  `;
}

type JourneyCounts = {
  readonly journeys: number;
  readonly listed_tools: number;
  readonly called_tool: number;
};

export async function journeyCounts(
  executor: DatabaseExecutor,
  filter: CallFilter,
): Promise<JourneyCounts> {
  const {
    rows: [row],
  } = await sql<JourneyCounts>`
    select ${JOURNEY_COUNTS}
    from agent_tool_calls c
    ${journeyMembership(filter)}
    where ${where(filter, filter.from, filter.to)}
  `.execute(executor);
  if (row === undefined)
    throw new InvariantViolationError(
      'Journey counts returned no aggregate row',
    );
  return row;
}

/** One period's headline numbers. */
export async function totals(
  executor: DatabaseExecutor,
  filter: CallFilter,
  from: Date,
  to: Date,
): Promise<TotalsRow> {
  const { rows } = await sql<TotalsRow>`
    select
      count(*) filter (where c.outcome not in ${NOT_CALLS})::int as calls,
      count(*) filter (where c.outcome = 'error')::int as errors,
      count(*) filter (where c.outcome = 'tool_error')::int as tool_errors,
      percentile_cont(0.5) within group (order by c.duration_ms)
        filter (where c.outcome not in ${NOT_CALLS}) as p50,
      percentile_cont(0.95) within group (order by c.duration_ms)
        filter (where c.outcome not in ${NOT_CALLS}) as p95,
      percentile_cont(0.99) within group (order by c.duration_ms)
        filter (where c.outcome not in ${NOT_CALLS}) as p99,
      count(distinct coalesce(c.client_name, c.user_agent))
        filter (where c.outcome not in ${NOT_CALLS})::int as active_clients,
      sum(c.response_bytes) filter (where c.outcome not in ${NOT_CALLS})::text
        as response_bytes,
      count(*) filter (where c.outcome = 'unsupported_transport')::int
        as unsupported_transport,
      count(*) filter (where c.outcome = 'auth_challenge')::int
        as auth_challenges
    from agent_tool_calls c
    where ${where(filter, from, to)}
  `.execute(executor);
  const [row] = rows;
  if (row === undefined)
    throw new InvariantViolationError(
      'An aggregate over agent_tool_calls returned no row',
    );
  return row;
}

/** Call counts for every surface under the summary's remaining filters. */
export async function surfaceCounts(
  executor: DatabaseExecutor,
  filter: CallFilter,
): Promise<Record<AgentToolSurface, number>> {
  const { rows } = await sql<{ surface: AgentToolSurface; calls: number }>`
    select c.surface, count(*)::int as calls
    from agent_tool_calls c
    where ${where(filter, filter.from, filter.to, false)} and c.outcome not in ${NOT_CALLS}
    group by c.surface
  `.execute(executor);
  const counts: Record<AgentToolSurface, number> = {
    mcp: 0,
    webmcp: 0,
    cli: 0,
    api: 0,
  };
  for (const row of rows) counts[row.surface] = row.calls;
  return counts;
}

export interface UsageRow {
  readonly start: Date;
  readonly method: string;
  readonly calls: number;
  readonly errors: number;
}

/** Calls and errors per method in each bucket of the period. */
export async function usage(
  executor: DatabaseExecutor,
  filter: CallFilter,
  bucket: '1 hour' | '6 hours' | '1 day',
): Promise<UsageRow[]> {
  const { rows } = await sql<UsageRow>`
    select
      date_bin(${sql.raw(`interval '${bucket}'`)}, c.occurred_at,
        timestamptz '2000-01-01 00:00:00+00') as start,
      c.method,
      count(*) filter (where c.outcome not in ${NOT_CALLS})::int as calls,
      count(*) filter (where c.outcome = 'error')::int
        as errors
    from agent_tool_calls c
    where ${where(filter, filter.from, filter.to)}
    group by 1, 2
    having count(*) filter (where c.outcome not in ${NOT_CALLS}) > 0
    order by 1, 2
  `.execute(executor);
  return rows;
}

export interface HealthRow {
  readonly sort_key: string[];
  readonly name: string | null;
  readonly method: string;
  readonly calls: number;
  readonly errors: number;
  readonly tool_errors: number;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly average_result_bytes: number | null;
  readonly p95_result_bytes: number | null;
}

/** Each tool's (or CLI route's) health in the period, busiest first. */
/** A page of a busiest-first table: after the cursor, at most `limit` + 1 rows. */
export interface TablePage {
  readonly after?: TableCursor;
  readonly limit: number;
}

/**
 * How much of each grouping text a table's sort key carries. Ingest takes
 * names and client fields of up to 4,096 characters, and the whole key goes
 * into the page's cursor, which must stay inside a cursor's length; the
 * key's last part, a digest of the whole grouping, keeps two rows that share
 * a beginning apart and in one order.
 */
const KEY_PREFIX = 64;
const CLIENT_KEY_PREFIX = 32;

/**
 * The rows after a table cursor: fewer calls, or as many and later in the
 * key, compared as the table orders them (`sort_key`, text, nulls as '').
 */
function afterRow(after: TableCursor | undefined): RawBuilder<unknown> {
  if (after === undefined) return sql`true`;
  const key = sql.join(after.key.map((part) => sql`${part}`));
  return sql`(g.calls < ${after.calls}
    or (g.calls = ${after.calls} and g.sort_key > array[${key}]::text[]))`;
}

export async function health(
  executor: DatabaseExecutor,
  filter: CallFilter,
  page: TablePage,
): Promise<HealthRow[]> {
  const { rows } = await sql<HealthRow>`
    with g as (select
      array[
        left(coalesce(c.name, ''), ${sql.lit(KEY_PREFIX)}),
        c.method,
        md5(row(c.name, c.method)::text)
      ]::text[] as sort_key,
      c.name,
      c.method,
      count(*)::int as calls,
      count(*) filter (where c.outcome = 'error')::int as errors,
      count(*) filter (where c.outcome = 'tool_error')::int as tool_errors,
      percentile_cont(0.5) within group (order by c.duration_ms) as p50,
      percentile_cont(0.95) within group (order by c.duration_ms) as p95,
      percentile_cont(0.99) within group (order by c.duration_ms) as p99,
      avg(c.response_bytes)::float8 as average_result_bytes,
      percentile_cont(0.95) within group (order by c.response_bytes)
        as p95_result_bytes
    from agent_tool_calls c
    where ${where(filter, filter.from, filter.to)}
      and c.outcome not in ${NOT_CALLS}
    group by c.name, c.method)
    select * from g
    where ${afterRow(page.after)}
    order by g.calls desc, g.sort_key
    limit ${page.limit + 1}
  `.execute(executor);
  return rows;
}

export interface ClientRow {
  readonly sort_key: string[];
  readonly client_name: string | null;
  readonly client_version: string | null;
  readonly protocol: string | null;
  readonly harness: string | null;
  readonly client_class: 'agent' | 'cli' | 'scanner' | 'internal';
  readonly calls: number;
  readonly errors: number;
  readonly p95: number | null;
  readonly unsupported_transport: number;
  readonly journeys: number;
  readonly listed_tools: number;
  readonly called_tool: number;
}

/**
 * A column's value on the latest of a group's calls that carried one: the
 * greatest (time, value) pair, its time as fixed-width text so pairs order
 * by time. One pass and no array of the group's rows, as an ordered
 * `array_agg` would hold.
 */
function latest(column: RawBuilder<unknown>): RawBuilder<unknown> {
  return sql`(max(array[
      to_char(c.occurred_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US'),
      ${column}
    ]) filter (where ${column} is not null))[2]`;
}

/**
 * Each client's calls in the period, and the journeys of those calls: those that listed
 * tools and those that called one, by the journey its steps were linked
 * into, which every protocol has, where a session id is not. A client is its
 * name, harness and class: the API's recorder learns a client's version and
 * protocol only from its initialize, so they would split one connected app
 * in two. Each row shows the latest version and protocol its calls carried.
 *
 * Pruned settled journeys keep their id on `agent_tool_calls.settled_journey_id`
 * (stamped atomically when `pruneSettledHotWindow` deletes the PG row), while
 * hot `linked_journey_members` still takes precedence if a journey is reopened.
 */
export async function clients(
  executor: DatabaseExecutor,
  filter: CallFilter,
  page: TablePage,
): Promise<ClientRow[]> {
  const { rows } = await sql<ClientRow>`
    with filtered_calls as materialized (
      select c.event_id, c.client_name, c.client_version,
        c.protocol, c.harness, c.client_class, c.outcome, c.duration_ms,
        c.method, c.occurred_at, c.settled_journey_id
      from agent_tool_calls c
      where ${where(filter, filter.from, filter.to)}
    ), g as (select
      array[
        left(coalesce(c.client_name, ''), ${sql.lit(CLIENT_KEY_PREFIX)}),
        left(coalesce(c.harness, ''), ${sql.lit(CLIENT_KEY_PREFIX)}),
        c.client_class::text,
        md5(row(c.client_name, c.harness, c.client_class)::text)
      ]::text[] as sort_key,
      c.client_name,
      ${latest(sql`c.client_version`)} as client_version,
      ${latest(sql`c.protocol`)} as protocol,
      c.harness,
      c.client_class,
      count(*) filter (where c.outcome not in ${NOT_CALLS})::int as calls,
      count(*) filter (where c.outcome = 'error')::int
        as errors,
      percentile_cont(0.95) within group (order by c.duration_ms)
        filter (where c.outcome not in ${NOT_CALLS}) as p95,
      count(*) filter (where c.outcome = 'unsupported_transport')::int
        as unsupported_transport,
      -- Journeys are counted over the same calls as calls: a request the
      -- server refused before reading it is not a call, and its journey is
      -- not one of the client's journeys.
      ${JOURNEY_COUNTS}
    from filtered_calls c
    ${journeyMembership(filter)}
    group by c.client_name, c.harness, c.client_class)
    select * from g
    where ${afterRow(page.after)}
    order by g.calls desc, g.sort_key
    limit ${page.limit + 1}
  `.execute(executor);
  return rows;
}

export interface CallListRow {
  readonly event_id: string;
  readonly occurred_at: Date;
  readonly surface: AgentToolSurface;
  readonly method: string;
  readonly name: string | null;
  readonly service: string | null;
  readonly client_name: string | null;
  readonly client_version: string | null;
  readonly harness: string | null;
  readonly client_class: 'agent' | 'cli' | 'scanner' | 'internal';
  readonly outcome: AgentToolOutcome;
  readonly http_status: number | null;
  readonly jsonrpc_error_code: number | null;
  readonly error_type: string | null;
  readonly duration_ms: number;
  readonly request_bytes: string | null;
  readonly response_bytes: string | null;
  readonly journey_id: string | null;
  readonly has_payload: boolean;
  readonly verified: boolean;
}

/** The period's calls, newest first, after the cursor. */
export async function listCalls(
  executor: DatabaseExecutor,
  filter: CallFilter,
  page: { readonly cursor?: TimestampTextCursor; readonly limit: number },
): Promise<CallListRow[]> {
  const after =
    page.cursor === undefined
      ? sql``
      : sql`and (c.occurred_at, c.event_id) < (${page.cursor.at}, ${page.cursor.key})`;
  const { rows } = await sql<CallListRow>`
    select
      c.event_id, c.occurred_at, c.surface, c.method, c.name, c.service,
      c.client_name, c.client_version, c.harness, c.client_class, c.outcome,
      c.http_status, c.jsonrpc_error_code, c.error_type, c.duration_ms,
      c.request_bytes::text as request_bytes,
      c.response_bytes::text as response_bytes,
      coalesce(m.journey_id, c.settled_journey_id) as journey_id,
      (p.event_id is not null) as has_payload,
      c.verified
    from agent_tool_calls c
    left join linked_journey_members m
      on m.org_id = c.org_id
      and m.workspace_id = c.workspace_id
      and m.event_id = c.event_id
    left join agent_tool_payloads p
      on p.org_id = c.org_id
      and p.workspace_id = c.workspace_id
      and p.event_id = c.event_id
    where ${where(filter, filter.from, filter.to)} ${after}
    order by c.occurred_at desc, c.event_id desc
    limit ${page.limit + 1}
  `.execute(executor);
  return rows;
}

/** Where a call's payload sits, with whether what sent it was verified. */
export function findPayload(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventId: string },
) {
  return executor
    .selectFrom('agent_tool_payloads as p')
    .innerJoin('agent_tool_calls as c', (join) =>
      join
        .onRef('c.org_id', '=', 'p.org_id')
        .onRef('c.workspace_id', '=', 'p.workspace_id')
        .onRef('c.event_id', '=', 'p.event_id'),
    )
    .select([
      'p.event_id',
      'p.object_key',
      'p.request_offset',
      'p.request_length',
      'p.response_offset',
      'p.response_length',
      'p.request_truncated',
      'p.response_truncated',
      'p.expires_at',
      'c.verified',
    ])
    .where('p.org_id', '=', input.orgId)
    .where('p.workspace_id', '=', input.workspaceId)
    .where('p.event_id', '=', input.eventId)
    .executeTakeFirst();
}

/** Whether the workspace holds a call row for this event. */
export async function callExists(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventId: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('agent_tool_calls')
    .select('event_id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', input.eventId)
    .executeTakeFirst();
  return row !== undefined;
}
