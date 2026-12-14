import { randomUUID } from 'node:crypto';
import diagnostics from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sql, type DatabaseRuntime } from '@agentrail/db';
import { linkJourneys } from '@agentrail/journey-linker';
import {
  CONTENT_LIMITS,
  SESSION_IDENTIFIED,
  browserEventSchema,
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { hashKeyIdOf, keyedHash } from 'agentrail-core';
import { describe, expect, it } from 'vitest';

import {
  createBackendJourneyRecorder,
  journeyArrivals,
  type JourneyArrivals,
} from '../../src/adapters/agentrail/backend-journey-recorder.js';
import { limitJourneyShadow } from '../../src/adapters/agentrail/shadow-admission.js';
import type { VerifiedExternalAuthEvent } from '../../src/ports/external-auth.js';
import { buildApp } from '../../src/app.js';
import {
  ConfigurationError,
  TokenClaimsRefusedError,
} from '../../src/errors/index.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import type { IpLocationLookup } from '../../src/ports/ip-location.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { BackendJourneyRecorder } from '../../src/ports/backend-journey-recorder.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const WEB_ORIGIN = 'http://localhost:3000';
const FEEDBACK_HOST = 'feedback.test';
const API_HOST = 'api.agentrail.test';
const MCP_HOST = 'mcp.agentrail.test';
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const PARENT_SPAN_ID = 'b7ad6b7169203331';
const FIRST_PARTY_SECRET = 'first-party-secret-of-the-recorder-test';
/**
 * When WorkOS's events happened: now, since the collector refuses a time a
 * month old, and one value, since a repeated delivery must be the same event.
 */
const DELIVERED_AT = new Date().toISOString();

const issued = {
  tokenId: 'token-journey-recorder-test',
  issuedAt: new Date('2026-11-02T00:00:00.000Z'),
  expiresAt: new Date('2026-11-02T01:00:00.000Z'),
};

const principals: Record<string, AuthenticatedPrincipal> = {
  // An MCP host acting for the workspace's Admin.
  app: {
    mode: 'connected_app',
    readOnly: false,
    caller: { type: 'app', ref: 'client_recorder_test', interface: 'mcp' },
    authority: { externalAuthUserId: 'user_recorder_test' },
    externalAuthOrgId: 'org_recorder_test',
    externalAuthSessionId: 'consent_recorder_test',
    ...issued,
  },
  // An agent registration the Admin claimed, on the HTTP API.
  agent: {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: 'registration_recorder_test' },
    authority: { externalAuthUserId: 'user_recorder_test' },
    externalAuthOrgId: 'org_recorder_test',
    scopes: ['product:access'],
    ...issued,
  },
  // The same Admin, signed in to the web app.
  human: {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: 'user_recorder_test' },
    authority: { externalAuthUserId: 'user_recorder_test' },
    externalAuthOrgId: 'org_recorder_test',
    externalAuthSessionId: 'session_recorder_test',
    ...issued,
  },
  // Someone WorkOS says is another person, so the API refuses their bootstrap.
  stranger: {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: 'user_with_another_identity' },
    authority: { externalAuthUserId: 'user_with_another_identity' },
    externalAuthOrgId: 'org_recorder_test',
    externalAuthSessionId: 'session_of_the_stranger',
    ...issued,
  },
  // An operator signed in as the Admin.
  operator: {
    mode: 'impersonated_user',
    caller: { type: 'support', ref: 'operator_recorder_test' },
    authority: { externalAuthUserId: 'user_recorder_test' },
    externalAuthOrgId: 'org_recorder_test',
    externalAuthSessionId: 'session_of_the_operator',
    ...issued,
  },
};

/** The MCP server's tools need simulations' settings to be built. */
async function configWith(
  journeyRecorder?: ApiConfig['journeyRecorder'],
): Promise<ApiConfig> {
  return {
    appEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    corsAllowedOrigins: [WEB_ORIGIN],
    database: {
      connectionString: 'postgresql://unused',
      maxConnections: 1,
      connectionTimeoutMs: 1_000,
      idleTimeoutMs: 1_000,
    },
    simulations: {
      timeBudgetSeconds: 60,
      leaseSeconds: 60,
      maxAttempts: 1,
      runTokenSecret: 'r'.repeat(48),
      runnerSecret: 's'.repeat(48),
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://credential-gateway.test:3002',
      recordRoot: await mkdtemp(join(tmpdir(), 'argus-recorder-records-')),
      recordStorageProfile: 'local',
    },
    feedback: { publicUrl: `https://${FEEDBACK_HOST}`, host: FEEDBACK_HOST },
    ...(journeyRecorder ? { journeyRecorder } : {}),
  };
}

function appFor(
  runtime: DatabaseRuntime,
  config: ApiConfig,
  telemetry?: Telemetry,
  locateAddress?: IpLocationLookup,
  shadowJourneyRecorder?: BackendJourneyRecorder,
) {
  return buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    ...(telemetry ? { telemetry } : {}),
    ...(locateAddress ? { locateAddress } : {}),
    ...(shadowJourneyRecorder ? { shadowJourneyRecorder } : {}),
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: (token) => {
          if (token === 'expired')
            return Promise.reject(
              new TokenClaimsRefusedError('A person’s session ran out'),
            );
          const found = principals[token];
          return found
            ? Promise.resolve(found)
            : Promise.reject(new Error(`unexpected token ${token}`));
        },
      },
      agentCredentialValidator: {
        validateCredential: () =>
          Promise.resolve({
            credentialStatus: 'valid',
            registrationId: 'registration_recorder_test',
            externalAuthOrgId: 'org_recorder_test',
            registrationStatus: 'verified',
          }),
      },
      externalAuth: createExternalAuthStub({
        connectApplicationName: () => Promise.resolve('Recorder test host'),
        getUser: (externalAuthId) =>
          Promise.resolve({
            externalAuthId:
              externalAuthId === 'user_with_another_identity'
                ? 'user_with_yet_another_identity'
                : externalAuthId,
            email: 'admin@recorder.test',
            emailVerified: true,
            updatedAt: new Date(),
          }),
      }),
      identityMirror: createExternalAuthStub({
        // What the WorkOS adapter makes of the signed body, checked unsigned.
        verifyWebhook: ({ payload }) =>
          Promise.resolve(
            verifiedEventOf(
              JSON.parse(Buffer.from(payload).toString()) as Delivered,
            ),
          ),
      }),
      authEventPublisher: {
        publish: () => Promise.resolve({ acceptedEventId: 'accepted' }),
      },
      mcp: {
        resource: `https://${MCP_HOST}/mcp`,
        readOnlyResource: `https://${MCP_HOST}/mcp/readonly`,
        authorizationServer: 'https://example.authkit.test/',
        allowedOrigins: [WEB_ORIGIN],
        webAppUrl: WEB_ORIGIN,
        cliEnvironment: null,
      },
    },
  });
}

/** An address the test's own server listens on, as the collector's origin. */
function originOf(server: Server | { server: Server }): string {
  const listening = 'server' in server ? server.server : server;
  const { port } = listening.address() as AddressInfo;
  return `http://127.0.0.1:${String(port)}`;
}

interface Delivered {
  readonly id: string;
  readonly event: string;
  readonly createdAt: string;
  readonly data: Record<string, unknown>;
}

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('expected a string');
  return value;
};

/**
 * The provider-neutral event produced by the external auth adapter for each
 * delivery these tests send: a registration created, a
 * claim completed, any other registration event, and a session.
 */
function verifiedEventOf(delivered: Delivered): VerifiedExternalAuthEvent {
  const { data } = delivered;
  const base = {
    externalEventId: delivered.id,
    createdAt: new Date(delivered.createdAt),
  };
  if (delivered.event === 'session.created') {
    return {
      ...base,
      eventType: 'session.created',
      resource: {
        resourceType: 'session',
        externalAuthId: text(data.id),
        externalUserId: text(data.userId),
        externalOrgId: text(data.organizationId),
        status: 'active',
        impersonator:
          (data.impersonator as
            { email: string; reason: string } | undefined) ?? null,
        ipAddress: text(data.ipAddress),
        userAgent: text(data.userAgent),
        updatedAt: new Date(text(data.updatedAt)),
      },
    };
  }
  if (delivered.event === 'agent.registration.created') {
    return {
      ...base,
      eventType: 'agent.registration.created',
      resource: {
        resourceType: 'agent_registration',
        externalAuthId: text(data.id),
        externalOrgId: text(data.organization_id),
        status: 'unverified',
        kind: 'anonymous',
        updatedAt: new Date(text(data.updated_at)),
      },
    };
  }
  if (delivered.event === 'agent.registration.claim.completed') {
    const claimedBy = data.claimed_by as {
      user_id: string;
      organization_id: string;
    };
    return {
      ...base,
      eventType: 'agent.registration.claim.completed',
      resource: {
        resourceType: 'agent_registration',
        externalAuthId: text(data.agent_registration_id),
        externalOrgId: claimedBy.organization_id,
        externalUserId: claimedBy.user_id,
        status: 'verified',
        updatedAt: new Date(text(data.updated_at)),
      },
    };
  }
  if (delivered.event === 'agent.registration.refreshed') {
    return {
      ...base,
      eventType: 'agent.registration.refreshed',
      resource: {
        resourceType: 'agent_registration',
        externalAuthId: text(data.agent_registration_id),
        updatedAt: base.createdAt,
      },
    };
  }
  throw new Error(`no test mapping for ${delivered.event}`);
}

/** A delivery of one WorkOS event to the auth webhook. */
function deliver(
  api: Awaited<ReturnType<typeof appFor>>,
  event: Record<string, unknown>,
) {
  return api.inject({
    method: 'POST',
    url: '/webhooks/workos',
    headers: {
      host: API_HOST,
      'content-type': 'application/json',
      'workos-signature': 'unchecked-in-this-test',
    },
    payload: JSON.stringify({
      createdAt: DELIVERED_AT,
      ...event,
    }),
  });
}

function storedEvents(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('journey_events')
    .select('event')
    .orderBy('start_ms')
    .execute();
}

/**
 * What the recorder took of the wire from the first test's calls, and that
 * none of what it must leave out reached any event.
 */
function expectWireFacts(events: readonly LinkageEvent[]) {
  const toolCalls = events.filter((event) => event.kind === 'tool.call');
  const toolCall = toolCalls.find(
    (event) => event.http?.tool === 'no_such_tool',
  );
  expect(toolCall?.actor).toMatchObject({
    client: 'Claude Desktop',
    clientVersion: '1',
    protocol: 'v'.repeat(64),
    transport: { acceptEncoding: 'identity' },
  });
  // Exactly what was sent, in the order it was sent, names only.
  expect(toolCall?.actor.transport?.headerNames.split(',')).toEqual([
    'host',
    'accept',
    'content-type',
    'authorization',
    'mcp-protocol-version',
    'mcp-method',
    'accept-encoding',
    'user-agent',
    'content-length',
  ]);
  expect(toolCall?.http?.requestBytes).toBeGreaterThan(0);
  expect(toolCall?.http?.responseBytes).toBeGreaterThan(0);
  expect(toolCalls.map((event) => event.http?.tool ?? null)).toContain(null);
  const stored = JSON.stringify(events);
  for (const secret of [
    'an-argument-the-caller-typed',
    'a name that is text',
    'utm_source',
    'Bearer',
    '203.0.113.9',
    'Root=1',
  ])
    expect(stored).not.toContain(secret);
}

function shadowRecorder(): BackendJourneyRecorder & {
  readonly started: number;
} {
  let started = 0;
  return {
    get started() {
      return started;
    },
    recordArrivals: () => undefined,
    begin: () => {
      started += 1;
      return { run: (work) => work() };
    },
    wrapTool:
      (_name, handler) =>
      (...args) =>
        Promise.resolve(handler(...args)),
    outsideCapture: (work) => work(),
    shutdown: () => Promise.resolve(),
  };
}

/**
 * What agentrail-node does as each request reaches a server: asks
 * `ignoreIncomingRequest`, then hands the shadow its response. Real sockets
 * only: an injected request reaches no server.
 */
function arriveLikeTheSdk(
  arrivals: JourneyArrivals,
  answering: (
    request: IncomingMessage,
    response: ServerResponse,
  ) => void = () => undefined,
): { recorded: string[]; stop(): void } {
  const recorded: string[] = [];
  const onStart = (message: unknown) => {
    const { request, response } = message as {
      request: IncomingMessage;
      response: ServerResponse;
    };
    if (!arrivals.ignoreIncomingRequest(request))
      recorded.push(`${request.method ?? ''} ${request.url ?? ''}`);
    answering(request, response);
  };
  diagnostics.subscribe('http.server.request.start', onStart);
  return {
    recorded,
    stop: () => {
      diagnostics.unsubscribe('http.server.request.start', onStart);
    },
  };
}

/** A collector that takes every call: the canonical recorder needs one to send to. */
async function acceptingCollector(): Promise<Server> {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

describe('the journey recorder', () => {
  it('requires canonical recording for an injected shadow recorder', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await expect(
        buildApp({
          config: await configWith(undefined),
          database: { ...runtime, close: () => Promise.resolve() },
          shadowJourneyRecorder: shadowRecorder(),
        }),
      ).rejects.toBeInstanceOf(ConfigurationError);
    });
  });

  // Fails if someone records the web app's own calls, a signed-in person's,
  // the collector's routes, probes or the feedback hostname; takes the host
  // from X-Forwarded-Host; sends an address, a principal or a query as it
  // came; reuses the caller's span id or drops its parent; records a claimed
  // agent as no one, or keys it by anything but its registration; takes
  // an MCP method as the client wrote it, so one refused value drops every
  // event sent with it; drops what the classifier reads of the caller (the
  // MCP client's own name and version, the protocol version, the Accept,
  // the fetch metadata, a signature claim, how the request was written);
  // records a signature claim the API never checked as anything but
  // unchecked; takes a tool's arguments or a name that is no name; or lets a
  // proxy's header name, a header's value or a query reach the event.
  it.each([false, true])('captures only agents (shadow %s)', async (shadow) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      // The collector: Agentrail's own workspace, with a node source.
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      expect(created.statusCode, created.body).toBe(201);
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();

      const shadowBackend = shadowRecorder();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
        undefined,
        undefined,
        shadow ? shadowBackend : undefined,
      );
      const discovery = await api.inject({
        method: 'GET',
        url: '/openapi.json?utm_source=llms',
        headers: {
          host: API_HOST,
          'x-forwarded-host': 'evil.test',
          traceparent: `00-${TRACE_ID}-${PARENT_SPAN_ID}-01`,
          'user-agent': 'Claude-User/1.0',
          accept: 'text/markdown, */*',
          // A Web Bot Auth claim, which the API records and does not check.
          'signature-agent': 'sig="https://chatgpt.com"',
          'signature-input':
            'sig=("@authority" "signature-agent";key="sig");created=1762000000;expires=1762000600;keyid="ba3e64==";tag="web-bot-auth"',
          signature: 'sig=:AAAA:',
        },
      });
      expect(discovery.statusCode).toBe(200);
      // The metadata a refused client is pointed to, which is discovery too.
      await api.inject({
        method: 'GET',
        url: '/.well-known/oauth-protected-resource/mcp',
        headers: { host: MCP_HOST },
      });
      const listed = await api.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          host: MCP_HOST,
          authorization: 'Bearer app',
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/list',
        },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {
            // The per-request envelope MCP 2026-07-28 requires with the header.
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientCapabilities': {},
              'io.modelcontextprotocol/clientInfo': {
                name: 'Claude Desktop',
                version: '1.2.3',
              },
            },
          },
        },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      const mcp = (headers: Record<string, string>, payload: object) =>
        api.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            host: MCP_HOST,
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            ...headers,
          },
          payload,
        });
      // A protocol version longer than the collector takes, and a client
      // name whose cut would fall inside an emoji: both recorded, cut, and
      // the call that carries them taken.
      await mcp(
        {
          authorization: 'Bearer app',
          'mcp-protocol-version': 'v'.repeat(100),
          'mcp-method': 'tools/call',
          'x-forwarded-for': '203.0.113.9',
          'x-amzn-trace-id': 'Root=1-a-trace',
          'accept-encoding': 'identity',
        },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'no_such_tool',
            arguments: { query: 'an-argument-the-caller-typed' },
            _meta: {
              'io.modelcontextprotocol/clientInfo': {
                name: 'Claude Desktop',
                version: '1',
              },
            },
          },
        },
      );
      // A tool's name that is no name: the call is recorded, the name not.
      await mcp(
        { authorization: 'Bearer app', 'mcp-method': 'tools/call' },
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: '{"query":"a name that is text"}', arguments: {} },
        },
      );
      // No token, and a method no MCP client writes: refused at once; its
      // client's name, cut where the collector's limit falls inside an
      // emoji, is recorded whole up to the character before.
      const garbled = await mcp(
        {},
        {
          jsonrpc: '2.0',
          id: 3,
          method: '\u0000',
          params: {
            _meta: {
              'io.modelcontextprotocol/clientInfo': {
                name: `${'n'.repeat(127)}😀`,
              },
            },
          },
        },
      );
      expect(garbled.statusCode).toBe(400);
      // A NUL in the client's name: the API refuses the request, and the
      // recorder records it with no name, so the call carrying it is taken.
      const nul = await mcp(
        {},
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/list',
          params: {
            _meta: {
              'io.modelcontextprotocol/clientInfo': { name: 'bad\u0000name' },
            },
          },
        },
      );
      expect(nul.statusCode).toBe(400);
      const asAgent = await api.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: {
          host: API_HOST,
          authorization: 'Bearer agent',
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'cors',
          'sec-fetch-dest': 'empty',
        },
      });
      expect(asAgent.statusCode, asAgent.body).toBeLessThan(500);
      const unrecorded = [
        // A person in the web app.
        {
          url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          headers: { host: API_HOST, authorization: 'Bearer human' },
        },
        // One of our pages, whose call carries no trace to join it by.
        {
          url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          headers: { host: API_HOST, origin: WEB_ORIGIN },
        },
        // Another company's agent, on the feedback hostname.
        { url: '/v1/feedback/acme', headers: { host: FEEDBACK_HOST } },
        { url: '/health', headers: { host: API_HOST } },
      ];
      await Promise.all(
        unrecorded.map((request) => api.inject({ method: 'GET', ...request })),
      );
      // The collector's own route, which every send reaches.
      await api.inject({
        method: 'POST',
        url: '/ingest/events',
        headers: { host: API_HOST, authorization: 'Bearer ajs_not-a-source' },
        payload: { component: {}, events: [] },
      });
      // Waits for every send under way.
      await api.close();
      if (shadow) expect(shadowBackend.started).toBeGreaterThan(0);
      await collector.close();

      const events = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      const hashed = (value: string) => keyedHash(hashKey, value);
      expect(events.map((event) => event.kind).sort()).toEqual([
        'http.discovery',
        'http.discovery',
        'http.request',
        'mcp.request',
        'mcp.tools/list',
        'mcp.tools/list',
        'tool.call',
        'tool.call',
      ]);
      expect(
        events
          .filter(
            (event) =>
              event.kind === 'mcp.tools/list' && event.principal === null,
          )
          .map((event) => event.actor.client),
      ).toEqual([null]);
      const read = events.find((event) => event.http?.path === '/openapi.json');
      const called = events.find(
        (event) => event.kind === 'mcp.tools/list' && event.principal !== null,
      );
      expect(read).toMatchObject({
        surface: 'http',
        kind: 'http.discovery',
        clock: 'backend',
        emittedBy: 'argus',
        hashKeyId: await hashKeyIdOf(hashKey),
        http: {
          method: 'GET',
          host: API_HOST,
          path: '/openapi.json',
          status: 200,
          requestBytes: 0,
          tool: null,
        },
        actor: {
          egress: await hashed('127.0.0.1'),
          userAgent: 'Claude-User/1.0',
          client: null,
          clientVersion: null,
          protocol: null,
          accept: 'text/markdown, */*',
          fetchMetadata: null,
          network: null,
          signature: {
            agent: 'https://chatgpt.com',
            keyId: 'ba3e64==',
            outcome: 'unchecked',
          },
          verifiedBot: null,
          transport: { acceptEncoding: null },
        },
        principal: null,
        span: {
          traceId: TRACE_ID,
          parentSpanId: PARENT_SPAN_ID,
          publicEntry: true,
        },
      });
      expect(read?.span?.spanId).not.toBe(PARENT_SPAN_ID);
      expect(read?.actor.transport?.headerNames.split(',')).not.toContain(
        'x-forwarded-host',
      );
      expect(read?.http?.responseBytes).toBeGreaterThan(0);
      expect(read?.redactions).toContainEqual({
        field: 'http.path',
        reason: 'query_outside_allowlist',
      });
      expect(called).toMatchObject({
        surface: 'mcp',
        kind: 'mcp.tools/list',
        http: { method: 'POST', host: MCP_HOST, path: '/mcp', status: 200 },
        actor: {
          // The app's own name, never the client id its consent checked.
          client: 'Claude Desktop',
          clientVersion: '1.2.3',
          protocol: '2026-07-28',
          accept: 'application/json, text/event-stream',
          fetchMetadata: null,
          network: null,
          signature: null,
          verifiedBot: null,
        },
        principal: {
          kind: 'oauth_client',
          id: await hashed('client_recorder_test:consent_recorder_test'),
          actingUserId: await hashed('user_recorder_test'),
          // An app's id, not a person's: kept as the token named it.
          client: 'client_recorder_test',
        },
        span: { parentSpanId: null },
      });
      expect(called?.span?.traceId).not.toBe(TRACE_ID);
      expectWireFacts(events);
      const unnamed = events.find((event) => event.kind === 'mcp.request');
      expect(unnamed).toMatchObject({
        principal: null,
        http: { status: 400 },
      });
      expect(unnamed?.actor.client).toBe('n'.repeat(127));
      expect(
        events.find((event) => event.http?.path.startsWith('/v1/')),
      ).toMatchObject({
        principal: {
          kind: 'agent_registration',
          id: await hashed('registration_recorder_test'),
          actingUserId: await hashed('user_recorder_test'),
        },
        actor: {
          client: null,
          clientVersion: null,
          protocol: null,
          accept: null,
          fetchMetadata: { site: 'cross-site', mode: 'cors', dest: 'empty' },
          network: null,
          signature: null,
          verifiedBot: null,
        },
      });
    });
  });

  // Fails if someone records a call whose token ran out from our page (it
  // has no principal, and a `traceparent` like every call of the page),
  // records a page's call that has no valid trace to join it by, or stops
  // recording the anonymous call the trace joins, or the trace rule stops
  // proving that join.
  it('records the anonymous call of one of our pages, by its trace, and none whose session ran out', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      const page = { host: API_HOST, origin: WEB_ORIGIN };
      const traced = { traceparent: `00-${TRACE_ID}-${PARENT_SPAN_ID}-01` };
      const sources = `/v1/workspaces/${graph.workspace.id}/journey-sources`;
      const answers = await Promise.all(
        [
          { url: '/openapi.json', headers: { ...page, ...traced } },
          // A person whose session ran out.
          {
            url: sources,
            headers: { ...page, ...traced, authorization: 'Bearer expired' },
          },
          // No trace to join it by: none at all, and one that is not valid.
          { url: '/openapi.json?none', headers: page },
          {
            url: '/openapi.json?invalid',
            headers: { ...page, traceparent: `00-${TRACE_ID}-not-a-span-01` },
          },
          {
            url: '/openapi.json?zero',
            headers: {
              ...page,
              traceparent: `00-${TRACE_ID}-${'0'.repeat(16)}-01`,
            },
          },
        ].map((request) => api.inject({ method: 'GET', ...request })),
      );
      expect(answers.map((answer) => answer.statusCode)).toEqual([
        200, 401, 200, 200, 200,
      ]);
      await api.close();
      await collector.close();

      const stored = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        principal: null,
        http: { path: '/openapi.json' },
        span: { traceId: TRACE_ID, parentSpanId: PARENT_SPAN_ID },
      });

      // The span the script recorded for that call, as a page sends it.
      const pageCall = linkageEventSchema.parse({
        ...browserEventSchema.parse({
          schemaVersion: 1,
          id: 'page-call',
          surface: 'browser',
          kind: 'http.client',
          start: (stored[0]?.start ?? 0) - 5,
          end: (stored[0]?.start ?? 0) + 5,
          clock: 'browser',
          emittedBy: 'argus',
          resource: { serviceName: 'site', serviceInstanceId: 'tab' },
          span: {
            traceId: TRACE_ID,
            spanId: PARENT_SPAN_ID,
            parentSpanId: null,
            kind: 'client',
            publicEntry: false,
            subtreeSpanIds: [],
            links: [],
          },
          session: { id: 'visit', previousId: null },
          http: null,
          actor: { egress: null, userAgent: 'Chrome', client: null },
          principal: null,
          registration: null,
          markers: { served: [], seen: [] },
          redactions: [],
        }),
        tenant: stored[0]?.tenant,
        observedAt: stored[0]?.observedAt,
        hashKeyId: null,
      });
      const linked = linkJourneys({
        tenant: pageCall.tenant,
        events: [pageCall, ...stored],
      });
      expect(linked.journeys).toHaveLength(1);
      expect(linked.links).toEqual([
        expect.objectContaining({ rule: 'trace', status: 'active' }),
      ]);
    });
  });

  // Fails if someone records only the bootstrap of a signed-in person's calls
  // (a customer's identity rides on ordinary calls), records more than the
  // first of a page's (a polling page would take its trace past the bound
  // and lose every step), records one with no valid trace to join it by,
  // takes a refused call's place in a page's first, one the API refused, or an operator's, or
  // hashes the person differently from their sign-in (the page would name
  // someone no sign-in or agent shares), or stops marking the step as one
  // that names a session, which inference would then read as any request.
  it('names a signed-in session by any call its page makes, and by nothing else', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        userEmail: 'admin@recorder.test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      const page = { host: API_HOST, origin: WEB_ORIGIN };
      const traced = { traceparent: `00-${TRACE_ID}-${PARENT_SPAN_ID}-01` };
      const otherPage = {
        traceparent: `00-${'b'.repeat(32)}-${PARENT_SPAN_ID}-01`,
      };
      const thirdPage = {
        traceparent: `00-${'c'.repeat(32)}-${PARENT_SPAN_ID}-01`,
      };
      const bootstrap = '/v1/auth/bootstrap';
      const post = (headers: Record<string, string>) =>
        api.inject({ method: 'POST', url: bootstrap, headers });
      const signedIn = { ...page, authorization: 'Bearer human' };
      const statuses = [
        // A person's own page, its trace, an answer: the bootstrap...
        await post({ ...signedIn, ...traced }),
        // No trace to join it by: none, and one that is not valid.
        await post(signedIn),
        await post({
          ...signedIn,
          traceparent: `00-${TRACE_ID}-not-a-span-01`,
        }),
        // The API refused it: it names nobody.
        await post({ ...page, ...traced, authorization: 'Bearer stranger' }),
        // An operator signed in as the Admin is answered, and is not them.
        await post({ ...page, ...traced, authorization: 'Bearer operator' }),
        // ...and any other call of another page, answered with any 2xx,
        await api.inject({
          method: 'POST',
          url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          headers: { ...signedIn, ...otherPage },
          payload: { kind: 'node', label: 'Created from a page' },
        }),
        // ...and only the first of a page's calls: this is that page again.
        await api.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          headers: { ...signedIn, ...otherPage },
        }),
        // A refused call does not use a page's first: this page's next does.
        await api.inject({
          method: 'GET',
          url: `/v1/workspaces/${randomUUID()}/journey-sources`,
          headers: { ...signedIn, ...thirdPage },
        }),
        await api.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          headers: { ...signedIn, ...thirdPage },
        }),
      ].map((answer) => answer.statusCode);
      expect(statuses).toEqual([200, 200, 200, 409, 200, 201, 200, 404, 200]);
      await api.close();
      await collector.close();

      const stored = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      expect(stored).toHaveLength(3);
      const named = {
        surface: 'http',
        kind: SESSION_IDENTIFIED,
        session: null,
        principal: {
          kind: 'user',
          id: await keyedHash(hashKey, 'user_recorder_test'),
          actingUserId: null,
        },
      };
      const sent = (trace: string) =>
        stored.find((event) => event.span?.traceId === trace);
      expect(sent(TRACE_ID)).toMatchObject({
        ...named,
        span: { traceId: TRACE_ID, parentSpanId: PARENT_SPAN_ID },
        http: { method: 'POST', path: bootstrap, status: 200 },
      });
      expect(sent('b'.repeat(32))).toMatchObject({
        ...named,
        http: {
          method: 'POST',
          path: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          status: 201,
        },
      });
      expect(sent('c'.repeat(32))).toMatchObject({
        ...named,
        http: {
          method: 'GET',
          path: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
          status: 200,
        },
      });
    });
  });

  // Fails if someone hashes a registration, the person who claimed it or a
  // sign-in's user with another key or input than the calls they join: the
  // ids stop matching and nothing joins, with no error anywhere. Also fails
  // if a raw id reaches the collector, a repeated delivery stops being one
  // step, or an operator's session is taken for the person's.
  it('records WorkOS events as steps, hashed as the calls they join are', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      let lookups = 0;
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
        undefined,
        () => {
          const observation = lookups++;
          return Promise.resolve({
            country: 'US',
            region: null,
            city: observation === 0 ? 'Seattle' : 'Boston',
            source: 'dbip',
            observedAt: new Date(
              Date.parse(DELIVERED_AT) + observation * 1_000,
            ).toISOString(),
          });
        },
      );
      const registered = {
        id: 'event_registered',
        event: 'agent.registration.created',
        data: {
          id: 'registration_recorder_test',
          organization_id: 'org_recorder_test',
          status: 'unverified',
          kind: 'anonymous',
          updated_at: DELIVERED_AT,
        },
      };
      const session = {
        object: 'session',
        id: 'session_recorder_test',
        userId: 'user_recorder_test',
        organizationId: 'org_recorder_test',
        status: 'active',
        ipAddress: '203.0.113.9',
        userAgent: 'Mozilla/5.0 Chrome/141.0',
        updatedAt: DELIVERED_AT,
      };
      const deliveries = [
        registered,
        // WorkOS delivers it again: the same step.
        registered,
        { id: 'event_signed_in', event: 'session.created', data: session },
        { id: 'event_signed_in', event: 'session.created', data: session },
        {
          id: 'event_support',
          event: 'session.created',
          data: {
            ...session,
            id: 'session_support',
            impersonator: { email: 'staff@example.com', reason: 'A ticket' },
          },
        },
        {
          id: 'event_claimed',
          event: 'agent.registration.claim.completed',
          data: {
            agent_registration_id: 'registration_recorder_test',
            claimed_by: {
              user_id: 'user_recorder_test',
              organization_id: 'org_recorder_test',
            },
            updated_at: DELIVERED_AT,
          },
        },
        // Names no phase the engine has.
        {
          id: 'event_refreshed',
          event: 'agent.registration.refreshed',
          data: { agent_registration_id: 'registration_recorder_test' },
        },
      ];
      for (const delivery of deliveries)
        expect((await deliver(api, delivery)).statusCode).toBe(200);
      const called = await api.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { host: API_HOST, authorization: 'Bearer agent' },
      });
      expect(called.statusCode).toBeLessThan(500);
      await api.close();
      await collector.close();

      const stored = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      const hashed = (value: string) => keyedHash(hashKey, value);
      const auth = stored.filter((event) => event.surface === 'auth');
      expect(auth.map((event) => event.kind).sort()).toEqual([
        'agent.registration',
        'agent.registration',
        'session.created',
      ]);
      const call = stored.find((event) => event.surface === 'http');
      expect(call?.principal).toEqual({
        kind: 'agent_registration',
        id: await hashed('registration_recorder_test'),
        actingUserId: await hashed('user_recorder_test'),
      });
      const claim = auth.find(
        (event) => event.registration?.phase === 'claim_completed',
      );
      const signedIn = auth.find((event) => event.kind === 'session.created');
      // A later lookup/database revision must not turn the same webhook into
      // a conflicting event or replace its first captured location.
      expect(signedIn?.actor.location).toEqual({
        country: 'US',
        region: null,
        city: 'Seattle',
        source: 'dbip',
        observedAt: DELIVERED_AT,
      });
      const duplicates = await runtime.db
        .selectFrom('journey_ingest_calls')
        .select(sql<number>`sum(duplicates)::int`.as('count'))
        .where('org_id', '=', graph.organization.id)
        .where('workspace_id', '=', graph.workspace.id)
        .executeTakeFirstOrThrow();
      expect(duplicates.count).toBe(2);
      // The registration rule and the people check read these by equality.
      expect(claim?.registration).toEqual({
        id: call?.principal?.id,
        phase: 'claim_completed',
        claimedBy: call?.principal?.actingUserId,
      });
      expect(signedIn).toMatchObject({
        surface: 'auth',
        clock: 'third_party',
        end: null,
        principal: {
          kind: 'user',
          id: call?.principal?.actingUserId,
          actingUserId: null,
        },
        actor: {
          egress: await hashed('203.0.113.9'),
          userAgent: 'Mozilla/5.0 Chrome/141.0',
        },
        hashKeyId: await hashKeyIdOf(hashKey),
      });
      // Coverage reads what the component says it captures.
      const source = await runtime.db
        .selectFrom('journey_sources')
        .select(sql<string[]>`surfaces::text[]`.as('surfaces'))
        .executeTakeFirstOrThrow();
      expect(source.surfaces).toEqual(['auth', 'http', 'mcp']);
      const text = JSON.stringify(auth);
      for (const raw of [
        'registration_recorder_test',
        'user_recorder_test',
        'session_recorder_test',
        'event_registered',
        '203.0.113.9',
      ])
        expect(text).not.toContain(raw);

      const linked = linkJourneys({
        tenant: call?.tenant ?? '',
        events: stored,
      });
      const journey = linked.journeys.find((candidate) =>
        candidate.events.some((member) => member.eventId === call?.id),
      );
      expect(journey?.events.map((member) => member.eventId).sort()).toEqual(
        stored
          .filter((event) => event.kind !== 'session.created')
          .map((event) => event.id)
          .sort(),
      );
      expect(linked.links.map((found) => found.rule)).toEqual([
        'registration',
        'registration',
      ]);
    });
  });

  // Fails if someone awaits the recording in the webhook: WorkOS would wait
  // on the collector, and be left unanswered while it is away.
  it('answers WorkOS before its step is sent, and reports a send the collector never took', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sockets = new Set<Socket>();
      const arrived: IncomingMessage[] = [];
      const silent = createServer((request) => {
        arrived.push(request);
      });
      silent.on('connection', (socket) => {
        sockets.add(socket);
      });
      await new Promise<void>((resolve) => {
        silent.listen(0, '127.0.0.1', resolve);
      });
      const reported: unknown[] = [];
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(silent),
          secret: 'ajs_recorder-test',
          hashKey: 'recorder-test-hash-key',
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
        {
          captureException: (error) => {
            reported.push(error);
          },
          startCheckIn: () => 'check-in',
          checkIn: () => undefined,
          flush: () => Promise.resolve(true),
        },
      );

      const answered = await deliver(api, {
        id: 'event_registered',
        event: 'agent.registration.created',
        data: {
          id: 'registration_recorder_test',
          organization_id: 'org_recorder_test',
          status: 'unverified',
          kind: 'anonymous',
          updated_at: DELIVERED_AT,
        },
      });
      expect(answered.statusCode).toBe(200);
      await expect.poll(() => arrived.length).toBe(1);
      await new Promise<void>((resolve) => {
        silent.close(() => {
          resolve();
        });
        for (const socket of sockets) socket.destroy();
      });
      await api.close();

      expect(reported).toEqual([
        expect.objectContaining({ name: 'CollectorUnavailableError' }),
      ]);
    });
  });

  // Fails if someone records a call that carries the first-party secret, or
  // lets a wrong or absent secret switch recording off: a visitor who sends
  // the header, or the website's own user agent, could hide from the journeys.
  it('leaves out a call that proves it is Agentrail’s own server, and no other', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      expect(created.statusCode, created.body).toBe(201);
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      const call = (userAgent: string, firstParty?: string) =>
        api.inject({
          method: 'GET',
          url: '/openapi.json',
          headers: {
            host: API_HOST,
            'user-agent': userAgent,
            ...(firstParty === undefined
              ? {}
              : { 'agentrail-first-party': firstParty }),
          },
        });
      expect((await call('proven', FIRST_PARTY_SECRET)).statusCode).toBe(200);
      expect((await call('none')).statusCode).toBe(200);
      expect((await call('empty', '')).statusCode).toBe(200);
      expect((await call('short', 'wrong')).statusCode).toBe(200);
      expect(
        (await call('same length', FIRST_PARTY_SECRET.replace('f', 'g')))
          .statusCode,
      ).toBe(200);
      await api.close();
      await collector.close();

      const recorded = (await storedEvents(runtime))
        .map(({ event }) => (event as LinkageEvent).actor.userAgent)
        .sort();
      expect(recorded).toEqual(['empty', 'none', 'same length', 'short']);
    });
  });

  // Fails if someone records on arrival what the journey leaves out before
  // anyone is verified (a call proven Agentrail's own, which the backend
  // installation would go on capturing after the legacy recorder stopped; one
  // of our own pages' anonymous calls; a preflight; the feedback hostname;
  // the collector; a probe), or leaves out what only authentication could
  // judge (a call with a token, a page's anonymous step, a visitor's guess at
  // the first-party secret).
  it('records on arrival only what the journey may record before authentication', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const arrivals = journeyArrivals();
      const sdk = arriveLikeTheSdk(arrivals);
      const backend = createBackendJourneyRecorder(arrivals, {
        client: {
          identify: () => undefined,
          shutdown: () => Promise.resolve(),
        },
        wrapTool:
          (_name, handler) =>
          async (...args) =>
            handler(...args),
      });
      try {
        const api = await buildApp({
          config: await configWith({
            endpoint: 'http://collector.test',
            secret: 'ajs_recorder-test',
            hashKey: 'recorder-test-hash-key',
            firstPartySecret: FIRST_PARTY_SECRET,
          }),
          database: { ...runtime, close: () => Promise.resolve() },
          backendJourneyRecorder: backend,
        });
        await api.listen({ host: '127.0.0.1', port: 0 });
        const { port } = api.server.address() as AddressInfo;
        const trace = `00-${TRACE_ID}-${PARENT_SPAN_ID}-01`;
        const cases: [string, string, string, Record<string, string>][] = [
          [
            'proven',
            'GET',
            '/openapi.json',
            { 'agentrail-first-party': FIRST_PARTY_SECRET },
          ],
          ['none', 'GET', '/openapi.json', {}],
          [
            'wrong',
            'GET',
            '/openapi.json',
            { 'agentrail-first-party': 'wrong' },
          ],
          ['page', 'GET', '/v1/me', { origin: WEB_ORIGIN }],
          [
            'page-step',
            'GET',
            '/v1/me',
            { origin: WEB_ORIGIN, traceparent: trace },
          ],
          [
            'page-token',
            'GET',
            '/v1/me',
            { origin: WEB_ORIGIN, authorization: 'Bearer human' },
          ],
          ['preflight', 'OPTIONS', '/v1/me', { origin: WEB_ORIGIN }],
          ['feedback', 'GET', '/v1/feedback/acme', { host: FEEDBACK_HOST }],
          ['collector', 'POST', '/ingest/events', {}],
          ['probe', 'GET', '/health', {}],
        ];
        for (const [name, method, path, headers] of cases)
          // Node's own client: fetch would not send the Host header written here.
          await new Promise<void>((resolve, reject) => {
            httpRequest(
              {
                host: '127.0.0.1',
                port,
                method,
                path: `${path}?case=${name}`,
                headers: { host: API_HOST, ...headers },
              },
              (response) => {
                response.resume();
                response.on('end', resolve);
              },
            )
              .on('error', reject)
              .end();
          });
        await api.close();
      } finally {
        sdk.stop();
      }

      expect(sdk.recorded).toEqual([
        'GET /openapi.json?case=none',
        'GET /openapi.json?case=wrong',
        'GET /v1/me?case=page-step',
        'GET /v1/me?case=page-token',
      ]);
    });
  });

  // Fails if someone lets a request the shadow left out start an SDK trace
  // from its MCP tools, or skips identify() for an admitted agent's call.
  it('names the agent of the request the shadow admits, and takes only its tools', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await acceptingCollector();
      const admission = limitJourneyShadow(60_000);
      const arrivals = journeyArrivals((request) => admission.admit(request));
      const sdk = arriveLikeTheSdk(arrivals, (request, response) => {
        admission.answering(request, response);
      });
      const identified: unknown[] = [];
      const traced: string[] = [];
      const shadow = createBackendJourneyRecorder(arrivals, {
        client: {
          identify: (identity) => {
            identified.push(identity);
          },
          shutdown: () => Promise.resolve(),
        },
        wrapTool:
          (name, handler) =>
          async (...args) => {
            traced.push(name);
            return handler(...args);
          },
      });
      const answers: number[] = [];
      try {
        const api = await appFor(
          runtime,
          await configWith({
            endpoint: originOf(collector),
            secret: 'ajs_recorder-test',
            hashKey: 'recorder-test-hash-key',
            firstPartySecret: FIRST_PARTY_SECRET,
          }),
          undefined,
          undefined,
          shadow,
        );
        await api.listen({ host: '127.0.0.1', port: 0 });
        const { port } = api.server.address() as AddressInfo;
        // The second comes within the interval: the shadow leaves it out.
        for (const id of [1, 2]) {
          const response = await fetch(`http://127.0.0.1:${String(port)}/mcp`, {
            method: 'POST',
            headers: {
              host: MCP_HOST,
              authorization: 'Bearer app',
              accept: 'application/json, text/event-stream',
              'content-type': 'application/json',
              'mcp-protocol-version': '2026-07-28',
              'mcp-method': 'tools/call',
              'mcp-name': 'workspaces_list',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id,
              method: 'tools/call',
              params: {
                name: 'workspaces_list',
                arguments: {},
                _meta: {
                  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                  'io.modelcontextprotocol/clientCapabilities': {},
                  'io.modelcontextprotocol/clientInfo': {
                    name: 'Recorder test host',
                    version: '1',
                  },
                },
              },
            }),
          });
          answers.push(response.status);
          expect(await response.text()).toContain('"structuredContent"');
        }
        await api.close();
      } finally {
        sdk.stop();
        collector.close();
      }

      expect(answers).toEqual([200, 200]);
      expect(sdk.recorded).toEqual(['POST /mcp']);
      expect(admission.counts()).toEqual({ admitted: 1, busy: 0, interval: 1 });
      expect(identified).toEqual([
        {
          kind: 'oauth_client',
          id: 'client_recorder_test:consent_recorder_test',
          actingUserId: 'user_recorder_test',
        },
      ]);
      expect(traced).toEqual(['workspaces_list']);
    });
  });

  // Fails if someone reads the parsed headers in place of the raw ones,
  // whose order is lost and whose case Node lowers (what tells one HTTP
  // library from another is gone); stores a chunked request as an empty one,
  // or a HEAD's answer as the body a GET would have carried: a stored event
  // never changes. Over a real socket: an injected request has lower-case
  // names whatever the test writes, and is never chunked.
  it('records what was on the wire: header names as they arrived, and sizes only where they are known', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      await api.listen({ host: '127.0.0.1', port: 0 });
      const { port } = api.server.address() as AddressInfo;
      const wire = (
        method: string,
        path: string,
        headers: string[],
        body?: string,
      ) =>
        new Promise<void>((resolve, reject) => {
          const call = httpRequest(
            { host: '127.0.0.1', port, method, path, headers },
            (answer) => {
              answer.resume();
              answer.once('end', resolve);
            },
          );
          call.once('error', reject);
          if (body !== undefined) call.write(body);
          call.end();
        });
      await wire('GET', '/openapi.json', [
        'User-Agent',
        'wire-test/1',
        'Accept',
        'application/json',
        'x-mixed-Case',
        'kept',
        'Host',
        API_HOST,
      ]);
      await wire('HEAD', '/openapi.json', ['Host', API_HOST]);
      await wire(
        'POST',
        '/mcp',
        [
          'Host',
          MCP_HOST,
          'Content-Type',
          'application/json',
          'Transfer-Encoding',
          'chunked',
        ],
        '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
      );
      // The client sees the end of the answer before the server's own hook.
      await expect
        .poll(async () => (await storedEvents(runtime)).length)
        .toBe(3);
      await api.close();
      await collector.close();

      const events = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      const called = (method: string) =>
        events.find((event) => event.http?.method === method);
      expect(called('GET')?.actor.transport?.headerNames).toBe(
        'User-Agent,Accept,x-mixed-Case,Host,Connection',
      );
      expect(called('GET')?.http?.responseBytes).toBeGreaterThan(0);
      expect(called('HEAD')?.http?.responseBytes).toBe(0);
      expect(called('POST')?.http?.requestBytes).toBeNull();
    });
  });

  // Fails if someone records a client's capability names from only one of
  // the two places it declares them (an `initialize`, or each request's
  // `_meta` since MCP 2026-07-28), a `tools/call` whose tool failed as a
  // success, or a JSON-RPC id past the event's limit or holding a NUL as a
  // value instead of a redaction: a NUL would refuse every event of the
  // call that carried it.
  it('records an MCP call’s envelope, and names what it did not take', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      const mcp = (payload: object) =>
        api.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            host: MCP_HOST,
            authorization: 'Bearer app',
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
          },
          payload,
        });
      const initialized = await mcp({
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: { roots: { listChanged: true }, sampling: {} },
          clientInfo: { name: 'Cursor', version: '1.0' },
        },
      });
      expect(initialized.statusCode, initialized.body).toBe(200);
      // A tool called without the argument it requires: the server answers
      // with a result that says the tool failed.
      const failed = await mcp({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'readiness_get_scan', arguments: {} },
      });
      expect(failed.statusCode, failed.body).toBe(200);
      await mcp({
        jsonrpc: '2.0',
        id: 'i'.repeat(CONTENT_LIMITS.jsonrpcId + 1),
        method: 'tools/list',
        params: {
          _meta: {
            progressToken: 'progress-1',
            // How a client declares its capabilities on every request
            // since MCP 2026-07-28.
            'io.modelcontextprotocol/clientCapabilities': { roots: {} },
          },
        },
      });
      // An id no store keeps: the API refuses the request, and the
      // recorder records it without the id, so the call carrying it is
      // taken.
      const nul = await mcp({
        jsonrpc: '2.0',
        id: 'a\u0000b',
        method: 'tools/list',
        params: {},
      });
      expect(nul.statusCode).toBe(400);
      await api.inject({
        method: 'GET',
        url: '/openapi.json',
        headers: { host: API_HOST },
      });
      // The same read by an agent that holds a token is mid-journey.
      await api.inject({
        method: 'GET',
        url: '/openapi.json',
        headers: { host: API_HOST, authorization: 'Bearer app' },
      });
      await api.close();
      await collector.close();

      const events = (await storedEvents(runtime)).map(
        (row) => row.event as unknown as LinkageEvent,
      );
      expect(
        events
          .filter((event) => event.http?.path === '/openapi.json')
          .map((event) => event.kind)
          .sort(),
      ).toEqual(['http.discovery', 'http.request']);
      const kind = (name: string) =>
        events.find((event) => event.kind === name);
      expect(kind('mcp.initialize')?.content).toEqual({
        jsonrpcId: 'init-1',
        isError: null,
        progressToken: null,
        capabilities: ['roots', 'sampling'],
        errorCode: null,
      });
      expect(kind('tool.call')?.content).toMatchObject({
        jsonrpcId: '7',
        isError: true,
      });
      const listed = events.filter((event) => event.kind === 'mcp.tools/list');
      expect(listed.map((event) => event.content)).toEqual([
        {
          jsonrpcId: null,
          isError: null,
          progressToken: 'progress-1',
          capabilities: ['roots'],
          errorCode: null,
        },
        {
          jsonrpcId: null,
          isError: null,
          progressToken: null,
          capabilities: null,
          errorCode: null,
        },
      ]);
      for (const event of listed)
        expect(event.redactions).toContainEqual({
          field: 'content.jsonrpcId',
          reason: 'outside_limits',
        });
      expect(kind('http.discovery')?.content).toBeNull();
    });
  });

  // Fails if someone reads the session id from anything but the header the
  // client sent back, leaves the `initialize` that opens a sitting out of
  // it, hides the id from a browser client that must send it back, or takes
  // a value no server could have issued: a connected app's sittings would
  // not be told apart, its opening would be a journey of its own, or any
  // text a client wrote would name a sitting.
  it('sessions a connected app’s calls by the id it sends back', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_recorder_test',
        orgExternalAuthId: 'org_recorder_test',
      });
      const collector = await appFor(runtime, await configWith());
      await collector.listen({ host: '127.0.0.1', port: 0 });
      const created = await collector.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/journey-sources`,
        headers: { authorization: 'Bearer human' },
        payload: { kind: 'node', label: 'Agentrail API' },
      });
      const { secret, hashKey } = created.json<{
        secret: string;
        hashKey: string;
      }>();
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(collector),
          secret,
          hashKey,
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
      );
      const list = (id: number, session?: string) =>
        api.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            host: MCP_HOST,
            authorization: 'Bearer app',
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            ...(session === undefined ? {} : { 'mcp-session-id': session }),
          },
          payload: { jsonrpc: '2.0', id, method: 'tools/list', params: {} },
        });
      // The step that opens a sitting has no id to send: its answer issues it.
      const opened = await api.inject({
        method: 'POST',
        url: '/mcp',
        headers: {
          host: MCP_HOST,
          authorization: 'Bearer app',
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          origin: WEB_ORIGIN,
        },
        payload: {
          jsonrpc: '2.0',
          id: 'open',
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'Cursor', version: '1.0' },
          },
        },
      });
      expect(opened.statusCode, opened.body).toBe(200);
      // A browser client can read the id it has to send back.
      expect(opened.headers['access-control-expose-headers']).toBe(
        'Mcp-Session-Id',
      );
      await list(6, String(opened.headers['mcp-session-id']));
      await list(1, 'sitting-1');
      await list(2, 'sitting-1');
      await list(3, 'sitting-2');
      await list(4, 'not an id a server issues');
      await list(5);
      await api.close();
      await collector.close();

      const sessionOf = new Map(
        (await storedEvents(runtime)).map((row) => {
          const event = row.event as unknown as LinkageEvent;
          return [event.content?.jsonrpcId, event.session?.id];
        }),
      );
      expect(sessionOf.get('open')).toBeDefined();
      expect(sessionOf.get('open')).toBe(sessionOf.get('6'));
      expect(sessionOf.get('1')).toBeDefined();
      expect(sessionOf.get('2')).toBe(sessionOf.get('1'));
      expect(sessionOf.get('3')).not.toBe(sessionOf.get('1'));
      // What no server could have issued reads as no id: the day's session.
      expect(sessionOf.get('4')).toBe(sessionOf.get('5'));
      expect(sessionOf.get('5')).not.toBe(sessionOf.get('1'));
    });
  });

  // Fails if someone makes a request wait for its event to be sent, or
  // lets a send the collector never answered go unreported.
  it('answers before its event is sent, and reports a send the collector never took', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // A collector that takes the connection and never answers.
      const sockets = new Set<Socket>();
      const arrived: IncomingMessage[] = [];
      const silent = createServer((request) => {
        arrived.push(request);
      });
      silent.on('connection', (socket) => {
        sockets.add(socket);
      });
      await new Promise<void>((resolve) => {
        silent.listen(0, '127.0.0.1', resolve);
      });
      const reported: unknown[] = [];
      const telemetry: Telemetry = {
        captureException: (error) => {
          reported.push(error);
        },
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      };
      const api = await appFor(
        runtime,
        await configWith({
          endpoint: originOf(silent),
          secret: 'ajs_recorder-test',
          hashKey: 'recorder-test-hash-key',
          firstPartySecret: FIRST_PARTY_SECRET,
        }),
        telemetry,
      );

      const answered = await api.inject({
        method: 'GET',
        url: '/openapi.json',
        headers: { host: API_HOST },
      });
      expect(answered.statusCode).toBe(200);
      await expect.poll(() => arrived.length).toBe(1);
      // The collector goes away with the call still open: every try fails.
      await new Promise<void>((resolve) => {
        silent.close(() => {
          resolve();
        });
        for (const socket of sockets) socket.destroy();
      });
      await api.close();

      expect(reported).toEqual([
        expect.objectContaining({ name: 'CollectorUnavailableError' }),
      ]);
    });
  });
});
