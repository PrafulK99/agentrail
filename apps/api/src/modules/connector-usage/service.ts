import {
  CONNECTOR_CLIENTS,
  connectorToolMethodSchema,
  type ConnectorClient,
  type ConnectorToolMethod,
  type ConnectorToolPage,
  type ConnectorToolPageQuery,
  type ConnectorUsage,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  sdkMcpCallOf,
  sdkMcpOutcomeOf,
  type SdkMcpOutcome,
} from '../../domain/sdk-mcp-span.js';
import {
  decodeOrderedKeysCursor,
  encodeOrderedKeysCursor,
  invalidCursor,
} from '../../domain/keyset-cursor.js';
import { ConfigurationError } from '../../errors/configuration-error.js';
import { recordNotFound } from '../../errors/index.js';
import { accountOf, connectorClientOf } from './clients.js';
import * as repository from './repository.js';
import {
  rawStoreFor,
  type RawStoreReader,
} from '../../adapters/raw-store/index.js';
import type { QueueBacklogProbe } from '../../ports/queue-backlog-probe.js';
import {
  readsClickHouse,
  type McpEventRow,
  type SourceCallRow,
} from '../../ports/raw-event-store.js';
import { queueSettledAt } from '../journey-linking/settlement.js';
import { storedToolName } from '../../domain/tool-names.js';
import type {
  AccountSeen,
  DayCount,
  ToolDayCount,
  ToolKey,
  UsageCursor,
  UsageUnit,
} from './repository.js';

export type { UsageUnit } from './repository.js';

const DAY_MS = 86_400_000;

/** The days a plugin's page shows: today and the 29 UTC days before it. */
const WINDOW_DAYS = 30;

/**
 * How far back a unit's first count reads ingest calls. Ingest accepts an
 * event that started up to 30 days before it was received, so no call
 * received earlier holds a request inside the window.
 */
const BACKFILL_MS = WINDOW_DAYS * DAY_MS;

/** Calls one batch reads at most: the linker's page. */
const CALLS_PER_BATCH = 1_000;

/**
 * Events one batch counts at most, by the calls' own accepted counts. A
 * batch always takes its first call, however large, so it always advances.
 */
const EVENTS_PER_BATCH = 10_000;

/** A UTC day, as `YYYY-MM-DD`. */
function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** One batch's counts, read outside any transaction, and the cursor it read from. */
export interface UsagePlan {
  readonly unit: UsageUnit;
  readonly from: UsageCursor | null;
  /** Null when the very first call is still queued and no cursor can move. */
  readonly to: UsageCursor | null;
  readonly calls: readonly DayCount[];
  readonly tools: readonly ToolDayCount[];
  readonly accounts: readonly AccountSeen[];
  /** Whether this rollup should stop at the bound or a call still queued. */
  readonly drained: boolean;
}

export type UsageCommit =
  | { readonly kind: 'counted'; readonly drained: boolean }
  /** Another run moved the cursor first; this batch added nothing. */
  | { readonly kind: 'moved' }
  /** The workspace was deleted or its organization ended; nothing is counted. */
  | { readonly kind: 'gone' };

type McpEvent = McpEventRow;

/**
 * What an MCP request called and how it ended, from whichever source said
 * so: a recording of the request names a `tools/call`'s tool, and whether its
 * result failed once it read the answer (null before); a server SDK's span
 * names any call and always says how it ended, so it comes first where a step
 * has both. Null when the request names nothing, which the page counts as an
 * unknown tool.
 */
function toolCallOf(event: McpEvent): {
  method: ConnectorToolMethod;
  name: string;
  outcome: SdkMcpOutcome | null;
} | null {
  // A server SDK's span says how its call ended, and an SDK that sends the
  // request's facts names its tool on the step too: the span comes first.
  if (event.span_name !== null && event.span_status !== null) {
    const call = sdkMcpCallOf({
      name: event.span_name,
      status: event.span_status,
    });
    if (call !== null)
      return {
        method: call.method,
        name: storedToolName(call.name),
        outcome: sdkMcpOutcomeOf({
          status: event.span_status,
          errorType: event.span_error_type,
        }),
      };
  }
  if (event.http_tool !== null && event.http_tool !== '')
    return {
      method: 'tools/call',
      name: storedToolName(event.http_tool),
      outcome:
        event.content_is_error === null
          ? null
          : event.content_is_error
            ? 'tool_error'
            : 'answered',
    };
  return null;
}

/** Rows in key order, so two rollups of one plugin lock them in one order. */
function inKeyOrder<Row>(rows: ReadonlyMap<string, Row>): Row[] {
  return [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, row]) => row);
}

/** The batch after the cursor: counts by UTC start day, client and tool, and the accounts seen. */
function tally(
  events: readonly McpEvent[],
): Pick<UsagePlan, 'calls' | 'tools' | 'accounts'> {
  const calls = new Map<string, DayCount>();
  const tools = new Map<string, ToolDayCount>();
  const accounts = new Map<string, AccountSeen>();
  for (const event of events) {
    const day = dayOf(event.start_ms);
    const client = connectorClientOf(event.client);
    const key = `${day}|${client}`;
    calls.set(key, {
      day,
      client,
      calls: (calls.get(key)?.calls ?? 0) + 1,
    });
    const tool = toolCallOf(event);
    if (tool !== null) {
      const toolKey = `${key}|${tool.method}|${tool.name}`;
      const row = tools.get(toolKey) ?? {
        day,
        client,
        method: tool.method,
        name: tool.name,
        calls: 0,
        answered: 0,
        toolErrors: 0,
        failures: 0,
      };
      tools.set(toolKey, {
        ...row,
        calls: row.calls + 1,
        answered: row.answered + (tool.outcome === 'answered' ? 1 : 0),
        toolErrors: row.toolErrors + (tool.outcome === 'tool_error' ? 1 : 0),
        failures: row.failures + (tool.outcome === 'failed' ? 1 : 0),
      });
    }
    const account = accountOf({
      kind: event.principal_kind,
      id: event.principal_id,
      actingUserId: event.acting_user_id,
    });
    if (account === null) continue;
    const seenKey = `${client}|${account}`;
    const seen = accounts.get(seenKey);
    accounts.set(seenKey, {
      client,
      account,
      firstDay: seen && seen.firstDay < day ? seen.firstDay : day,
      lastDay: seen && seen.lastDay > day ? seen.lastDay : day,
    });
  }
  return {
    calls: inKeyOrder(calls),
    tools: inKeyOrder(tools),
    accounts: inKeyOrder(accounts),
  };
}

type Call = SourceCallRow;

/** The page's calls one batch counts: its first, then more while their events fit. */
function batchOf(page: readonly Call[]): Call[] {
  const taken: Call[] = [];
  let events = 0;
  for (const call of page) {
    if (taken.length > 0 && events + call.accepted > EVENTS_PER_BATCH) break;
    taken.push(call);
    events += call.accepted;
  }
  return taken;
}

/**
 * Where the cursor stands once a batch is counted. Calls come oldest first,
 * so every call received before the last one taken is counted; once
 * drained, every call received before the bound.
 */
function cursorAfter(
  from: UsageCursor | null,
  last: Call | undefined,
  drained: boolean,
  bound: Date,
): UsageCursor {
  const after =
    last === undefined
      ? (from?.after ?? null)
      : { receivedAt: last.received_at, id: last.id };
  // An empty page always drains, so an undrained batch has a last call.
  const through = last === undefined || drained ? bound : last.received_at;
  // A run handed an older bound never moves freshness backwards.
  return {
    after,
    countedThrough: new Date(
      Math.max(through.getTime(), from?.countedThrough.getTime() ?? 0),
    ),
  };
}

const TOOL_CURSOR_KIND = 'connector_tools';
/** The one order tools are listed in; a cursor from any other is refused. */
const TOOL_ORDERING = 'calls.desc';

/** Where a page of tools starts, from the cursor the last page issued. */
function toolCursorOf(encoded: string | undefined): ToolKey | null {
  const cursor = decodeOrderedKeysCursor(
    TOOL_CURSOR_KIND,
    { ordering: TOOL_ORDERING, value: 'number', keys: 2 },
    encoded,
  );
  if (cursor === undefined) return null;
  const [method, name] = cursor.keys;
  const parsed = connectorToolMethodSchema.safeParse(method);
  // A count is a nonnegative whole number PostgreSQL's bigint holds; 1.5 or
  // 1e30 is a link we never issued, refused here rather than by the query.
  const calls = cursor.value;
  if (
    typeof calls !== 'number' ||
    !Number.isSafeInteger(calls) ||
    calls < 0 ||
    !parsed.success ||
    name === undefined
  )
    return invalidCursor();
  return { calls, method: parsed.data, name };
}

function windowOf(asOf: Date) {
  const to = dayOf(asOf.getTime());
  const from = dayOf(asOf.getTime() - (WINDOW_DAYS - 1) * DAY_MS);
  return { from, to };
}

export function createConnectorUsageService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly rawReader?: RawStoreReader | undefined;
  /**
   * How far behind the raw-event queue is: the rollup counts a workspace
   * whose calls may still be on the queue alone no later than the queue has
   * settled. Only the rollup counts; the reads need none.
   */
  readonly queue?: QueueBacklogProbe;
  readonly onDeadLetteredCall?: (unit: UsageUnit, callId: string) => void;
  readonly now?: () => Date;
}) {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());

  /**
   * How late a ClickHouse-reading workspace's calls are all stored, from the
   * range's start: no later than `bound`, than the source's first call still
   * waiting to be stored (a capture-ledger call the queue or the repair
   * sweep will bring), and, while its calls may reach ClickHouse through the
   * queue alone, than the queue has settled (`queueSettledAt`): a call still
   * on the queue has no row anywhere yet, and one counted past would never
   * be read. Null while the queue is behind.
   */
  async function storedBefore(
    unit: UsageUnit,
    queueOnly: boolean,
    range: repository.CallRange,
  ): Promise<Date | null> {
    let until = range.bound;
    if (queueOnly) {
      if (deps.queue === undefined)
        throw new ConfigurationError(
          "This process has no raw-event queue backlog to count a queue-only workspace's connector usage by",
        );
      const settled = await queueSettledAt(deps.queue, now());
      if (settled === 'paused') return null;
      if (settled < until) until = settled;
    }
    const waiting = await repository.findFirstWaitingCall(database, unit, {
      ...range,
      bound: until,
    });
    return waiting === null ? until : waiting;
  }

  /**
   * Names each dead-lettered call a ClickHouse-reading batch passes: it is
   * never stored there, so it is never counted.
   */
  async function reportDeadLetters(
    unit: UsageUnit,
    passed: Parameters<typeof repository.findDeadLetteredCalls>[2],
  ): Promise<void> {
    const report = deps.onDeadLetteredCall;
    if (report === undefined) return;
    for (const callId of await repository.findDeadLetteredCalls(
      database,
      unit,
      passed,
    ))
      report(unit, callId);
  }

  return {
    /** The hourly job's cross-tenant page of units, after `after`. */
    units: (after: UsageUnit | null, limit: number) =>
      repository.usageUnits(database, after, limit),

    /**
     * Reads one batch of a unit's calls received before `bound` and counts
     * their MCP requests, outside any transaction: the calls are committed,
     * and `commit` adds nothing unless the cursor is still where this read.
     * A ClickHouse-reading workspace's calls are read from ClickHouse, which
     * keeps them 13 months where its ledger may keep them 7 days, and only
     * as far as they are all stored there (`storedBefore`); a dead-lettered
     * call in what a batch passes is reported, and never counted.
     */
    async plan(unit: UsageUnit, bound: Date): Promise<UsagePlan> {
      const from = await repository.findCursor(database, unit);
      const pipeline = await repository.findPipeline(database, unit);
      if (pipeline === undefined) throw recordNotFound('workspace');
      const clickHouse = readsClickHouse(pipeline.mode);
      const range = {
        after: from?.after ?? null,
        floor: from?.countedThrough ?? new Date(bound.getTime() - BACKFILL_MS),
        bound,
      };
      const until = clickHouse
        ? await storedBefore(unit, pipeline.queueOnly, range)
        : bound;
      // Nothing is stored past the cursor yet: it stays where it is.
      if (until === null || until <= range.floor)
        return {
          unit,
          from,
          to: null,
          drained: true,
          calls: [],
          tools: [],
          accounts: [],
        };
      const raw = rawStoreFor(pipeline.mode, database, {
        reader: deps.rawReader,
        sequential: true,
      });
      const page = await raw.sourceCallsAfter(unit, {
        sourceId: unit.sourceId,
        after: range.after,
        floor: range.floor,
        bound: until,
        limit: CALLS_PER_BATCH,
      });
      const taken = batchOf(page);
      const drained =
        taken.length === page.length && page.length < CALLS_PER_BATCH;
      const last = taken.at(-1);
      const to = cursorAfter(from, last, drained, until);
      if (clickHouse)
        await reportDeadLetters(unit, {
          ...range,
          bound: until,
          through:
            drained || last === undefined
              ? null
              : { receivedAt: last.received_at, id: last.id },
        });
      const counted = tally(
        taken.length === 0 ? [] : await raw.mcpEventsOf(unit, taken),
      );
      return { unit, from, to, drained, ...counted };
    },

    /**
     * Adds a batch's counts and moves its cursor in one transaction, only if
     * the cursor is still where the batch read from.
     */
    async commit(plan: UsagePlan): Promise<UsageCommit> {
      const { to } = plan;
      if (to === null) return { kind: 'counted', drained: true };
      return database.transaction().execute(async (tx) => {
        if (!(await accessContextService.shareLiveWorkspace(tx, plan.unit)))
          return { kind: 'gone' };
        if (!(await repository.moveCursor(tx, plan.unit, plan.from, to)))
          return { kind: 'moved' };
        await repository.addCalls(tx, plan.unit, plan.calls);
        await repository.addToolCalls(tx, plan.unit, plan.tools);
        await repository.addAccounts(tx, plan.unit, plan.accounts);
        return { kind: 'counted', drained: plan.drained };
      });
    },

    /** One plugin's usage over the last 30 UTC days, for its members. */
    async read(
      context: OrganizationAccessContext,
      params: { readonly workspaceId: string; readonly pluginId: string },
    ): Promise<ConnectorUsage> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const plugin = {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        pluginId: params.pluginId,
      };
      const window = windowOf(now());
      return database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          if (!(await repository.pluginExists(tx, plugin)))
            throw recordNotFound('plugin');
          // One transaction's connection: its reads run one after another.
          const calls = await repository.callDays(tx, plugin, window);
          const newAccounts = await repository.newAccountDays(
            tx,
            plugin,
            window,
          );
          const byClient = await repository.accountsByClient(
            tx,
            plugin,
            window,
          );
          const distinct = await repository.distinctAccounts(
            tx,
            plugin,
            window,
          );
          const named = await repository.namedToolCalls(tx, plugin, window);
          const through = await repository.countedThrough(tx, plugin);
          const days = new Map<string, ConnectorUsage['days'][number]>();
          const dayOfClient = (day: string, client: ConnectorClient) => {
            const key = `${day}|${client}`;
            const row = days.get(key) ?? {
              day,
              client,
              calls: 0,
              newAccounts: 0,
            };
            days.set(key, row);
            return row;
          };
          for (const row of calls)
            dayOfClient(row.day, row.client).calls += row.calls;
          for (const row of newAccounts)
            dayOfClient(row.day, row.client).newAccounts += row.accounts;
          const clients = new Map<
            ConnectorClient,
            ConnectorUsage['clients'][number]
          >();
          const totalOf = (client: ConnectorClient) => {
            const row = clients.get(client) ?? {
              client,
              calls: 0,
              accounts: 0,
              newAccounts: 0,
            };
            clients.set(client, row);
            return row;
          };
          for (const row of calls) totalOf(row.client).calls += row.calls;
          for (const row of byClient) {
            totalOf(row.client).accounts = row.accounts;
            totalOf(row.client).newAccounts = row.newAccounts;
          }
          const totalCalls = calls.reduce((sum, row) => sum + row.calls, 0);
          return {
            window,
            countedThrough: through?.toISOString() ?? null,
            days: [...days.values()].sort(
              (a, b) =>
                a.day.localeCompare(b.day) || a.client.localeCompare(b.client),
            ),
            clients: CONNECTOR_CLIENTS.flatMap((client) => {
              const row = clients.get(client);
              return row ? [row] : [];
            }),
            // Calls counted before tools were, which name none, read as unknown too.
            unknownToolCalls: totalCalls - named,
            totals: { calls: totalCalls, ...distinct },
          };
        });
    },

    /**
     * A page of one plugin's tools, resources and prompts over the last 30
     * UTC days, most calls first, for its members.
     */
    async tools(
      context: OrganizationAccessContext,
      params: { readonly workspaceId: string; readonly pluginId: string },
      query: ConnectorToolPageQuery,
    ): Promise<ConnectorToolPage> {
      const scope = await accessContextService.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const plugin = {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        pluginId: params.pluginId,
      };
      const after = toolCursorOf(query.cursor);
      const window = windowOf(now());
      return database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          if (!(await repository.pluginExists(tx, plugin)))
            throw recordNotFound('plugin');
          const rows = await repository.toolPage(
            tx,
            plugin,
            window,
            after,
            query.limit + 1,
          );
          const items = rows.slice(0, query.limit);
          const last = items.at(-1);
          return {
            items,
            nextCursor:
              rows.length > query.limit && last !== undefined
                ? encodeOrderedKeysCursor(TOOL_CURSOR_KIND, {
                    ordering: TOOL_ORDERING,
                    value: last.calls,
                    keys: [last.method, last.name],
                  })
                : null,
          };
        });
    },
  };
}

export type ConnectorUsageService = ReturnType<
  typeof createConnectorUsageService
>;
