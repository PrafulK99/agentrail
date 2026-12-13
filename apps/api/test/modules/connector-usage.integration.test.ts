import { describe, expect, it } from 'vitest';
import {
  connectorToolPageSchema,
  connectorUsageSchema,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import { encodeOrderedKeysCursor } from '../../src/domain/keyset-cursor.js';
import { createConnectorUsageService } from '../../src/modules/connector-usage/index.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { trackingFixture } from '../support/plugin-performance.js';
import { performanceApp } from '../support/plugin-performance-http.js';
import { workspaceBuilder } from '../support/auth-tenancy-builders.js';

type Scope = { readonly orgId: string; readonly workspaceId: string };
type Principal = {
  readonly kind: string;
  readonly id: string;
  readonly actingUserId: string | null;
} | null;

async function pluginOn(db: DatabaseExecutor, scope: Scope, sourceId: string) {
  const plugin = await db
    .insertInto('plugins')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      name: 'Mail assistant',
      platform: 'claude',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('plugin_bindings')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      plugin_id: plugin.id,
      source_id: sourceId,
      environment: 'production',
      deployment_ref: 'prod',
      server_url: 'https://mail.example.com/mcp',
    })
    .execute();
  return plugin.id;
}

let sequence = 0;

/** One ingest call from the source, holding these MCP requests. */
async function ingestCall(
  db: DatabaseExecutor,
  scope: Scope,
  sourceId: string,
  receivedAt: Date,
  requests: readonly {
    client: string | null;
    principal: Principal;
    /** The server SDK span the event entered by, stored with the call. */
    span?: { name: string; status: number; errorType: string | null };
    /** A recording's `tools/call` tool and whether its result said it failed. */
    recorded?: { tool: string; isError: boolean | null };
    /** The tool an SDK that sends the request's facts names on its step. */
    stepTool?: string;
    /** When the request started, if not a second before the call. */
    startMs?: number;
  }[],
  /** The events the call says it added: what a batch's budget counts. */
  accepted = requests.length,
) {
  const call = await db
    .insertInto('journey_ingest_calls')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      source_id: sourceId,
      received_at: receivedAt,
      accepted,
      duplicates: 0,
      component_name: 'agentrail-node',
      component_version: '0.2.0',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const spans: {
    traceId: string;
    spanId: string;
    span: NonNullable<(typeof requests)[number]['span']>;
  }[] = [];
  await db
    .insertInto('journey_events')
    .values(
      requests.map((request) => {
        sequence += 1;
        const traceId = sequence.toString(16).padStart(32, '0');
        const spanId = sequence.toString(16).padStart(16, '0');
        if (request.span) spans.push({ traceId, spanId, span: request.span });
        return {
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          source_id: sourceId,
          call_id: call.id,
          event_id: request.recorded
            ? `mcp:usage:${String(sequence)}`
            : `otel:${traceId}:${spanId}`,
          surface: 'mcp' as const,
          start_ms: request.startMs ?? receivedAt.getTime() - 1_000,
          event: JSON.stringify({
            kind: 'mcp.tools.call',
            emittedBy: request.recorded ? 'other' : 'argus',
            hashKeyId: request.principal === null ? null : 'a'.repeat(16),
            span: request.recorded ? null : { traceId, spanId },
            http: request.recorded
              ? { tool: request.recorded.tool }
              : request.stepTool === undefined
                ? null
                : { tool: request.stepTool },
            content: request.recorded
              ? { isError: request.recorded.isError }
              : null,
            actor: { client: request.client },
            principal: request.principal,
          }),
        };
      }),
    )
    .execute();
  if (spans.length > 0)
    await db
      .insertInto('journey_telemetry_spans')
      .values(
        spans.map(({ traceId, spanId, span }) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          source_id: sourceId,
          call_id: call.id,
          received_at: receivedAt,
          trace_id: traceId,
          span_id: spanId,
          record: JSON.stringify({ traceId, spanId, ...span }),
        })),
      )
      .execute();
  return call.id;
}

describe('connector usage', () => {
  // Fails if someone counts any verified principal as an account, dropping
  // the rule that only a user, or the user an agent acts for, is one.
  it('never counts an app-only identity as an account', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 60_000),
        [
          { client: 'claude-code', principal: null },
          {
            client: 'claude-code',
            principal: { kind: 'user', id: 'user-a', actingUserId: null },
          },
          {
            client: 'claude-ai',
            principal: {
              kind: 'agent_instance',
              id: 'agent-1',
              actingUserId: 'user-b',
            },
          },
          {
            client: 'claude-ai',
            principal: {
              kind: 'oauth_client',
              id: 'app-1',
              actingUserId: null,
            },
          },
          {
            client: null,
            principal: { kind: 'api_key', id: 'key-1', actingUserId: null },
          },
        ],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      expect(await usage.commit(await usage.plan(unit, now))).toEqual({
        kind: 'counted',
        drained: true,
      });
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        const read = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage`,
          headers: { authorization: 'Bearer synthetic-usage-member' },
        });
        expect(read.statusCode, read.body).toBe(200);
        const body = connectorUsageSchema.parse(read.json());
        expect(body.clients).toEqual([
          { client: 'claude', calls: 4, accounts: 2, newAccounts: 2 },
          { client: 'other', calls: 1, accounts: 0, newAccounts: 0 },
        ]);
        expect(body.totals).toEqual({ calls: 5, accounts: 2, newAccounts: 2 });
        expect(body.countedThrough).toBe(now.toISOString());
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone bounds the account totals by the window's first day
  // alone, so an account seen only in an event dated tomorrow (ingest takes
  // them up to a day ahead) counts in today's totals while the days leave
  // its call out.
  it("leaves an account first seen after the window's last day out of every total", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      const tomorrow =
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) +
        36 * 3_600_000;
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 60_000),
        [
          {
            client: 'claude-code',
            principal: { kind: 'user', id: 'user-a', actingUserId: null },
          },
          {
            client: 'claude-code',
            principal: { kind: 'user', id: 'user-b', actingUserId: null },
            startMs: tomorrow,
          },
          {
            client: 'cursor-vscode',
            principal: { kind: 'user', id: 'user-c', actingUserId: null },
            startMs: tomorrow,
          },
        ],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      await usage.commit(await usage.plan(unit, now));
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        const read = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage`,
          headers: { authorization: 'Bearer synthetic-usage-member' },
        });
        expect(read.statusCode, read.body).toBe(200);
        const body = connectorUsageSchema.parse(read.json());
        expect(body.days.map((day) => day.day)).not.toContain(
          new Date(tomorrow).toISOString().slice(0, 10),
        );
        expect(body.clients).toEqual([
          { client: 'claude', calls: 1, accounts: 1, newAccounts: 1 },
        ]);
        expect(body.totals).toEqual({ calls: 1, accounts: 1, newAccounts: 1 });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone reads a tool from anywhere but the event's own span
  // (or its recording), counts a tool's failed result as a failed handler,
  // drops the calls that name no tool instead of counting them unknown, or
  // reads an SDK step's tool before its span, which alone says how it ended.
  it('counts each tool, its failed results and its failures, and the rest as unknown', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      const tool = (status: number, errorType: string | null) => ({
        client: 'claude-code',
        principal: null,
        span: { name: 'mcp.tools/call:search_docs', status, errorType },
      });
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 60_000),
        [
          tool(0, null),
          tool(0, null),
          tool(2, 'tool_error'),
          tool(2, 'TypeError'),
          { ...tool(0, null), stepTool: 'search_docs' },
          { ...tool(2, 'TypeError'), stepTool: 'search_docs' },
          {
            client: 'cursor-vscode',
            principal: null,
            span: {
              name: 'mcp.resources/read:docs',
              status: 0,
              errorType: null,
            },
          },
          {
            client: 'cursor-vscode',
            principal: null,
            recorded: { tool: 'search_docs', isError: null },
          },
          {
            client: 'cursor-vscode',
            principal: null,
            span: { name: 'HTTP POST', status: 0, errorType: null },
          },
          { client: 'cursor-vscode', principal: null },
        ],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      await usage.commit(await usage.plan(unit, now));
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        const read = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage`,
          headers: { authorization: 'Bearer synthetic-usage-member' },
        });
        expect(read.statusCode, read.body).toBe(200);
        const body = connectorUsageSchema.parse(read.json());
        expect(body.unknownToolCalls).toBe(2);
        expect(body.totals.calls).toBe(10);
        const tools = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage/tools`,
          headers: { authorization: 'Bearer synthetic-usage-member' },
        });
        expect(tools.statusCode, tools.body).toBe(200);
        expect(connectorToolPageSchema.parse(tools.json())).toEqual({
          items: [
            {
              method: 'tools/call',
              name: 'search_docs',
              calls: 7,
              answered: 3,
              toolErrors: 1,
              failures: 2,
            },
            {
              method: 'resources/read',
              name: 'docs',
              calls: 1,
              answered: 1,
              toolErrors: 0,
              failures: 0,
            },
          ],
          nextCursor: null,
        });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if a name ingest accepts but storage cannot hold reaches the
  // insert: the batch's transaction then rolls back and the pair's cursor
  // never moves again, so the plugin's usage stops counting.
  it('keeps counting when a server registered a name longer than storage holds', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      const long = `mcp.prompts/get:${'p'.repeat(4_000)}`;
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 60_000),
        [
          {
            client: 'claude-code',
            principal: null,
            span: { name: long, status: 0, errorType: null },
          },
        ],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      expect(await usage.commit(await usage.plan(unit, now))).toEqual({
        kind: 'counted',
        drained: true,
      });
      const row = await runtime.db
        .selectFrom('connector_tool_days')
        .select(['method', 'name', 'calls'])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('plugin_id', '=', pluginId)
        .executeTakeFirstOrThrow();
      expect(row.method).toBe('prompts/get');
      expect(Array.from(row.name)).toHaveLength(256);
      expect(row.name).toMatch(/… \(4000 characters, [0-9a-f]{12}\)$/u);
      expect(Number(row.calls)).toBe(1);
    });
  });

  // Fails if a page link whose count is not a whole number PostgreSQL's
  // bigint holds reaches the query: PostgreSQL refuses the cast and the
  // caller's mistake becomes a server error instead of a 400.
  it('refuses a page link whose count is not a nonnegative whole number', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        for (const calls of [1.5, 1e30, -1]) {
          const cursor = encodeOrderedKeysCursor('connector_tools', {
            ordering: 'calls.desc',
            value: calls,
            keys: ['tools/call', 'search_docs'],
          });
          const response = await app.inject({
            method: 'GET',
            url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage/tools?cursor=${cursor}`,
            headers: { authorization: 'Bearer synthetic-usage-member' },
          });
          expect(
            response.statusCode,
            `${String(calls)}: ${response.body}`,
          ).toBe(400);
        }
      } finally {
        await app.close();
      }
    });
  });

  // Fails if the tool list is cut without a cursor, the cursor repeats or
  // skips a tool, or tools with equal calls are ordered differently on two
  // pages.
  it('pages the tools most calls first, ties by method and name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      const call = (name: string) => ({
        client: 'claude-code',
        principal: null,
        span: { name, status: 0, errorType: null },
      });
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 60_000),
        [
          call('mcp.tools/call:busy'),
          call('mcp.tools/call:busy'),
          call('mcp.tools/call:busy'),
          call('mcp.prompts/get:alpha'),
          call('mcp.tools/call:beta'),
          call('mcp.tools/call:alpha'),
        ],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      await usage.commit(await usage.plan(unit, now));
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        const seen: string[] = [];
        let cursor: string | null = '';
        while (cursor !== null) {
          const query: string =
            cursor === '' ? '' : `&cursor=${encodeURIComponent(cursor)}`;
          const response = await app.inject({
            method: 'GET',
            url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${pluginId}/usage/tools?limit=1${query}`,
            headers: { authorization: 'Bearer synthetic-usage-member' },
          });
          expect(response.statusCode, response.body).toBe(200);
          const page = connectorToolPageSchema.parse(response.json());
          expect(page.items).toHaveLength(1);
          seen.push(...page.items.map((tool) => `${tool.method} ${tool.name}`));
          cursor = page.nextCursor;
        }
        // The enum orders tools/call before prompts/get.
        expect(seen).toEqual([
          'tools/call busy',
          'tools/call alpha',
          'tools/call beta',
          'prompts/get alpha',
        ]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone adds a batch's counts without moving its cursor from
  // exactly where the batch read, in the same transaction: a retried or
  // overlapping run then counts the same calls again.
  it('counts a call once when two runs read the same cursor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      // Both batches belong to the same UTC day regardless of when CI runs.
      const now = new Date('2026-11-24T12:00:00.000Z');
      const request = {
        client: 'cursor-vscode',
        principal: { kind: 'user', id: 'user-a', actingUserId: null },
      };
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() - 120_000),
        [request, request],
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      const first = await usage.plan(unit, now);
      const retried = await usage.plan(unit, now);
      expect(await usage.commit(first)).toEqual({
        kind: 'counted',
        drained: true,
      });
      expect(await usage.commit(retried)).toEqual({ kind: 'moved' });
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        new Date(now.getTime() + 500),
        [request],
      );
      const next = new Date(now.getTime() + 1_000);
      await usage.commit(await usage.plan(unit, next));
      await usage.commit(await usage.plan(unit, next));
      const days = await runtime.db
        .selectFrom('connector_usage_days')
        .select(['client', 'calls'])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('plugin_id', '=', pluginId)
        .execute();
      expect(days.map((day) => [day.client, Number(day.calls)])).toEqual([
        ['cursor', 3],
      ]);
    });
  });

  // Fails if someone moves the cursor past a call's receive time rather than
  // past the call itself: a call received in the same millisecond as the
  // last one a full batch took is then never counted.
  it('continues after a full batch to a call received in the same millisecond', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const pluginId = await pluginOn(runtime.db, f.scope, f.sourceId);
      const now = new Date();
      const receivedAt = new Date(now.getTime() - 60_000);
      const request = { client: 'codex-mcp-client', principal: null };
      // Each call claims 6,000 events, so one batch (10,000) takes one call.
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        receivedAt,
        [request],
        6_000,
      );
      await ingestCall(
        runtime.db,
        f.scope,
        f.sourceId,
        receivedAt,
        [request],
        6_000,
      );
      const usage = createConnectorUsageService({ database: runtime.db });
      const unit = { ...f.scope, pluginId, sourceId: f.sourceId };
      expect(await usage.commit(await usage.plan(unit, now))).toEqual({
        kind: 'counted',
        drained: false,
      });
      expect(await usage.commit(await usage.plan(unit, now))).toEqual({
        kind: 'counted',
        drained: true,
      });
      const days = await runtime.db
        .selectFrom('connector_usage_days')
        .select(['client', 'calls'])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('plugin_id', '=', pluginId)
        .execute();
      expect(days.map((day) => [day.client, Number(day.calls)])).toEqual([
        ['codex', 2],
      ]);
    });
  });

  // Fails if someone reads a plugin's usage by its id alone, without the
  // caller's organization and workspace.
  it("reads another workspace's plugin as not found", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: f.scope.orgId,
        createdBy: f.graph.user.id,
      }).insert(runtime.db);
      const other = await trackingFixture(runtime.db, {
        ...f.graph,
        workspace: sibling,
      });
      const foreign = await pluginOn(runtime.db, other.scope, other.sourceId);
      const app = await performanceApp(runtime, () => f.context.principal);
      try {
        const read = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.scope.workspaceId}/plugins/${foreign}/usage`,
          headers: { authorization: 'Bearer synthetic-usage-member' },
        });
        expect(read.statusCode, read.body).toBe(404);
      } finally {
        await app.close();
      }
    });
  });
});
