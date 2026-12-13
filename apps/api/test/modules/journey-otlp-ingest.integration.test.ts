import { gzipSync } from 'node:zlib';

import { sql, type DatabaseRuntime } from '@agentrail/db';
import { ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import protobuf from 'protobufjs';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date(1793743200000);
const TRACE = '0123456789abcdef0123456789abcdef';
const SPAN = '0123456789abcdef';
const CHILD = 'fedcba9876543210';
const BINARY =
  '0a600a210a1f0a0c736572766963652e6e616d65120f0a0d6167656e747261696c2d617069123b12390a100123456789abcdef0123456789abcdef12080123456789abcdef2a076261636b656e6430023940a247ceefa7e418418056deceefa7e418';

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

const config: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: [],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

function principalOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id!,
    externalAuthSessionId: 'otlp-owner-session',
    tokenId: 'otlp-owner-token',
    issuedAt: new Date(NOW.getTime() - 60_000),
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  };
}

async function appFor(
  runtime: DatabaseRuntime,
  graph: Graph,
  rawIngestTasks = 1,
) {
  const app = await buildApp({
    config: { ...config, rawIngestTasks },
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(principalOf(graph)),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  async function source(kind: 'node' | 'edge' | 'browser' = 'node') {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
      headers: { authorization: 'Bearer test-owner' },
      payload: { kind, label: `test ${kind}` },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string; secret: string }>();
  }
  return { app, source };
}

function attributes(values: Record<string, string>) {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value: { stringValue: value },
  }));
}

function traceRequest(name = 'backend', withChild = false) {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributes({ 'service.name': 'agentrail-api' }),
        },
        scopeSpans: [
          {
            spans: [
              {
                traceId: TRACE,
                spanId: SPAN,
                name,
                kind: 2,
                startTimeUnixNano: '1793743200000123456',
                endTimeUnixNano: '1793743200010000000',
              },
              ...(withChild
                ? [
                    {
                      traceId: TRACE,
                      spanId: CHILD,
                      parentSpanId: SPAN,
                      name: 'downstream',
                      kind: 3,
                      startTimeUnixNano: '1793743200001000000',
                      endTimeUnixNano: '1793743200002000000',
                    },
                  ]
                : []),
            ],
          },
        ],
      },
    ],
  };
}

function logRequest() {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: attributes({ 'service.name': 'agentrail-api' }),
        },
        scopeLogs: [
          {
            logRecords: [
              {
                traceId: TRACE,
                spanId: SPAN,
                timeUnixNano: '1793743200001000000',
                severityNumber: 17,
                attributes: attributes({
                  'agentrail.log.id': 'log-1',
                  'error.type': 'DownstreamUnavailable',
                }),
                body: { stringValue: 'not enabled for collection' },
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('Authenticated OTLP ingestion', () => {
  // Fails if encodings/retries create duplicate evidence, or raw logs create steps.
  it('atomically stores binary/JSON/gzip evidence and idempotent correlated logs', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      try {
        const installed = await source();
        const authorization = `Bearer ${installed.secret}`;
        for (const [contentType, payload, compressed] of [
          [
            'application/json',
            Buffer.from(JSON.stringify(traceRequest())),
            false,
          ],
          ['application/x-protobuf', Buffer.from(BINARY, 'hex'), false],
          ['application/json', gzipSync(JSON.stringify(traceRequest())), true],
        ] as const) {
          const response = await app.inject({
            method: 'POST',
            url: '/ingest/otlp/v1/traces',
            headers: {
              authorization,
              'content-type': contentType,
              ...(compressed ? { 'content-encoding': 'gzip' } : {}),
            },
            payload,
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(response.headers['content-type']).toContain(contentType);
          // An export retried across an upgrade still matches an event stored
          // before location existed. Fails if absent enrichment becomes null.
          await runtime.db
            .updateTable('journey_events')
            .set({ event: sql`event #- '{actor,location}'` })
            .where('org_id', '=', graph.organization.id)
            .where('workspace_id', '=', graph.workspace.id)
            .execute();
        }
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const response = await app.inject({
            method: 'POST',
            url: '/ingest/otlp/v1/logs',
            headers: { authorization, 'content-type': 'application/json' },
            payload: logRequest(),
          });
          expect(response.statusCode, response.body).toBe(200);
          expect(response.json()).toEqual({});
        }
        const spans = await runtime.db
          .selectFrom('journey_telemetry_spans')
          .selectAll()
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        const logs = await runtime.db
          .selectFrom('journey_telemetry_logs')
          .selectAll()
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        const events = await runtime.db
          .selectFrom('journey_events')
          .selectAll()
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        expect(spans).toHaveLength(1);
        expect(logs).toHaveLength(1);
        expect(logs[0]?.record).toMatchObject({
          errorType: 'DownstreamUnavailable',
          body: null,
        });
        expect(events.map((event) => event.event_id)).toEqual([
          `otel:${TRACE}:${SPAN}`,
        ]);
        const work = await runtime.db
          .selectFrom('journey_telemetry_work')
          .select(['trace_id', 'records', 'linked_run_id'])
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        expect(work).toHaveLength(2);
        expect(
          work.every(
            (group) =>
              group.trace_id === TRACE &&
              group.records === 1 &&
              group.linked_run_id === null,
          ),
        ).toBe(true);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if authentication happens after parsing or a non-Node source can write.
  it('authenticates a live Node source before reading even malformed exports', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      try {
        const edge = await source('edge');
        const browser = await source('browser');
        const node = await source();
        await runtime.db
          .updateTable('journey_sources')
          .set({ revoked_at: NOW, revoked_by: graph.user.id })
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .where('id', '=', node.id)
          .execute();
        for (const secret of ['', edge.secret, browser.secret, node.secret]) {
          const response = await app.inject({
            method: 'POST',
            url: '/ingest/otlp/v1/traces',
            headers: {
              ...(secret ? { authorization: `Bearer ${secret}` } : {}),
              'content-type': 'application/json',
            },
            payload: '{invalid JSON',
          });
          expect(response.statusCode, response.body).toBe(401);
          expect(response.json<{ message: unknown }>().message).toBeTypeOf(
            'string',
          );
        }
        expect(
          await runtime.db
            .selectFrom('journey_ingest_calls')
            .select('id')
            .where('org_id', '=', graph.organization.id)
            .where('workspace_id', '=', graph.workspace.id)
            .execute(),
        ).toEqual([]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if a conflicting mailer commits a new child or crosses workspace keys.
  it('isolates identical trace IDs by tenant and rolls back conflicting batches', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const first = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'otlp-a',
        orgExternalAuthId: 'otlp-org-a',
      });
      const second = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'otlp-b',
        orgExternalAuthId: 'otlp-org-b',
      });
      const sibling = {
        ...first,
        workspace: await workspaceBuilder({
          orgId: first.organization.id,
          createdBy: first.user.id,
        }).insert(runtime.db),
      };
      const setups = await Promise.all(
        [first, sibling, second].map((graph) => appFor(runtime, graph)),
      );
      const sends: (() => Promise<{ statusCode: number }>)[] = [];
      try {
        for (const [index, setup] of setups.entries()) {
          const installed = await setup.source();
          const send = (payload: ReturnType<typeof traceRequest>) =>
            setup.app.inject({
              method: 'POST',
              url: '/ingest/otlp/v1/traces',
              headers: {
                authorization: `Bearer ${installed.secret}`,
                'content-type': 'application/json',
              },
              payload,
            });
          const original = traceRequest(`backend-${index}`);
          // Fails if within-call conflicts bypass OTLP's 400 translation.
          const within = await send({
            resourceSpans: [
              ...original.resourceSpans,
              ...traceRequest('same key, different name').resourceSpans,
            ],
          });
          expect(within.statusCode, within.body).toBe(400);
          expect(within.body).toBe(
            '{"message":"An OTLP record differs from the stored record with that ID. Keep record IDs stable only for unchanged records."}',
          );
          sends.push(() => send(original));
          expect((await send(original)).statusCode).toBe(200);
          const conflict = await send(
            traceRequest('changed existing span', true),
          );
          expect(conflict.statusCode, conflict.body).toBe(400);
          expect(conflict.json<{ message: unknown }>().message).toBeTypeOf(
            'string',
          );
        }
        for (const send of sends) expect((await send()).statusCode).toBe(200);
        for (const graph of [first, sibling, second]) {
          const held = await runtime.db
            .selectFrom('journey_telemetry_spans')
            .select('span_id')
            .where('org_id', '=', graph.organization.id)
            .where('workspace_id', '=', graph.workspace.id)
            .execute();
          expect(held.map((span) => span.span_id)).toEqual([SPAN]);
        }
      } finally {
        await Promise.all(setups.map((setup) => setup.app.close()));
      }
    });
  });

  // Fails if OTLP event deduplication compares payloads as event facts.
  it('accepts repeated span records with different captured payloads', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      try {
        const { secret } = await source();
        const resourceSpans = traceRequest().resourceSpans.map((group) => ({
          resource: {
            attributes: attributes({
              'service.name': 'agentrail-api',
              'agentrail.component.name': 'agentrail-node',
            }),
          },
          scopeSpans: group.scopeSpans.map((scope) => ({
            spans: scope.spans.flatMap((span) =>
              ['{"id":1}', '{"id":2}'].map((payload) => ({
                ...span,
                attributes: attributes({
                  'agentrail.step.surface': 'mcp',
                  'agentrail.mcp.request.payload': payload,
                }),
              })),
            ),
          })),
        }));
        const response = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/traces',
          headers: {
            authorization: `Bearer ${secret}`,
            'content-type': 'application/json',
          },
          payload: { resourceSpans },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.body).toBe('{}');
        const held = await runtime.db
          .selectFrom('journey_telemetry_spans')
          .select('span_id')
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        expect(held).toEqual([{ span_id: SPAN }]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone bypasses the traces quota or sends a non-OTLP refusal.
  it('returns a protobuf OTLP quota refusal with a retry delay', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await runtime.db
        .updateTable('workspaces')
        .set({ ingest_events_per_second: 1 })
        .where('org_id', '=', graph.organization.id)
        .where('id', '=', graph.workspace.id)
        .execute();
      const { app, source } = await appFor(runtime, graph, 60);
      try {
        const { secret } = await source();
        const send = () =>
          app.inject({
            method: 'POST',
            url: '/ingest/otlp/v1/traces',
            headers: {
              authorization: `Bearer ${secret}`,
              'content-type': 'application/x-protobuf',
            },
            payload: Buffer.from(BINARY, 'hex'),
          });
        const first = await send();
        expect(first.statusCode, first.body).toBe(200);
        const refused = await send();
        expect(refused.statusCode, refused.body).toBe(429);
        const retryAfter = Number(refused.headers['retry-after']);
        expect(retryAfter).toBeGreaterThan(0);
        expect(retryAfter).toBeLessThanOrEqual(60);
        expect(refused.headers['content-type']).toContain(
          'application/x-protobuf',
        );
        const reader = protobuf.Reader.create(refused.rawPayload);
        expect(reader.uint32()).toBe((2 << 3) | 2); // google.rpc.Status.message
        expect(reader.string()).toBe(
          'Too many requests in a short time. Wait a moment and try again.',
        );
        expect(reader.pos).toBe(reader.len);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if only compressed bytes count toward the ingestion memory bound.
  it('limits decoded gzip and reports malformed authenticated exports through OTLP', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      try {
        const installed = await source();
        const headers = {
          authorization: `Bearer ${installed.secret}`,
          'content-type': 'application/json',
        };
        const malformed = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/logs',
          headers,
          payload: '{invalid',
        });
        expect(malformed.statusCode).toBe(400);
        expect(Object.keys(malformed.json<object>())).toEqual(['message']);
        expect(malformed.json<{ message: unknown }>().message).toBeTypeOf(
          'string',
        );
        const invalidId = logRequest();
        invalidId.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes[0]!.value.stringValue =
          'x'.repeat(257);
        const invalid = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/logs',
          headers,
          payload: invalidId,
        });
        expect(invalid.statusCode, invalid.body).toBe(400);
        const huge = gzipSync(
          JSON.stringify({ unknown: 'x'.repeat(16 * 1024 * 1024) }),
        );
        const refused = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/traces',
          headers: { ...headers, 'content-encoding': 'gzip' },
          payload: huge,
        });
        expect(refused.statusCode, refused.body).toBe(413);
        const empty = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/traces',
          headers,
          payload: {},
        });
        expect(empty.statusCode, empty.body).toBe(200);
      } finally {
        await app.close();
      }
    });
  });
});

describe('OTLP exporter and lifecycle interoperability', () => {
  // Fails if our fixtures pass but an official exporter cannot write real HTTP.
  it('accepts official trace and log exporters over a real HTTP listener', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      const installed = await source();
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      const resource = resourceFromAttributes({
        'service.name': 'agentrail-interop-api',
      });
      const headers = { authorization: `Bearer ${installed.secret}` };
      const traces = new TracerProvider({
        resource,
        spanProcessors: [
          new SimpleSpanProcessor({
            exporter: new OTLPTraceExporter({
              url: `${origin}/ingest/otlp/v1/traces`,
              headers,
              timeoutMillis: 2_000,
            }),
          }),
        ],
      });
      const logs = new LoggerProvider({
        resource,
        processors: [
          new SimpleLogRecordProcessor({
            exporter: new OTLPLogExporter({
              url: `${origin}/ingest/otlp/v1/logs`,
              headers,
              timeoutMillis: 2_000,
            }),
          }),
        ],
      });
      try {
        const entry = traces
          .getTracer('interop')
          .startSpan('GET /v1/workspaces', {
            kind: SpanKind.SERVER,
            startTime: NOW,
            attributes: {
              'http.request.method': 'GET',
              'url.full': `${origin}/v1/workspaces`,
              'http.response.status_code': 200,
            },
          });
        logs.getLogger('interop').emit({
          context: trace.setSpan(ROOT_CONTEXT, entry),
          timestamp: NOW,
          severityNumber: 17,
          body: 'not opted in',
          attributes: { 'error.type': 'DownstreamUnavailable' },
        });
        entry.end(new Date(NOW.getTime() + 10));
        await Promise.all([traces.forceFlush(), logs.forceFlush()]);
        const heldSpans = await runtime.db
          .selectFrom('journey_telemetry_spans')
          .select(['trace_id', 'span_id'])
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        const heldLogs = await runtime.db
          .selectFrom('journey_telemetry_logs')
          .select(['trace_id', 'span_id', 'record'])
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .execute();
        expect(heldSpans).toEqual([
          {
            trace_id: entry.spanContext().traceId,
            span_id: entry.spanContext().spanId,
          },
        ]);
        expect(heldLogs).toHaveLength(1);
        expect(heldLogs[0]).toMatchObject({
          trace_id: entry.spanContext().traceId,
          span_id: entry.spanContext().spanId,
          record: {
            body: null,
            errorType: 'DownstreamUnavailable',
            serviceName: 'agentrail-interop-api',
          },
        });
      } finally {
        await Promise.all([traces.shutdown(), logs.shutdown()]);
        await app.close();
      }
    });
  });

  // Fails if authentication is not rechecked after a mid-body revocation.
  it('rechecks the source at commit when revoked while the body arrived', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { app, source } = await appFor(runtime, graph);
      const paused = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      app.addHook('preParsing', async (request, _reply, payload) => {
        if (request.url === '/ingest/otlp/v1/traces') {
          paused.resolve();
          await release.promise;
        }
        return payload;
      });
      try {
        const installed = await source();
        const pending = app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/traces',
          headers: {
            authorization: `Bearer ${installed.secret}`,
            'content-type': 'application/json',
          },
          payload: traceRequest(),
        });
        await paused.promise;
        await runtime.db
          .updateTable('journey_sources')
          .set({ revoked_at: NOW, revoked_by: graph.user.id })
          .where('org_id', '=', graph.organization.id)
          .where('workspace_id', '=', graph.workspace.id)
          .where('id', '=', installed.id)
          .execute();
        release.resolve();
        const response = await pending;
        expect(response.statusCode, response.body).toBe(401);
        expect(
          await runtime.db
            .selectFrom('journey_ingest_calls')
            .select('id')
            .where('org_id', '=', graph.organization.id)
            .where('workspace_id', '=', graph.workspace.id)
            .execute(),
        ).toEqual([]);
      } finally {
        release.resolve();
        await app.close();
      }
    });
  });

  // Fails if a database failure is acknowledged or a rollback leaves an event.
  it.each([
    ['23514', 500],
    ['53300', 503],
  ] as const)(
    'returns protobuf storage failure %s as %s until a clean retry succeeds',
    async (sqlState, status) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const { app, source } = await appFor(runtime, graph);
        try {
          const installed = await source();
          await sql
            .raw(
              `create function injected_otlp_storage_failure() returns trigger language plpgsql as $$
          begin raise exception 'injected storage failure' using errcode = '${sqlState}'; end $$;
          create trigger injected_otlp_storage_failure before insert on journey_telemetry_spans
            for each row execute function injected_otlp_storage_failure();`,
            )
            .execute(runtime.db);
          const send = () =>
            app.inject({
              method: 'POST',
              url: '/ingest/otlp/v1/traces',
              headers: {
                authorization: `Bearer ${installed.secret}`,
                'content-type': 'application/x-protobuf',
              },
              payload: Buffer.from(BINARY, 'hex'),
            });
          const failure = await send();
          expect(failure.statusCode, failure.body).toBe(status);
          expect(failure.headers['content-type']).toContain(
            'application/x-protobuf',
          );
          const reader = protobuf.Reader.create(failure.rawPayload);
          let message: string | null = null;
          while (reader.pos < reader.len) {
            const tag = reader.uint32();
            if (tag >>> 3 === 2) message = reader.string();
            else reader.skipType(tag & 7);
          }
          expect(message).toBeTypeOf('string');
          expect(message).not.toContain('injected_otlp_storage_failure');
          expect(
            await runtime.db
              .selectFrom('journey_events')
              .select('event_id')
              .where('org_id', '=', graph.organization.id)
              .where('workspace_id', '=', graph.workspace.id)
              .execute(),
          ).toEqual([]);
          await sql`drop trigger injected_otlp_storage_failure on journey_telemetry_spans`.execute(
            runtime.db,
          );
          expect((await send()).statusCode).toBe(200);
        } finally {
          await app.close();
        }
      });
    },
  );
});
