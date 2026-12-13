import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { RawPipelineMode } from '../../ports/raw-pipeline.js';
import {
  sql,
  type ConnectorClient,
  type ConnectorToolMethod,
  type DatabaseExecutor,
} from '@agentrail/db';

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** One plugin's usage from one of its deployments' sources: what a cursor follows. */
export interface UsageUnit extends WorkspaceScope {
  readonly pluginId: string;
  readonly sourceId: string;
}

/** Where a unit's counting has read to. */
export interface UsageCursor {
  /** The last call counted, as a keyset; null until one is. */
  readonly after: { readonly receivedAt: Date; readonly id: string } | null;
  /** Every call received before this time has been counted. */
  readonly countedThrough: Date;
}

/** Rows one insert writes at most, so no statement grows with a batch. */
const ROWS_PER_INSERT = 1_000;

/**
 * Every (plugin, source) pair a deployment names, across tenants, in
 * undeleted workspaces of active organizations: the hourly job's read with
 * no tenant (agentrail/packages/db/AGENTS.md). It returns scopes only.
 */
export function usageUnits(
  db: DatabaseExecutor,
  after: UsageUnit | null,
  limit: number,
): Promise<UsageUnit[]> {
  let query = db
    .selectFrom('plugin_bindings as b')
    .innerJoin('workspaces as w', (j) =>
      j.onRef('w.org_id', '=', 'b.org_id').onRef('w.id', '=', 'b.workspace_id'),
    )
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select([
      'b.org_id as orgId',
      'b.workspace_id as workspaceId',
      'b.plugin_id as pluginId',
      'b.source_id as sourceId',
    ])
    .distinct()
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active');
  if (after !== null)
    query = query.where(
      sql<boolean>`(b.org_id, b.workspace_id, b.plugin_id, b.source_id) > (${after.orgId}::uuid, ${after.workspaceId}::uuid, ${after.pluginId}::uuid, ${after.sourceId}::uuid)`,
    );
  return query
    .orderBy('b.org_id')
    .orderBy('b.workspace_id')
    .orderBy('b.plugin_id')
    .orderBy('b.source_id')
    .limit(limit)
    .execute();
}

export async function findCursor(
  db: DatabaseExecutor,
  unit: UsageUnit,
): Promise<UsageCursor | null> {
  const row = await db
    .selectFrom('connector_usage_cursors')
    .select(['after_received_at', 'after_call_id', 'counted_through'])
    .where('org_id', '=', unit.orgId)
    .where('workspace_id', '=', unit.workspaceId)
    .where('plugin_id', '=', unit.pluginId)
    .where('source_id', '=', unit.sourceId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    after:
      row.after_received_at === null || row.after_call_id === null
        ? null
        : { receivedAt: row.after_received_at, id: row.after_call_id },
    countedThrough: row.counted_through,
  };
}

/**
 * The workspace's pipeline mode, and whether its calls may still reach
 * ClickHouse through the queue alone: in `clickhouse`, or out of it with its
 * gap open. Undefined for a workspace with no row.
 */
export async function findPipeline(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<
  { readonly mode: RawPipelineMode; readonly queueOnly: boolean } | undefined
> {
  const row = await db
    .selectFrom('workspaces')
    .select([
      pipelineStorage(db).mode().as('mode'),
      pipelineStorage(db).queueOnly().as('queueOnly'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row;
}

/** Where a page of the source's calls reads: after the keyset, in a window. */
export interface CallRange {
  readonly after: UsageCursor['after'];
  readonly floor: Date;
  readonly bound: Date;
}

function inRange(range: CallRange) {
  return sql<boolean>`received_at >= ${range.floor} and received_at < ${range.bound}
    ${
      range.after === null
        ? sql``
        : sql`and (received_at, id) > (${range.after.receivedAt}::timestamptz, ${range.after.id}::uuid)`
    }`;
}

/**
 * When the source's first call in the range that added events and is not
 * stored in ClickHouse yet, but will be (not dead-lettered), was received:
 * counting from ClickHouse stops before it. Through
 * `journey_ingest_calls_raw_unstored_idx`, which holds only such calls.
 */
export async function findFirstWaitingCall(
  db: DatabaseExecutor,
  unit: UsageUnit,
  range: CallRange,
): Promise<Date | null> {
  const row = await db
    .selectFrom('journey_ingest_calls')
    .select('received_at')
    .where('org_id', '=', unit.orgId)
    .where('workspace_id', '=', unit.workspaceId)
    .where(sql<boolean>`not ${pipelineStorage(db).stored()}`)
    .where(sql<boolean>`not ${pipelineStorage(db).deadLettered}`)
    .where('source_id', '=', unit.sourceId)
    .where('accepted', '>', 0)
    .where(inRange(range))
    .orderBy('received_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
  return row?.received_at ?? null;
}

/**
 * The source's dead-lettered calls in the range that added events, up to
 * `through` where given: never stored, so never counted. Through
 * `journey_ingest_calls_raw_dead_lettered_idx`.
 */
export async function findDeadLetteredCalls(
  db: DatabaseExecutor,
  unit: UsageUnit,
  range: CallRange & {
    readonly through: { readonly receivedAt: Date; readonly id: string } | null;
  },
): Promise<string[]> {
  let query = db
    .selectFrom('journey_ingest_calls')
    .select('id')
    .where('org_id', '=', unit.orgId)
    .where('workspace_id', '=', unit.workspaceId)
    .where(sql<boolean>`not ${pipelineStorage(db).stored()}`)
    .where(pipelineStorage(db).deadLettered)
    .where('source_id', '=', unit.sourceId)
    .where('accepted', '>', 0)
    .where(inRange(range));
  if (range.through !== null)
    query = query.where(
      sql<boolean>`(received_at, id) <= (${range.through.receivedAt}::timestamptz, ${range.through.id}::uuid)`,
    );
  const rows = await query.orderBy('received_at').orderBy('id').execute();
  return rows.map((row) => row.id);
}

/**
 * Moves the cursor from exactly `from` to `to`, or creates it when `from`
 * is null. False when another run moved it first: the caller then adds
 * nothing, so a re-run never counts a call twice.
 */
export async function moveCursor(
  db: DatabaseExecutor,
  unit: UsageUnit,
  from: UsageCursor | null,
  to: UsageCursor,
): Promise<boolean> {
  const values = {
    after_received_at: to.after?.receivedAt ?? null,
    after_call_id: to.after?.id ?? null,
    counted_through: to.countedThrough,
  };
  if (from === null) {
    const created = await db
      .insertInto('connector_usage_cursors')
      .values({
        org_id: unit.orgId,
        workspace_id: unit.workspaceId,
        plugin_id: unit.pluginId,
        source_id: unit.sourceId,
        ...values,
      })
      .onConflict((c) =>
        c
          .columns(['org_id', 'workspace_id', 'plugin_id', 'source_id'])
          .doNothing(),
      )
      .returning('plugin_id')
      .executeTakeFirst();
    return created !== undefined;
  }
  const moved = await db
    .updateTable('connector_usage_cursors')
    .set(values)
    .where('org_id', '=', unit.orgId)
    .where('workspace_id', '=', unit.workspaceId)
    .where('plugin_id', '=', unit.pluginId)
    .where('source_id', '=', unit.sourceId)
    .where('counted_through', '=', from.countedThrough)
    .where(
      sql<boolean>`after_received_at is not distinct from ${from.after?.receivedAt ?? null}::timestamptz`,
    )
    .where(
      sql<boolean>`after_call_id is not distinct from ${from.after?.id ?? null}::uuid`,
    )
    .returning('plugin_id')
    .executeTakeFirst();
  return moved !== undefined;
}

export interface DayCount {
  readonly day: string;
  readonly client: ConnectorClient;
  readonly calls: number;
}

export async function addCalls(
  db: DatabaseExecutor,
  plugin: WorkspaceScope & { readonly pluginId: string },
  counts: readonly DayCount[],
): Promise<void> {
  for (let index = 0; index < counts.length; index += ROWS_PER_INSERT) {
    // eslint-disable-next-line no-await-in-loop -- bounded statements on one transaction's connection
    await db
      .insertInto('connector_usage_days')
      .values(
        counts.slice(index, index + ROWS_PER_INSERT).map((count) => ({
          org_id: plugin.orgId,
          workspace_id: plugin.workspaceId,
          plugin_id: plugin.pluginId,
          day: count.day,
          client: count.client,
          calls: count.calls,
        })),
      )
      .onConflict((c) =>
        c
          .columns(['org_id', 'workspace_id', 'plugin_id', 'day', 'client'])
          .doUpdateSet({
            calls: sql`connector_usage_days.calls + excluded.calls`,
          }),
      )
      .execute();
  }
}

export interface ToolDayCount {
  readonly day: string;
  readonly client: ConnectorClient;
  readonly method: ConnectorToolMethod;
  readonly name: string;
  readonly calls: number;
  readonly answered: number;
  readonly toolErrors: number;
  readonly failures: number;
}

export async function addToolCalls(
  db: DatabaseExecutor,
  plugin: WorkspaceScope & { readonly pluginId: string },
  counts: readonly ToolDayCount[],
): Promise<void> {
  for (let index = 0; index < counts.length; index += ROWS_PER_INSERT) {
    // eslint-disable-next-line no-await-in-loop -- bounded statements on one transaction's connection
    await db
      .insertInto('connector_tool_days')
      .values(
        counts.slice(index, index + ROWS_PER_INSERT).map((count) => ({
          org_id: plugin.orgId,
          workspace_id: plugin.workspaceId,
          plugin_id: plugin.pluginId,
          day: count.day,
          client: count.client,
          method: count.method,
          name: count.name,
          calls: count.calls,
          answered: count.answered,
          tool_errors: count.toolErrors,
          failures: count.failures,
        })),
      )
      .onConflict((c) =>
        c
          .columns([
            'org_id',
            'workspace_id',
            'plugin_id',
            'day',
            'client',
            'method',
            'name',
          ])
          .doUpdateSet({
            calls: sql`connector_tool_days.calls + excluded.calls`,
            answered: sql`connector_tool_days.answered + excluded.answered`,
            tool_errors: sql`connector_tool_days.tool_errors + excluded.tool_errors`,
            failures: sql`connector_tool_days.failures + excluded.failures`,
          }),
      )
      .execute();
  }
}

export interface AccountSeen {
  readonly client: ConnectorClient;
  readonly account: string;
  readonly firstDay: string;
  readonly lastDay: string;
}

export async function addAccounts(
  db: DatabaseExecutor,
  plugin: WorkspaceScope & { readonly pluginId: string },
  accounts: readonly AccountSeen[],
): Promise<void> {
  for (let index = 0; index < accounts.length; index += ROWS_PER_INSERT) {
    // eslint-disable-next-line no-await-in-loop -- bounded statements on one transaction's connection
    await db
      .insertInto('connector_accounts')
      .values(
        accounts.slice(index, index + ROWS_PER_INSERT).map((seen) => ({
          org_id: plugin.orgId,
          workspace_id: plugin.workspaceId,
          plugin_id: plugin.pluginId,
          client: seen.client,
          account: seen.account,
          first_seen_day: seen.firstDay,
          last_seen_day: seen.lastDay,
        })),
      )
      .onConflict((c) =>
        c
          .columns(['org_id', 'workspace_id', 'plugin_id', 'client', 'account'])
          .doUpdateSet({
            first_seen_day: sql`least(connector_accounts.first_seen_day, excluded.first_seen_day)`,
            last_seen_day: sql`greatest(connector_accounts.last_seen_day, excluded.last_seen_day)`,
          }),
      )
      .execute();
  }
}

type PluginScope = WorkspaceScope & { readonly pluginId: string };

export function pluginExists(db: DatabaseExecutor, plugin: PluginScope) {
  return db
    .selectFrom('plugins')
    .select('id')
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('id', '=', plugin.pluginId)
    .executeTakeFirst();
}

/** A `YYYY-MM-DD` UTC day as a date operand: the driver would read it as local time. */
function dayValue(day: string) {
  return sql<Date>`${day}::date`;
}

/** A window of UTC days, both ends included. */
interface DayWindow {
  readonly from: string;
  readonly to: string;
}

/** Calls per UTC day and client in the window. */
export async function callDays(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
) {
  const rows = await db
    .selectFrom('connector_usage_days')
    .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day'))
    .select(['client', 'calls'])
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('plugin_id', '=', plugin.pluginId)
    .where('day', '>=', dayValue(window.from))
    .where('day', '<=', dayValue(window.to))
    .execute();
  return rows.map((row) => ({ ...row, calls: Number(row.calls) }));
}

/** New accounts per UTC day and client in the window, by the day each was first seen with it. */
export async function newAccountDays(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
) {
  const rows = await db
    .selectFrom('connector_accounts')
    .select(sql<string>`to_char(first_seen_day, 'YYYY-MM-DD')`.as('day'))
    .select('client')
    .select((eb) => eb.fn.countAll<string>().as('accounts'))
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('plugin_id', '=', plugin.pluginId)
    .where('last_seen_day', '>=', dayValue(window.from))
    .where('first_seen_day', '>=', dayValue(window.from))
    .where('first_seen_day', '<=', dayValue(window.to))
    .groupBy(['first_seen_day', 'client'])
    .execute();
  return rows.map((row) => ({ ...row, accounts: Number(row.accounts) }));
}

/**
 * Accounts seen in the window, per client, and new ones (first seen in it).
 * Ingest takes events dated up to a day ahead, so an account first seen
 * after the window's last day is left out, as the days leave out its calls.
 */
export async function accountsByClient(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
) {
  const rows = await db
    .selectFrom('connector_accounts')
    .select('client')
    .select((eb) => eb.fn.countAll<string>().as('accounts'))
    .select(
      sql<string>`count(*) filter (where first_seen_day >= ${window.from}::date)`.as(
        'new_accounts',
      ),
    )
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('plugin_id', '=', plugin.pluginId)
    .where('last_seen_day', '>=', dayValue(window.from))
    .where('first_seen_day', '<=', dayValue(window.to))
    .groupBy('client')
    .execute();
  return rows.map((row) => ({
    client: row.client,
    accounts: Number(row.accounts),
    newAccounts: Number(row.new_accounts),
  }));
}

/**
 * Distinct accounts seen in the window across clients, and those whose
 * first sighting with any client is in it. One first seen after the
 * window's last day is left out, as in `accountsByClient`.
 */
export async function distinctAccounts(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
) {
  // An account's first sighting is its earliest on any client, including
  // one it has not used since the window began, so all its rows are grouped.
  const seen = db
    .selectFrom('connector_accounts as a')
    .select('a.account')
    .select(sql<string>`min(a.first_seen_day)`.as('first_seen'))
    .where('a.org_id', '=', plugin.orgId)
    .where('a.workspace_id', '=', plugin.workspaceId)
    .where('a.plugin_id', '=', plugin.pluginId)
    .groupBy('a.account')
    .having(sql<boolean>`max(a.last_seen_day) >= ${window.from}::date`)
    .having(sql<boolean>`min(a.first_seen_day) <= ${window.to}::date`)
    .as('seen');
  const row = await db
    .selectFrom(seen)
    .select(sql<string>`count(*)`.as('accounts'))
    .select(
      sql<string>`count(*) filter (where first_seen >= ${window.from}::date)`.as(
        'new_accounts',
      ),
    )
    .executeTakeFirstOrThrow();
  return {
    accounts: Number(row.accounts),
    newAccounts: Number(row.new_accounts),
  };
}

/** Where a page of tools starts: after this tool, in calls-most-first order. */
export interface ToolKey {
  readonly calls: number;
  readonly method: ConnectorToolMethod;
  readonly name: string;
}

/**
 * A page of the window's tools, resources and prompts, all clients summed:
 * most calls first, then by method (the enum's order) and name, after
 * `after`. Names come from what sources sent, so the list is paged however
 * many there are; the per-client rows stay in storage.
 */
export async function toolPage(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
  after: ToolKey | null,
  limit: number,
) {
  let query = db
    .selectFrom('connector_tool_days')
    .select(['method', 'name'])
    .select((eb) => eb.fn.sum<string>('calls').as('calls'))
    .select((eb) => eb.fn.sum<string>('answered').as('answered'))
    .select((eb) => eb.fn.sum<string>('tool_errors').as('tool_errors'))
    .select((eb) => eb.fn.sum<string>('failures').as('failures'))
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('plugin_id', '=', plugin.pluginId)
    .where('day', '>=', dayValue(window.from))
    .where('day', '<=', dayValue(window.to))
    .groupBy(['method', 'name']);
  if (after !== null)
    query = query.having(
      sql<boolean>`(sum(calls) < ${after.calls}::bigint or (sum(calls) = ${after.calls}::bigint and (method, name) > (${after.method}::connector_tool_method, ${after.name}::text)))`,
    );
  const rows = await query
    .orderBy(sql`sum(calls)`, 'desc')
    .orderBy('method')
    .orderBy('name')
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    method: row.method,
    name: row.name,
    calls: Number(row.calls),
    answered: Number(row.answered),
    toolErrors: Number(row.tool_errors),
    failures: Number(row.failures),
  }));
}

/** Calls in the window that named a tool, resource or prompt. */
export async function namedToolCalls(
  db: DatabaseExecutor,
  plugin: PluginScope,
  window: DayWindow,
): Promise<number> {
  const row = await db
    .selectFrom('connector_tool_days')
    .select(sql<string>`coalesce(sum(calls), 0)`.as('calls'))
    .where('org_id', '=', plugin.orgId)
    .where('workspace_id', '=', plugin.workspaceId)
    .where('plugin_id', '=', plugin.pluginId)
    .where('day', '>=', dayValue(window.from))
    .where('day', '<=', dayValue(window.to))
    .executeTakeFirstOrThrow();
  return Number(row.calls);
}

/**
 * When every source the plugin's deployments name was counted through:
 * the earliest of their cursors, null while any has none yet or the plugin
 * has no deployment.
 */
export async function countedThrough(
  db: DatabaseExecutor,
  plugin: PluginScope,
): Promise<Date | null> {
  const row = await db
    .selectFrom('plugin_bindings as b')
    .leftJoin('connector_usage_cursors as c', (j) =>
      j
        .onRef('c.org_id', '=', 'b.org_id')
        .onRef('c.workspace_id', '=', 'b.workspace_id')
        .onRef('c.plugin_id', '=', 'b.plugin_id')
        .onRef('c.source_id', '=', 'b.source_id'),
    )
    .select(sql<Date | null>`min(c.counted_through)`.as('through'))
    .select(sql<boolean>`bool_or(c.counted_through is null)`.as('uncounted'))
    .where('b.org_id', '=', plugin.orgId)
    .where('b.workspace_id', '=', plugin.workspaceId)
    .where('b.plugin_id', '=', plugin.pluginId)
    .executeTakeFirstOrThrow();
  return row.uncounted || row.through === null ? null : row.through;
}
