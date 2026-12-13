import { performanceApp } from '../../support/plugin-performance-http.js';
import { normalizeOtlp } from '../../../src/modules/journey-ingest/otlp-normalize.js';
import { createPluginRegistryService } from '../../../src/modules/plugin-performance/plugin-registry-service.js';
import { describe, expect, it } from 'vitest';
import { createJourneyIngestService } from '../../../src/modules/journey-ingest/ingest-service.js';
import { journeyIngestRequestSchema } from '../../../src/modules/journey-ingest/schema.js';
import { createTrackingService } from '../../../src/modules/plugin-performance/tracking-service.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { trackingFixture } from '../../support/plugin-performance.js';
import { pipelineModeCaptureRouting } from '../../../src/adapters/raw-store/capture-routing.js';

function event(id: string, start: number) {
  return {
    schemaVersion: 1,
    id,
    surface: 'custom',
    kind: 'business.event',
    start,
    end: null,
    clock: 'backend',
    emittedBy: 'argus',
    resource: { serviceName: 'backend', serviceInstanceId: null },
    span: null,
    session: null,
    http: null,
    actor: {
      egress: null,
      userAgent: null,
      client: null,
      clientVersion: null,
      protocol: null,
      accept: null,
      fetchMetadata: null,
      network: null,
      signature: null,
      verifiedBot: null,
      transport: null,
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    content: null,
    redactions: [],
  };
}
const component = {
  name: 'backend-tracking',
  version: '1.0.0',
  surfaces: ['custom'],
  hashKeyId: '0123456789abcdef',
};

describe('source-authenticated performance capture', () => {
  // Fails if capture requires a start first, loses immutable provenance on resend, or omits durable work.
  it('stores completion before start and deduplicates facts and durable work with canonical events', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const namespace = await createTrackingService({
        database: runtime.db,
      }).createAttemptNamespace(f.context, f.scope.workspaceId, {
        name: 'Delivery',
        producers: [{ sourceId: f.sourceId, roles: ['start', 'terminal'] }],
      });
      const now = new Date();
      const source = {
        ...f.scope,
        sourceId: f.sourceId,
        kind: 'node' as const,
        payloadCapture: false,
      };
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
        database: runtime.db,
        now: () => now,
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (e) => {
          throw e;
        },
      });
      const performance = {
        namespaceId: namespace.id,
        operationHash: 'a'.repeat(64),
        environment: 'production',
        role: 'terminal',
        eventName: 'mail.delivered',
        plugin: null,
      };
      const completion = journeyIngestRequestSchema.parse({
        component,
        events: [{ ...event('completed', now.getTime()), performance }],
      });
      expect(await ingest.ingest(source, completion, 0)).toEqual({
        accepted: 1,
        duplicates: 0,
      });
      expect(await ingest.ingest(source, completion, 0)).toEqual({
        accepted: 0,
        duplicates: 1,
      });
      const otherSource = await runtime.db
        .insertInto('journey_sources')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          kind: 'node',
          label: 'Other producer',
          created_by: f.graph.user.id,
          secret_sha256: 'b'.repeat(64),
          secret_hint: 'bbbb',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      expect(
        await ingest.ingest(
          { ...source, sourceId: otherSource.id },
          completion,
          0,
        ),
      ).toEqual({ accepted: 0, duplicates: 1 });
      const facts = await runtime.db
        .selectFrom('workflow_event_facts')
        .select([
          'event_id',
          'source_id',
          'namespace_id',
          'operation_hash',
          'hash_key_id',
        ])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .execute();
      expect(facts).toEqual([
        {
          event_id: 'completed',
          source_id: f.sourceId,
          namespace_id: namespace.id,
          operation_hash: 'a'.repeat(64),
          hash_key_id: '0123456789abcdef',
        },
      ]);
      expect(
        await runtime.db
          .selectFrom('plugin_projection_work')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toHaveLength(1);
      const original = await runtime.db
        .selectFrom('workflow_event_facts')
        .select(['source_id', 'grant_id'])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('event_id', '=', 'completed')
        .executeTakeFirstOrThrow();
      const app = await performanceApp(runtime, () => f.context.principal);
      const headers = { authorization: 'Bearer synthetic-capture-admin' };
      try {
        expect(
          (
            await app.inject({
              method: 'DELETE',
              url: `/v1/workspaces/${f.scope.workspaceId}/journey-sources/${f.sourceId}`,
              headers,
            })
          ).statusCode,
        ).toBe(200);
        expect(
          (
            await app.inject({
              method: 'POST',
              url: `/v1/workspaces/${f.scope.workspaceId}/attempt-namespaces/${namespace.id}/producers`,
              headers,
              payload: {
                producers: [{ sourceId: otherSource.id, roles: ['terminal'] }],
              },
            })
          ).statusCode,
        ).toBe(200);
        expect(
          await ingest.ingest(
            { ...source, sourceId: otherSource.id },
            journeyIngestRequestSchema.parse({
              component,
              events: [
                {
                  ...event('replacement-completion', now.getTime()),
                  performance,
                },
              ],
            }),
            0,
          ),
        ).toEqual({ accepted: 1, duplicates: 0 });
        const retained = await runtime.db
          .selectFrom('workflow_event_facts')
          .select(['event_id', 'source_id', 'grant_id'])
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute();
        expect(retained).toContainEqual({ event_id: 'completed', ...original });
        const replacement = retained.find(
          (row) => row.event_id === 'replacement-completion',
        );
        expect(replacement?.source_id).toBe(otherSource.id);
        expect(replacement?.grant_id).not.toBe(original.grant_id);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if canonical equality bypasses annotation conflicts, source grants, or whole-batch rollback.
  it('rejects changed annotations and ungranted terminal claims atomically', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const namespace = await createTrackingService({
        database: runtime.db,
      }).createAttemptNamespace(f.context, f.scope.workspaceId, {
        name: 'Start only',
        producers: [{ sourceId: f.sourceId, roles: ['start'] }],
      });
      const now = new Date();
      const source = {
        ...f.scope,
        sourceId: f.sourceId,
        kind: 'node' as const,
        payloadCapture: false,
      };
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
        database: runtime.db,
        now: () => now,
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (e) => {
          throw e;
        },
      });
      const performance = {
        namespaceId: namespace.id,
        operationHash: 'a'.repeat(64),
        environment: 'production',
        role: 'start',
        eventName: 'mail.requested',
        plugin: null,
      };
      const started = { ...event('start', now.getTime()), performance };
      await ingest.ingest(
        source,
        journeyIngestRequestSchema.parse({ component, events: [started] }),
        0,
      );
      await expect(
        ingest.ingest(
          source,
          journeyIngestRequestSchema.parse({
            component,
            events: [
              event('rolled-back', now.getTime()),
              {
                ...started,
                performance: { ...performance, operationHash: 'b'.repeat(64) },
              },
            ],
          }),
          0,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(
        ingest.ingest(
          source,
          journeyIngestRequestSchema.parse({
            component,
            events: [
              {
                ...event('forged-terminal', now.getTime()),
                performance: {
                  ...performance,
                  role: 'terminal',
                  eventName: 'mail.delivered',
                },
              },
            ],
          }),
          0,
        ),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(
        await runtime.db
          .selectFrom('journey_events')
          .select('event_id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toEqual([{ event_id: 'start' }]);
    });
  });
  // Fails if Postgres capture uses a grant snapshot from source authentication.
  it('honors a grant added after the source was cached', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const tracking = createTrackingService({ database: runtime.db });
      const namespace = await tracking.createAttemptNamespace(
        f.context,
        f.scope.workspaceId,
        {
          name: 'Delivery',
          producers: [{ sourceId: f.sourceId, roles: ['start'] }],
        },
      );
      const app = await performanceApp(runtime, () => f.context.principal);
      const send = () =>
        app.inject({
          method: 'POST',
          url: '/ingest/events',
          headers: { authorization: `Bearer ${f.workflowId}` },
          payload: {
            component,
            events: [
              {
                ...event('late-grant', Date.now()),
                performance: {
                  namespaceId: namespace.id,
                  operationHash: 'a'.repeat(64),
                  environment: 'production',
                  role: 'terminal',
                  eventName: 'mail.delivered',
                  plugin: null,
                },
              },
            ],
          },
        });
      try {
        const ungranted = await send();
        expect(ungranted.statusCode, ungranted.body).toBe(400);
        await tracking.authorizeAttemptProducers(
          f.context,
          { workspaceId: f.scope.workspaceId, namespaceId: namespace.id },
          { producers: [{ sourceId: f.sourceId, roles: ['terminal'] }] },
        );
        const granted = await send();
        expect(granted.statusCode, granted.body).toBe(200);
        expect(granted.json()).toEqual({ accepted: 1, duplicates: 0 });
        const grant = await runtime.db
          .selectFrom('attempt_namespace_sources')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('source_id', '=', f.sourceId)
          .where('namespace_id', '=', namespace.id)
          .where('role', '=', 'terminal')
          .executeTakeFirstOrThrow();
        const fact = await runtime.db
          .selectFrom('workflow_event_facts')
          .select('grant_id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .where('event_id', '=', 'late-grant')
          .executeTakeFirstOrThrow();
        expect(fact.grant_id).toBe(grant.id);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if internal OTLP milestones are dropped or unassigned invocations receive an operation.
  it('captures internal OTLP milestones and retains unassigned plugin calls separately', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const namespace = await createTrackingService({
        database: runtime.db,
      }).createAttemptNamespace(f.context, f.scope.workspaceId, {
        name: 'Backend',
        producers: [{ sourceId: f.sourceId, roles: ['terminal'] }],
      });
      const registry = createPluginRegistryService({ database: runtime.db });
      const plugin = await registry.create(f.context, f.scope.workspaceId, {
        name: 'Mail',
        platform: 'chatgpt',
      });
      const binding = await registry.bind(
        f.context,
        { workspaceId: f.scope.workspaceId, pluginId: plugin.id },
        {
          sourceId: f.sourceId,
          environment: 'production',
          deploymentRef: 'server-a',
          serverUrl: 'https://mail.example.com/mcp',
          release: null,
        },
      );
      const now = new Date();
      const attributes = (values: Record<string, string>) =>
        Object.entries(values).map(([key, value]) => ({
          key,
          value: { stringValue: value },
        }));
      const stamp = String(BigInt(now.getTime()) * 1_000_000n);
      const batch = normalizeOtlp({
        signal: 'traces',
        request: {
          resourceSpans: [
            {
              resource: {
                attributes: attributes({
                  'service.name': 'mail',
                  'agentrail.hash_key_id': '0123456789abcdef',
                }),
              },
              scopeSpans: [
                {
                  spans: [
                    {
                      traceId: '1'.repeat(32),
                      spanId: 'a'.repeat(16),
                      name: 'Delivery accepted',
                      kind: 1,
                      startTimeUnixNano: stamp,
                      endTimeUnixNano: stamp,
                      attributes: attributes({
                        'agentrail.operation.namespace_id': namespace.id,
                        'agentrail.operation.hash': 'a'.repeat(64),
                        'agentrail.environment': 'production',
                        'agentrail.workflow.role': 'terminal',
                        'agentrail.workflow.event_name': 'mail.delivered',
                        'sensitive.body': 'never-store-this',
                      }),
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
      expect(batch.events).toMatchObject([
        { event: { surface: 'custom', kind: 'business.event' } },
      ]);
      const source = {
        ...f.scope,
        sourceId: f.sourceId,
        kind: 'node' as const,
        payloadCapture: false,
      };
      const ingest = createJourneyIngestService({
        routing: pipelineModeCaptureRouting,
        observeAccepted: () => undefined,
        observeNotification: () => undefined,
        database: runtime.db,
        now: () => now,
        linkRequests: { eventsArrived: () => Promise.resolve() },
        reportFailure: (e) => {
          throw e;
        },
      });
      await ingest.ingestOtlp(source, batch);
      await ingest.ingest(
        source,
        journeyIngestRequestSchema.parse({
          component,
          events: [
            {
              ...event('unassigned-tool', now.getTime()),
              performance: {
                namespaceId: null,
                operationHash: null,
                environment: 'production',
                role: null,
                eventName: null,
                plugin: { bindingId: binding.id, invocationId: 'invocation-a' },
              },
            },
          ],
        }),
        0,
      );
      const facts = await runtime.db
        .selectFrom('workflow_event_facts')
        .select(['event_id', 'namespace_id', 'binding_id'])
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .orderBy('event_id')
        .execute();
      expect(
        facts.map((row) => [row.event_id, row.namespace_id, row.binding_id]),
      ).toEqual([
        ['otel:' + '1'.repeat(32) + ':' + 'a'.repeat(16), namespace.id, null],
        ['unassigned-tool', null, binding.id],
      ]);
      const spans = await runtime.db
        .selectFrom('journey_telemetry_spans')
        .select('record')
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .execute();
      expect(JSON.stringify({ facts, spans })).not.toContain(
        'never-store-this',
      );
      expect(
        await runtime.db
          .selectFrom('plugin_projection_work')
          .select('id')
          .where('org_id', '=', f.scope.orgId)
          .where('workspace_id', '=', f.scope.workspaceId)
          .execute(),
      ).toHaveLength(1);
    });
  });
});
