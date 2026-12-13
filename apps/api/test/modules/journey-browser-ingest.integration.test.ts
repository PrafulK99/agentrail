import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql, type DatabaseRuntime } from '@agentrail/db';
import {
  browserEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { hashKeyIdOf, keyedHash } from 'agentrail-core';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { behaviourView } from '../../src/modules/journey-linking/behaviour.js';
import { linkedJourneyDetailSchema } from '../../src/modules/journey-linking/output.js';
import { createJourneyLinkingService } from '../../src/modules/journey-linking/service.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { createJourneyLinkingEngine } from '../../src/adapters/journey-linking/journey-linker-engine.js';

const NOW = new Date('2026-10-26T12:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const TAB = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const PAGE = 'page-view-1';
const DAY = 24 * 60 * 60 * 1000;
const SCRIPT = {
  name: 'agentrail-browser',
  version: '0.1.0',
  surfaces: ['browser'],
} as const;

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

function principalOf(graph: Graph): AuthenticatedPrincipal {
  const userExternalAuthId = graph.user.external_auth_id;
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: userExternalAuthId },
    authority: { externalAuthUserId: userExternalAuthId },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'session-journey-browser-test',
    tokenId: 'token-journey-browser-test',
    issuedAt: new Date('2026-10-26T11:00:00.000Z'),
    expiresAt: new Date('2026-10-26T13:00:00.000Z'),
  };
}

/** When the tests' pages were viewed: the collector takes times near its clock. */
const VIEWED = NOW.getTime() - 60_000;

/** A page view `at` ms after VIEWED, as the script sends it. */
function pageView(id: string, at: number) {
  return {
    schemaVersion: 1,
    id,
    surface: 'browser',
    kind: 'page.view',
    start: VIEWED + at,
    end: null,
    clock: 'browser',
    emittedBy: 'argus',
    resource: { serviceName: 'www.example.test', serviceInstanceId: TAB },
    span: {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      parentSpanId: null,
      kind: 'internal',
      publicEntry: false,
      subtreeSpanIds: [],
      links: [],
    },
    session: { id: '2f1d1c3e-8a4b-4c5d-9e6f-0a1b2c3d4e5f', previousId: null },
    http: {
      method: 'GET',
      host: 'www.example.test',
      path: '/pricing',
      status: 200,
      location: null,
      contentType: null,
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
    },
    actor: {
      egress: null,
      userAgent: 'Mozilla/5.0',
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
    redactions: [],
  };
}

const BATCH = {
  id: 'batch-1',
  page: PAGE,
  frames: [
    ['mm', 0, 10, 20, 3, 0, 1_000.5],
    ['kd', 1, 1, 0, 2, 0, 1_200],
    ['ku', 1, 1, 0, 2, 0, 1_290],
  ],
};

const FINGERPRINT = {
  id: 'fingerprint-1',
  page: PAGE,
  components: {
    hardwareConcurrency: { value: 8 },
    audio: { error: 'unsupported' },
  },
};

/** A fingerprint whose value is an array nested this many levels. */
function deepFingerprint(levels: number) {
  return {
    fingerprints: [
      {
        ...FINGERPRINT,
        components: {
          audio: {
            value: JSON.parse(
              `${'['.repeat(levels)}${']'.repeat(levels)}`,
            ) as unknown,
          },
        },
      },
    ],
  };
}

async function browserApp(
  runtime: DatabaseRuntime,
  owner: Graph,
  payloadRoot?: string,
  rawIngestTasks = 1,
) {
  const app = await buildApp({
    config: {
      ...config,
      rawIngestTasks,
      ...(payloadRoot === undefined
        ? {}
        : { agentToolPayloads: { root: payloadRoot } }),
    },
    locateAddress: (address: string) =>
      Promise.resolve({
        country: 'US',
        region: null,
        city: address === '203.0.113.7' ? 'Seattle' : 'Boston',
        source: 'dbip' as const,
        observedAt: NOW.toISOString(),
      }),
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(principalOf(owner)),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });

  async function newSource(kind: 'browser' | 'edge' | 'node') {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${owner.workspace.id}/journey-sources`,
      headers: AUTHORIZATION,
      payload: { kind, label: `${kind} source` },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{
      id: string;
      secret: string;
      hashKey: string | null;
    }>();
  }

  /** A browser call as the script sends one: JSON as text. */
  function call(body: object | string, remoteAddress?: string) {
    return app.inject({
      method: 'POST',
      url: '/ingest/browser',
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
      headers: {
        'content-type': 'text/plain;charset=UTF-8',
        origin: 'https://www.customer.example',
      },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  /**
   * One WebMCP run with its payload, as the script sends it while open: the
   * key in the query, the call as JSON text.
   */
  function payloadCall(key: string, body: object | string) {
    return app.inject({
      method: 'POST',
      url: `/ingest/browser/payloads?key=${encodeURIComponent(key)}`,
      headers: {
        'content-type': 'text/plain;charset=UTF-8',
        origin: 'https://www.customer.example',
      },
      payload: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  return { app, newSource, call, payloadCall };
}

/** A WebMCP tool run `at` ms after VIEWED, as the script records it. */
function toolRun(id: string, at: number) {
  return {
    ...pageView(id, at),
    kind: 'agent.tool.executed',
    end: VIEWED + at + 30,
    span: {
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: `${String(at).padStart(4, '0')}ad6b7169203`.slice(0, 16),
      parentSpanId: 'b7ad6b7169203331',
      kind: 'internal',
      publicEntry: false,
      subtreeSpanIds: [],
      links: [],
    },
    http: null,
    actor: {
      ...pageView(id, at).actor,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    webmcp: {
      tool: 'add_to_cart',
      outcome: 'answered',
      argumentBytes: 13,
      resultBytes: 11,
    },
  };
}

function stored(runtime: DatabaseRuntime) {
  const { db } = runtime;
  return Promise.all([
    db.selectFrom('journey_events').select(['event_id', 'surface']).execute(),
    db
      .selectFrom('journey_browser_frames')
      .select([
        'batch_id',
        'tab_id',
        'page_event_id',
        'frame_count',
        'first_ms',
        'last_ms',
      ])
      .execute(),
    db
      .selectFrom('journey_browser_fingerprints')
      .select(['fingerprint_id', 'tab_id', 'page_event_id', 'components'])
      .execute(),
  ]);
}

describe('the browser ingest route', () => {
  // Fails if either browser route inherits the server model field or strips
  // it as an unknown field and accepts the request.
  it('refuses a model name and null on both public browser routes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call, payloadCall } = await browserApp(
        runtime,
        owner,
      );
      try {
        const { secret } = await newSource('browser');
        const attempts = ['example-model', null].map((model, index) => {
          const page = pageView(`${PAGE}-${String(index)}`, 900 + index);
          const tool = toolRun(`tool-run-${String(index)}`, 1_000 + index);
          return {
            page: { ...page, actor: { ...page.actor, model } },
            tool: { ...tool, actor: { ...tool.actor, model } },
          };
        });
        const answers = await Promise.all(
          attempts.flatMap(({ page, tool }) => [
            call({
              key: secret,
              component: SCRIPT,
              tab: TAB,
              events: [page],
              behaviour: [],
              fingerprints: [],
            }),
            payloadCall(secret, {
              component: SCRIPT,
              tab: TAB,
              event: tool,
              payload: {
                request: '{}',
                response: '{}',
                requestTruncated: false,
                responseTruncated: false,
              },
            }),
          ]),
        );
        expect({
          omitted: browserEventSchema.safeParse(pageView(PAGE, 900)).success,
          supplied: attempts.map(
            ({ page }) => browserEventSchema.safeParse(page).success,
          ),
          statuses: answers.map(({ statusCode }) => statusCode),
        }).toEqual({
          omitted: true,
          supplied: [false, false],
          statuses: [400, 400, 400, 400],
        });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if browser intake defaults an omitted model to null, which the
  // linker reads as disagreement between model declarations.
  it('preserves an OTLP model when a proven browser step omits it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      try {
        const browser = await newSource('browser');
        const node = await newSource('node');
        const page = pageView(PAGE, 900);
        const captured = await call({
          key: browser.secret,
          component: SCRIPT,
          tab: TAB,
          events: [page],
          behaviour: [],
          fingerprints: [],
        });
        expect(captured.statusCode, captured.body).toBe(200);
        const start = BigInt(page.start + 10) * 1_000_000n;
        const telemetry = await app.inject({
          method: 'POST',
          url: '/ingest/otlp/v1/traces',
          headers: { authorization: `Bearer ${node.secret}` },
          payload: {
            resourceSpans: [
              {
                resource: {
                  attributes: [
                    {
                      key: 'service.name',
                      value: { stringValue: 'api.example.com' },
                    },
                    {
                      key: 'agentrail.component.name',
                      value: { stringValue: 'agentrail-node' },
                    },
                  ],
                },
                scopeSpans: [
                  {
                    spans: [
                      {
                        traceId: page.span.traceId,
                        spanId: 'c7ad6b7169203331',
                        parentSpanId: page.span.spanId,
                        name: 'model request',
                        kind: 2,
                        startTimeUnixNano: String(start),
                        endTimeUnixNano: String(start + 1_000_000n),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        });
        expect(telemetry.statusCode, telemetry.body).toBe(200);
        const linking = createJourneyLinkingService({
          database: runtime.db,
          now: () => NOW,
          engine: createJourneyLinkingEngine(),
          reportFailure: (error) => {
            throw error;
          },
        });
        const scope = {
          orgId: owner.organization.id,
          workspaceId: owner.workspace.id,
        };
        // Seed the server event in the stored format that Phase 2 will emit.
        await runtime.db
          .updateTable('journey_events')
          .set({
            event: sql`jsonb_set(event, '{actor,model}', to_jsonb(${'example-model'}::text))`,
          })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('event_id', '=', `otel:${page.span.traceId}:c7ad6b7169203331`)
          .executeTakeFirstOrThrow();
        await linking.link(scope);
        const journeys = await runtime.db
          .selectFrom('linked_journeys')
          .select(['actor_model', 'proven', 'detail'])
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .execute();
        expect(journeys).toMatchObject([
          { proven: 2, actor_model: 'example-model' },
        ]);
        const detail = linkedJourneyDetailSchema.parse(journeys[0]?.detail);
        expect(behaviourView(detail.behaviour, detail.identity)?.model).toEqual(
          {
            name: 'example-model',
            basis: 'declared',
          },
        );
      } finally {
        await app.close();
      }
    });
  });

  // Fails if the collector stops stamping a page's address, hashes it any
  // other way than a component does (it would never equal the same visitor's
  // address on an edge step), names no key for it or holds on to a replaced
  // one, answers a page with the key, or takes a page's address as part of
  // what it sent: a page retrying from another network would be refused.
  it('stamps a page’s address with the workspace’s key, and tells the page neither', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const { hashKey } = await newSource('edge');
      if (hashKey === null) throw new Error('An edge source shows the key');
      const source = await newSource('browser');
      const page = (id: string) => ({
        key: source.secret,
        component: SCRIPT,
        tab: TAB,
        // A page's own redaction, as the script names a dropped query.
        events: [
          {
            ...pageView(id, 900),
            redactions: [
              { field: 'http.path', reason: 'query_outside_allowlist' },
            ],
          },
        ],
        behaviour: [],
        fingerprints: [],
      });
      const events = async () =>
        new Map(
          (
            await runtime.db
              .selectFrom('journey_events')
              .select(['event_id', 'event'])
              .execute()
          ).map((row) => [row.event_id, row.event as unknown as LinkageEvent]),
        );

      const first = await call(page('first'), '203.0.113.7');
      expect(first.statusCode, first.body).toBe(200);
      expect(first.body).not.toContain(hashKey);
      expect((await events()).get('first')).toMatchObject({
        surface: 'browser',
        hashKeyId: await hashKeyIdOf(hashKey),
        actor: {
          egress: await keyedHash(hashKey, '203.0.113.7'),
          location: { city: 'Seattle', country: 'US', source: 'dbip' },
        },
        redactions: [
          { field: 'http.path', reason: 'query_outside_allowlist' },
          { field: 'actor.egress', reason: 'keyed_hash' },
        ],
      });

      // The same page, retried from another network: the same event.
      const retried = await call(page('first'), '198.51.100.4');
      expect(retried.statusCode, retried.body).toBe(200);
      expect(retried.json()).toMatchObject({
        events: { accepted: 0, duplicates: 1 },
      });
      expect((await events()).get('first')?.actor.egress).toBe(
        await keyedHash(hashKey, '203.0.113.7'),
      );
      expect((await events()).get('first')?.actor.location?.city).toBe(
        'Seattle',
      );
      // What the page itself sent is still held to its id.
      const changed = page('first');
      const refused = await call(
        {
          ...changed,
          events: [{ ...changed.events[0], kind: 'page.changed' }],
        },
        '198.51.100.4',
      );
      expect(refused.statusCode).toBe(409);

      const replaced = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${owner.workspace.id}/journey-hash-key`,
        headers: AUTHORIZATION,
      });
      const { hashKey: next } = replaced.json<{ hashKey: string }>();
      await call(page('second'), '203.0.113.7');
      expect((await events()).get('second')).toMatchObject({
        hashKeyId: await hashKeyIdOf(next),
        actor: { egress: await keyedHash(next, '203.0.113.7') },
      });
      await app.close();
    });
  });

  // Fails if someone gives a browser source a secret's prefix or the
  // workspace's hash key (it would go into every page), refuses a call sent
  // as text (every beacon would be lost), answers without letting the page
  // read it, or stores frames or a fingerprint without their tab and page:
  // nothing could put them back on the clock and the page they happened on.
  it("takes a page's events, frames and fingerprint as text with the source's public key, and answers any page", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');
      const body = {
        key: source.secret,
        component: SCRIPT,
        tab: TAB,
        events: [pageView(PAGE, 900)],
        behaviour: [BATCH],
        fingerprints: [FINGERPRINT],
      };

      const first = await call(body);
      const again = await call(body);
      const [events, frames, fingerprints] = await stored(runtime);
      const calls = await runtime.db
        .selectFrom('journey_ingest_calls')
        .select(['accepted', 'duplicates', 'frame_batches', 'fingerprints'])
        .orderBy('received_at')
        .orderBy('id')
        .execute();

      expect(source.secret).toMatch(/^ajp_/u);
      expect(source.hashKey).toBeNull();
      expect(first.statusCode, first.body).toBe(200);
      expect(first.headers['access-control-allow-origin']).toBe('*');
      expect(first.json()).toEqual({
        events: { accepted: 1, duplicates: 0 },
        behaviour: { accepted: 1, duplicates: 0 },
        fingerprints: { accepted: 1, duplicates: 0 },
      });
      expect(again.json()).toEqual({
        events: { accepted: 0, duplicates: 1 },
        behaviour: { accepted: 0, duplicates: 1 },
        fingerprints: { accepted: 0, duplicates: 1 },
      });
      expect(events).toEqual([{ event_id: PAGE, surface: 'browser' }]);
      expect(frames).toEqual([
        {
          batch_id: 'batch-1',
          tab_id: TAB,
          page_event_id: PAGE,
          frame_count: 3,
          first_ms: 1_000.5,
          last_ms: 1_290,
        },
      ]);
      expect(fingerprints).toEqual([
        {
          fingerprint_id: 'fingerprint-1',
          tab_id: TAB,
          page_event_id: PAGE,
          components: FINGERPRINT.components,
        },
      ]);
      expect(calls).toEqual([
        { accepted: 1, duplicates: 0, frame_batches: 1, fingerprints: 1 },
        { accepted: 0, duplicates: 1, frame_batches: 0, fingerprints: 0 },
      ]);
      await app.close();
    });
  });

  // Fails if a public key may send what only a verified component can (a
  // principal, a registration, an address or another surface would forge
  // proofs in anyone's workspace, a served marker the linker cannot read
  // would stop its journeys, and a transport, a tool or an MCP envelope
  // would name a harness and a flow), a time no step happened at (one past what a
  // date holds would break every page of journeys it is on), or a surface it
  // captures that a page cannot (coverage would show it covered); if a
  // secret works from a page, or if a browser key works where secrets send;
  // and if a refusal comes back unreadable to the page that made it.
  it("refuses from a public key whatever it may not send, and every key but a browser source's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const browser = await newSource('browser');
      const edge = await newSource('edge');
      const page = pageView(PAGE, 900);
      const forged = [
        {
          ...page,
          principal: { kind: 'user', id: 'hash-1', actingUserId: null },
        },
        {
          ...page,
          registration: { id: 'reg-1', phase: 'created', claimedBy: null },
        },
        { ...page, actor: { ...page.actor, egress: 'hash-of-an-address' } },
        {
          ...page,
          actor: {
            ...page.actor,
            location: {
              country: 'US',
              region: null,
              city: 'Forged',
              source: 'dbip',
              observedAt: NOW.toISOString(),
            },
          },
        },
        // What only an edge can know of a caller: a page claiming it would
        // name the journey's actor as it pleased.
        {
          ...page,
          actor: {
            ...page.actor,
            signature: {
              agent: 'https://chatgpt.com',
              keyId: null,
              outcome: 'verified',
            },
          },
        },
        {
          ...page,
          actor: {
            ...page.actor,
            verifiedBot: { category: 'AI Assistant', name: 'ChatGPT' },
          },
        },
        {
          ...page,
          actor: {
            ...page.actor,
            network: { asn: 1, country: 'US', ja4: null },
          },
        },
        // How a request went out: a page claiming it would name a harness.
        {
          ...page,
          actor: {
            ...page.actor,
            transport: { headerNames: 'Accept,Host', acceptEncoding: null },
          },
        },
        { ...page, http: { ...page.http, requestBytes: 1 } },
        { ...page, http: { ...page.http, responseBytes: 1 } },
        { ...page, http: { ...page.http, tool: 'search_docs' } },
        // An MCP request's envelope: only the API reads one.
        {
          ...page,
          content: {
            jsonrpcId: '1',
            isError: true,
            progressToken: null,
            capabilities: ['sampling'],
          },
        },
        { ...page, surface: 'edge' },
        { ...page, clock: 'backend' },
        {
          ...page,
          markers: {
            served: [{ value: 'not-ours', durable: false }],
            seen: [],
          },
        },
        { ...page, start: 1e100 },
        { ...page, end: 1e100 },
        { ...page, start: NOW.getTime() - 31 * DAY },
        { ...page, start: NOW.getTime() + 2 * DAY },
      ];
      const base = {
        component: SCRIPT,
        tab: TAB,
        behaviour: [],
        fingerprints: [],
      };

      for (const event of forged) {
        const refused = await call({
          ...base,
          key: browser.secret,
          events: [event],
        });
        expect(refused.statusCode, refused.body).toBe(400);
        expect(refused.headers['access-control-allow-origin']).toBe('*');
      }
      const claimsAuth = await call({
        ...base,
        component: { ...SCRIPT, surfaces: ['browser', 'auth'] },
        key: browser.secret,
        events: [page],
      });
      expect(claimsAuth.statusCode, claimsAuth.body).toBe(400);
      const secretInAPage = await call({
        ...base,
        key: edge.secret,
        events: [page],
      });
      expect(secretInAPage.statusCode, secretInAPage.body).toBe(401);
      expect(secretInAPage.headers['access-control-allow-origin']).toBe('*');
      const keyAsASecret = await app.inject({
        method: 'POST',
        url: '/ingest/events',
        headers: { authorization: `Bearer ${browser.secret}` },
        payload: { component: SCRIPT, events: [page] },
      });
      expect(keyAsASecret.statusCode, keyAsASecret.body).toBe(401);
      expect((await stored(runtime)).flat()).toEqual([]);
      await app.close();
    });
  });

  // Fails if someone excludes frame batches or fingerprints from the quota
  // or stops exposing Retry-After to a page.
  it('charges browser frames and fingerprints and exposes the quota retry delay', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      await runtime.db
        .updateTable('workspaces')
        .set({ ingest_events_per_second: 1 })
        .where('org_id', '=', owner.organization.id)
        .where('id', '=', owner.workspace.id)
        .execute();
      const { app, newSource, call } = await browserApp(
        runtime,
        owner,
        undefined,
        30,
      );
      try {
        const { secret } = await newSource('browser');
        const body = { key: secret, component: SCRIPT, tab: TAB };
        const page = await call({
          ...body,
          events: [pageView(PAGE, 900)],
          behaviour: [],
          fingerprints: [],
        });
        expect(page.statusCode, page.body).toBe(200);
        const refused = await call({
          ...body,
          events: [],
          behaviour: [BATCH],
          fingerprints: [FINGERPRINT],
        });
        expect(refused.statusCode, refused.body).toBe(429);
        const retryAfter = Number(refused.headers['retry-after']);
        expect(retryAfter).toBeGreaterThan(0);
        expect(retryAfter).toBeLessThanOrEqual(60);
        expect(refused.headers['access-control-expose-headers']).toBe(
          'Retry-After',
        );
        const [, frames, fingerprints] = await stored(runtime);
        expect(frames).toEqual([]);
        expect(fingerprints).toEqual([]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if a resent batch is taken on trust: a key anyone holds could
  // rewrite a page's behaviour under an id it had seen.
  it('refuses a batch sent again with other frames, storing nothing of that call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');
      const base = {
        key: source.secret,
        component: SCRIPT,
        tab: TAB,
        fingerprints: [],
      };
      expect(
        (await call({ ...base, events: [], behaviour: [BATCH] })).statusCode,
      ).toBe(200);

      const changed = await call({
        ...base,
        events: [pageView('page-view-2', 2_000)],
        behaviour: [{ ...BATCH, frames: [['mm', 0, 99, 99, 1, 0, 1_000.5]] }],
      });
      const [events, frames] = await stored(runtime);

      expect(changed.statusCode, changed.body).toBe(409);
      expect(events).toEqual([]);
      expect(frames.map((row) => row.frame_count)).toEqual([3]);
      await app.close();
    });
  });

  // Fails if someone refuses a page's call for a field a newer script added
  // (a page keeps the old key and takes the new script within five minutes,
  // whichever task answers it), keeps one, or stops counting them. A key
  // read from text by plain JSON.parse may be `__proto__`, which must go like
  // any other and leave nothing behind.
  it('removes fields it does not know from a page, and counts them on the call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');
      const page = pageView(PAGE, 900);

      const answer = await call({
        key: source.secret,
        component: { ...SCRIPT, newer: 1 },
        tab: TAB,
        events: [{ ...page, actor: { ...page.actor, newer: 2 } }],
        behaviour: [{ ...BATCH, newer: 3 }],
        fingerprints: [
          {
            ...(JSON.parse('{"__proto__":{"polluted":true}}') as object),
            ...FINGERPRINT,
            components: {
              ...FINGERPRINT.components,
              hardwareConcurrency: { value: 8, newer: 5 },
            },
          },
        ],
        newer: 6,
      });

      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.json()).toEqual({
        events: { accepted: 1, duplicates: 0 },
        behaviour: { accepted: 1, duplicates: 0 },
        fingerprints: { accepted: 1, duplicates: 0 },
      });
      const [[event], , [fingerprint]] = await stored(runtime);
      expect(event).toEqual({ event_id: PAGE, surface: 'browser' });
      expect(fingerprint?.components).toEqual(FINGERPRINT.components);
      expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
      expect(
        await runtime.db
          .selectFrom('journey_ingest_calls')
          .select('unknown_fields')
          .execute(),
      ).toEqual([{ unknown_fields: 6 }]);
      await app.close();
    });
  });

  // Fails if forgiving a field opens the browser route to anything else a
  // page may not send.
  it.each([
    ['a surface other than the browser', { surface: 'edge' }],
    [
      'a principal',
      { principal: { kind: 'user', id: 'hash-1', actingUserId: null } },
    ],
  ])('still refuses a page naming %s', async (_case, forged) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');

      const answer = await call({
        key: source.secret,
        component: SCRIPT,
        tab: TAB,
        events: [{ ...pageView(PAGE, 900), newer: true, ...forged }],
        behaviour: [],
        fingerprints: [],
      });

      expect(answer.statusCode, answer.body).toBe(400);
      expect(await stored(runtime)).toEqual([[], [], []]);
      await app.close();
    });
  });

  // Fails if someone lets text no store holds, or a value too deep to read
  // whole, past the checks: each would be a 500 any page could cause with
  // the public key in its own source, reported every time.
  it.each([
    ['a NUL in a tab', { tab: 'tab\u0000' }],
    ['half a surrogate pair in a tab', { tab: 'tab\ud83d' }],
    [
      'half a surrogate pair in an event',
      { events: [pageView('page\ud83d', 900)] },
    ],
    [
      'a NUL in a fingerprint value',
      {
        fingerprints: [
          { ...FINGERPRINT, components: { audio: { value: ['a\u0000b'] } } },
        ],
      },
    ],
    [
      'half a surrogate pair in a fingerprint value',
      {
        fingerprints: [
          {
            ...FINGERPRINT,
            components: { audio: { value: { nested: ['\udc00'] } } },
          },
        ],
      },
    ],
    ['a fingerprint value 33 levels deep', deepFingerprint(33)],
    ['a fingerprint value 2,000 levels deep', deepFingerprint(2_000)],
  ])(
    'refuses %s as a bad request, readable by the page',
    async (_case, bad) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const owner = await insertActiveOrganizationGraph(runtime.db);
        const { app, newSource, call } = await browserApp(runtime, owner);
        const source = await newSource('browser');

        const answer = await call({
          key: source.secret,
          component: SCRIPT,
          tab: TAB,
          events: [],
          behaviour: [],
          fingerprints: [],
          ...bad,
        });

        expect(answer.statusCode, answer.body).toBe(400);
        expect(answer.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(answer.headers['access-control-allow-origin']).toBe('*');
        expect(await stored(runtime)).toEqual([[], [], []]);
        await app.close();
      });
    },
  );

  // Fails if someone measures the depth by recursing to the bottom: a body
  // the size limit lets through nests about 30,000 levels, which would
  // overflow the stack and answer 500 from the check that exists to stop that.
  it('refuses a value as deep as the size limit lets a body be', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');
      const depth = 30_000;

      const answer = await call(
        `${JSON.stringify({
          key: source.secret,
          component: SCRIPT,
          tab: TAB,
          events: [],
          behaviour: [],
        }).slice(
          0,
          -1,
        )},"fingerprints":[{"id":"f","page":"p","components":{"audio":{"value":${'['.repeat(depth)}${']'.repeat(depth)}}}}]}`,
      );

      expect(answer.statusCode, answer.body).toBe(400);
      await app.close();
    });
  });

  it('keeps a fingerprint value nested as deep as a script may send, and takes it again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app, newSource, call } = await browserApp(runtime, owner);
      const source = await newSource('browser');
      const body = {
        key: source.secret,
        component: SCRIPT,
        tab: TAB,
        events: [],
        behaviour: [],
        ...deepFingerprint(32),
      };

      const first = await call(body);
      const again = await call(body);

      expect(first.statusCode, first.body).toBe(200);
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json()).toMatchObject({
        fingerprints: { accepted: 0, duplicates: 1 },
      });
      await app.close();
    });
  });

  // Fails if someone serves anything but the published agentrail-browser's
  // file (a build of our own, which no customer can check against npm), or
  // serves it as anything but JavaScript, which a browser that will not
  // sniff refuses to run: every pasted tag would record nothing.
  it('serves the script tag the published file, as JavaScript any page loads', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db);
      const { app } = await browserApp(runtime, owner);
      const served = await app.inject({ method: 'GET', url: '/agentrail.js' });

      expect(served.statusCode).toBe(200);
      expect(served.headers['content-type']).toBe(
        'text/javascript; charset=utf-8',
      );
      expect(served.headers['cross-origin-resource-policy']).toBe(
        'cross-origin',
      );
      expect(served.body).toMatch(
        /^\/\*! agentrail-browser \d+\.\d+\.\d+ \| Apache-2\.0 \*\/\n/,
      );
      expect(served.body).toBe(
        await readFile(
          fileURLToPath(import.meta.resolve('agentrail-browser/agentrail.js')),
          'utf8',
        ),
      );
      await app.close();
    });
  });

  // Fails if someone keeps a page's payload without its Admin's switch, lets
  // a server's secret write as a page, marks what a public key sent as
  // verified, or misplaces a part in the stored object: a member would read
  // content nobody chose to keep, or the wrong call's.
  it("keeps a page's tool payload only once its Admin turns capture on, unverified, and reads it back", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-journey-browser-payloads',
        orgExternalAuthId: 'external-journey-browser-payloads-org',
      });
      const root = await mkdtemp(join(tmpdir(), 'agent-tool-payloads-'));
      const { app, newSource, payloadCall } = await browserApp(
        runtime,
        owner,
        root,
      );
      try {
        const browser = await newSource('browser');
        const edge = await newSource('edge');
        const body = (id: string) => ({
          component: SCRIPT,
          tab: TAB,
          event: toolRun(id, 1_000),
          payload: {
            request: '{"sku":"A-1"}',
            response: '{"ok":true}',
            requestTruncated: false,
            responseTruncated: true,
          },
        });

        const refused = await payloadCall(edge.secret, body('run-edge'));
        expect(refused.statusCode).toBe(401);

        const off = await payloadCall(browser.secret, body('run-off'));
        expect(off.statusCode, off.body).toBe(200);
        expect(off.json()).toMatchObject({ payloads: { kept: 0, dropped: 0 } });

        const on = await app.inject({
          method: 'PUT',
          url: `/v1/workspaces/${owner.workspace.id}/journey-sources/${browser.id}/payload-capture`,
          headers: AUTHORIZATION,
          payload: { payloadCapture: true },
        });
        expect(on.statusCode, on.body).toBe(200);
        const kept = await payloadCall(browser.secret, body('run-on'));
        expect(kept.statusCode, kept.body).toBe(200);
        expect(kept.json()).toMatchObject({
          payloads: { kept: 1, dropped: 0 },
        });

        const calls = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${owner.workspace.id}/agent-tools/calls?surface=webmcp&period=24h`,
          headers: AUTHORIZATION,
        });
        expect(calls.statusCode, calls.body).toBe(200);
        const items = calls.json<{
          items: { eventId: string; hasPayload: boolean; verified: boolean }[];
        }>().items;
        expect(
          items.map(({ eventId, hasPayload, verified }) => ({
            eventId,
            hasPayload,
            verified,
          })),
        ).toEqual(
          expect.arrayContaining([
            { eventId: 'run-off', hasPayload: false, verified: false },
            { eventId: 'run-on', hasPayload: true, verified: false },
          ]),
        );
        const payload = await app.inject({
          method: 'GET',
          url: `/v1/workspaces/${owner.workspace.id}/agent-tools/calls/run-on/payload`,
          headers: AUTHORIZATION,
        });
        expect(payload.statusCode, payload.body).toBe(200);
        expect(payload.json()).toMatchObject({
          state: 'available',
          request: '{"sku":"A-1"}',
          response: '{"ok":true}',
          requestTruncated: false,
          responseTruncated: true,
          verified: false,
        });
      } finally {
        await app.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  // Fails if someone reads the payload route's body before its key again:
  // anyone may send to it, and a sender naming no source would have a
  // mebibyte parsed and checked before being refused. Fails too if the
  // route takes more than a mebibyte from a page again.
  it("refuses a payload call by its key before reading its body, and a known key's call past a mebibyte", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const owner = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-journey-browser-payload-key',
        orgExternalAuthId: 'external-journey-browser-payload-key-org',
      });
      const { app, newSource, payloadCall } = await browserApp(runtime, owner);
      try {
        const browser = await newSource('browser');
        // Two mebibytes that are no call at all.
        const large = 'x'.repeat(2 * 1024 * 1024);
        const unknown = await payloadCall(`ajs_${'u'.repeat(43)}`, large);
        expect(unknown.statusCode, unknown.body).toBe(401);
        expect(unknown.json()).toMatchObject({
          message:
            'This source secret is not valid. Send events with the secret of a source that has not been revoked.',
        });
        expect(unknown.headers['access-control-allow-origin']).toBe('*');
        const known = await payloadCall(browser.secret, large);
        expect(known.statusCode, known.body).toBe(413);
      } finally {
        await app.close();
      }
    });
  });
});
