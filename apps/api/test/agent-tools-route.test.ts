import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import Fastify, { type FastifyRequest } from 'fastify';
import { expect, it } from 'vitest';

import type { OrganizationAccessContext } from '../src/access/access-context-service.js';
import { errorHandlerPlugin } from '../src/errors/error-handler.js';
import type { AgentAccessService } from '../src/modules/agent-access/index.js';
import { agentTools } from '../src/modules/agent-tools/catalog.js';
import { MINIMUM_CLI_VERSION } from '../src/modules/agent-tools/cli-version.js';
import { mcpRoutes, webRequest } from '../src/modules/agent-tools/routes.js';
import { createSdkSetupLocalRuns } from '../src/modules/sdk-setup/index.js';
import type { ToolHandler } from '../src/modules/agent-tools/tool-kit.js';
import type { Telemetry } from '../src/observability/reporter.js';
import {
  createRequestId,
  requestContextPlugin,
} from '../src/plugins/request-context.js';
import type { ConnectedAppPrincipal } from '../src/ports/external-auth-access-token.js';

const connectedApp: ConnectedAppPrincipal = {
  mode: 'connected_app',
  readOnly: false,
  caller: { type: 'app', ref: 'client_route_test', interface: 'mcp' },
  authority: { externalAuthUserId: 'user_route_test' },
  externalAuthOrgId: 'org_route_test',
  externalAuthSessionId: 'app_consent_route_test',
  tokenId: 'token_route_test',
  issuedAt: new Date('2026-10-04T00:00:00.000Z'),
  expiresAt: new Date('2026-10-04T01:00:00.000Z'),
};

// The MCP SDK answers some failures itself: here building the server fails,
// because no tool has a handler. Fails if someone copies the SDK's 500 to the
// client instead of raising it, so the failure never reaches the log or
// Sentry.
it('raises a failure the MCP SDK answered itself, so it is reported once', async () => {
  const reported: unknown[] = [];
  const telemetry: Telemetry = {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
  const app = await mcpApp({ handlers: {}, telemetry });

  const response = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: 'Bearer app',
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });

  expect(response.statusCode).toBe(500);
  expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
  expect(reported).toHaveLength(1);
  expect((reported[0] as Error).cause).toMatchObject({
    message: expect.stringMatching(/has no handler/) as string,
  });
  await app.close();
});

async function mcpApp(input: {
  handlers: Readonly<Record<string, ToolHandler>>;
  telemetry: Telemetry;
  orgId?: string;
  sdkSetupAvailable?: (orgId: string) => boolean;
}) {
  const app = Fastify({ genReqId: createRequestId });
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry: input.telemetry });
  app.decorateRequest('principal', null);
  app.decorateRequest('organizationContext', null);
  app.decorate('requireConnectedApp', (request) => {
    request.principal = connectedApp;
    request.organizationContext = {
      orgId: input.orgId ?? 'org_route_test',
      role: 'admin',
    } as OrganizationAccessContext;
    return Promise.resolve();
  });
  await app.register(mcpRoutes, {
    tools: agentTools,
    handlers: input.handlers,
    resource: 'https://mcp.test/mcp',
    readOnlyResource: 'https://mcp.test/mcp/readonly',
    authorizationServer: 'https://example.authkit.test/',
    allowedOrigins: [],
    agentAccess: {
      recordUse: () => Promise.resolve(),
    } as unknown as AgentAccessService,
    views: {
      'simulation-run': '<html></html>',
    },
    webAppUrl: 'https://app.example.com',
    agentrailFeedback: false,
    sdkSetupAvailable: input.sdkSetupAvailable ?? (() => false),
  });
  return app;
}

/** The protocol revision that defines `subscriptions/listen`. */
const LISTENING_PROTOCOL_VERSION = '2026-07-28';

// A client may ask to hold a channel open for list-change notifications. A
// stateless server sends none, so it answers at once rather than holding the
// request until the route's deadline and reporting that as a failure. Fails
// if someone advertises list changes again.
it('answers a request to listen for notifications at once', async () => {
  const reported: unknown[] = [];
  const app = await mcpApp({
    handlers: Object.fromEntries(
      agentTools.map((tool) => [
        tool.name,
        () => Promise.reject(new Error('no tool runs here')),
      ]),
    ),
    telemetry: {
      captureException: (error) => {
        reported.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
  });

  const response = await app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: 'Bearer app',
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': LISTENING_PROTOCOL_VERSION,
      'mcp-method': 'subscriptions/listen',
    },
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'subscriptions/listen',
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: LISTENING_PROTOCOL_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'route-test', version: '0.0.0' },
        },
      },
    },
  });

  expect(response.statusCode, response.body).toBe(200);
  expect(response.body).toContain('notifications/subscriptions/acknowledged');
  expect(reported).toEqual([]);
  await app.close();
}, 5_000);

// Fails if someone stops issuing a session id on a successful `initialize`,
// issues one on another request, or issues one to the CLI: the journey
// recorder would have no sitting to prove a client's calls one journey by,
// or one for each of a task's commands. A later call that sends the id back
// is served as any other, whichever revision it speaks.
it('names a session on a successful initialize, and serves the calls that send it back', async () => {
  const app = await mcpApp({
    handlers: Object.fromEntries(
      agentTools.map((tool) => [
        tool.name,
        () => Promise.reject(new Error('no tool runs here')),
      ]),
    ),
    telemetry: {
      captureException: () => undefined,
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
  });
  const post = (headers: Record<string, string>, payload: object) =>
    app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer app',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...headers,
      },
      payload,
    });

  const initialized = await post(
    {},
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'route-test', version: '1' },
      },
    },
  );
  expect(initialized.statusCode, initialized.body).toBe(200);
  const session = initialized.headers['mcp-session-id'];
  expect(session).toMatch(/^[0-9a-f-]{36}$/u);

  const listed = await post(
    {
      'mcp-session-id': String(session),
      'mcp-protocol-version': '2025-06-18',
    },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  );
  expect(listed.statusCode, listed.body).toBe(200);
  expect(listed.headers['mcp-session-id']).toBeUndefined();

  // The CLI opens a connection per command: an id would make each command
  // a sitting of its own.
  const fromCli = await post(
    { 'user-agent': `agentrail-cli/${MINIMUM_CLI_VERSION}` },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'agentrail-cli', version: '1' },
      },
    },
  );
  expect(fromCli.statusCode, fromCli.body).toBe(200);
  expect(fromCli.headers['mcp-session-id']).toBeUndefined();

  // A client that moved to the 2026-07-28 revision, whose stateless
  // transport has no sessions, and still sends the id it was given.
  const upgraded = await post(
    {
      'mcp-session-id': String(session),
      'mcp-protocol-version': LISTENING_PROTOCOL_VERSION,
      'mcp-method': 'tools/list',
    },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: LISTENING_PROTOCOL_VERSION,
          [CLIENT_CAPABILITIES_META_KEY]: {},
          [CLIENT_INFO_META_KEY]: { name: 'route-test', version: '0.0.0' },
        },
      },
    },
  );
  expect(upgraded.statusCode, upgraded.body).toBe(200);
  await app.close();
});

// Fails if someone hands the client's session id on to the SDK. Today's
// stateless mode ignores it; one that enforced sessions would refuse every
// call carrying an id the SDK never issued.
it('keeps a client’s session id from the SDK', () => {
  const handed = webRequest(
    {
      url: '/mcp',
      body: {},
      headers: { 'mcp-session-id': 'sitting-1', accept: 'application/json' },
    } as unknown as FastifyRequest,
    'https://mcp.test/mcp',
  );
  expect(handed.headers.has('mcp-session-id')).toBe(false);
  expect(handed.headers.get('accept')).toBe('application/json');
});

// Fails if someone builds a request's server without asking whether SDK
// setup is available to the caller's own organization, so an organization
// outside the allowlist is listed the sdk tools (SDK setup HLD §14).
it("lists the sdk tools only to an organization on SDK setup's allowlist", async () => {
  const localRuns = createSdkSetupLocalRuns({
    database: {} as never,
    setup: { enabled: true, organizationIds: new Set([ALLOWED]) },
    collectorOrigin: 'https://api.example.com',
    github: undefined,
  });
  const listed = async (orgId: string) => {
    const app = await mcpApp({
      handlers: Object.fromEntries(
        agentTools.map((tool) => [
          tool.name,
          () => Promise.reject(new Error('no tool runs here')),
        ]),
      ),
      telemetry: {
        captureException: () => undefined,
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      },
      orgId,
      sdkSetupAvailable: (id) => localRuns.availableTo(id),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: 'Bearer app',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-06-18',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    await app.close();
    expect(response.statusCode, response.body).toBe(200);
    // A 2025-era answer is one server-sent event holding the JSON-RPC reply.
    const data = response.body
      .split('\n')
      .find((line) => line.startsWith('data: '));
    if (data === undefined) throw new Error(`No event in ${response.body}`);
    const { result } = JSON.parse(data.slice('data: '.length)) as {
      result: { tools: { name: string }[] };
    };
    return result.tools
      .map((tool) => tool.name)
      .filter((name) => name.startsWith('sdk_'));
  };

  expect(await listed(ALLOWED)).toEqual([
    'sdk_get_repo_plan',
    'sdk_report_local_run',
  ]);
  expect(await listed('01a1012c-353a-7308-b0b7-7a0cb7671c4b')).toEqual([]);
});

const ALLOWED = '01a1012c-353a-7308-b0b7-7a0cb7671c4a';
