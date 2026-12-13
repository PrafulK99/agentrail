import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { callOf } from '../src/modules/agent-tool-analytics/capture.js';
import { classifyClient } from '../src/modules/agent-tool-analytics/classify.js';

const START = 1_793_743_200_000;

/** A stored step, as the collector hands it on: every field the engine names. */
function step(overrides: Record<string, unknown>): LinkageEvent {
  return linkageEventSchema.parse({
    schemaVersion: 1,
    id: 'event-1',
    tenant: 'workspace-1',
    surface: 'mcp',
    kind: 'mcp.tools/list',
    start: START,
    end: START + 40,
    observedAt: START + 100,
    hashKeyId: null,
    clock: 'backend',
    emittedBy: 'argus',
    resource: { serviceName: 'agentrail-api', serviceInstanceId: null },
    span: null,
    session: null,
    http: {
      method: 'POST',
      host: 'api.example.test',
      path: '/mcp',
      status: 200,
      location: null,
      contentType: 'application/json',
      linksOut: [],
      requestBytes: 120,
      responseBytes: 4_000,
      tool: null,
    },
    actor: {
      egress: null,
      userAgent: 'codex-mcp-client/0.167.0',
      client: 'codex-mcp-client',
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    redactions: [],
    ...overrides,
  });
}

function httpOf(overrides: Record<string, unknown>) {
  return {
    method: 'POST',
    host: 'api.example.test',
    path: '/mcp',
    status: 200,
    location: null,
    contentType: null,
    linksOut: [],
    requestBytes: null,
    responseBytes: null,
    tool: null,
    ...overrides,
  };
}

describe('An agent tool call', () => {
  // Codex probes a stream with GET and ends a session with DELETE on every
  // connection: 13,065 such answers in prod, which are protocol housekeeping.
  it('counts a 405 to a GET or DELETE as unsupported transport, not an error', () => {
    for (const method of ['GET', 'DELETE'])
      expect(
        callOf(
          {
            event: step({
              kind: 'mcp.request',
              http: httpOf({ method, status: 405 }),
            }),
          },
          true,
        )?.outcome,
      ).toBe('unsupported_transport');
  });

  // OAuth starts with a 401 to a request that sent no credential.
  it('counts a credential-less 401 as a sign-in challenge, and a 401 with a token as an error', () => {
    const challenge = (headerNames: string) =>
      callOf(
        {
          event: step({
            kind: 'mcp.initialize',
            http: httpOf({ status: 401 }),
            actor: {
              egress: null,
              userAgent: 'codex-mcp-client/0.167.0',
              client: null,
              transport: { headerNames, acceptEncoding: null },
            },
          }),
        },
        true,
      )?.outcome;
    expect(challenge('host,content-type,accept')).toBe('auth_challenge');
    expect(challenge('host,authorization,content-type')).toBe('error');
  });

  it('separates a tool that said it failed from a JSON-RPC error', () => {
    const outcome = (content: Record<string, unknown>) =>
      callOf(
        {
          event: step({
            kind: 'tool.call',
            http: httpOf({ tool: 'workspaces_list' }),
            content: {
              jsonrpcId: '7',
              progressToken: null,
              capabilities: null,
              ...content,
            },
          }),
        },
        true,
      )?.outcome;
    expect(outcome({ isError: true })).toBe('tool_error');
    expect(outcome({ isError: null, errorCode: -32602 })).toBe('error');
    expect(outcome({ isError: false })).toBe('ok');
  });

  // An SDK before the transport wrapper says how its tool ended only in the
  // span: tool_error, or the SDK's older name, for a result that said it failed.
  it("reads a server SDK's callback span for its tool and how it ended", () => {
    const call = (errorType: string | null, status: number) =>
      callOf(
        {
          event: step({ kind: 'tool.call', http: null }),
          mcpSpan: { name: 'mcp.tools/call:confirm_order', status, errorType },
        },
        true,
      );
    expect(call(null, 0)).toMatchObject({
      method: 'tools/call',
      name: 'confirm_order',
      outcome: 'ok',
    });
    expect(call('McpOperationError', 2)?.outcome).toBe('tool_error');
    expect(call('tool_error', 2)?.outcome).toBe('tool_error');
    expect(call('mcp.toolResultError', 2)?.outcome).toBe('tool_error');
    expect(call('TypeError', 2)?.outcome).toBe('error');
  });

  // Fails if someone ranks a result's isError above a throw again: some MCP
  // SDKs answer a tool that threw with an isError result of their own, and
  // the SDKs mark that span with the thrown type while keeping is_error, so
  // a broken handler would count as a tool that answered it failed.
  it('counts a handler that threw as an error, though its result says isError', () => {
    const call = (errorType: string, isError: boolean | null) =>
      callOf(
        {
          event: step({ kind: 'tool.call', http: null }),
          mcpSpan: {
            name: 'mcp.tools/call:confirm_order',
            status: 2,
            errorType,
          },
          mcp: {
            method: 'tools/call',
            errorCode: null,
            isError,
            requestBytes: null,
            responseBytes: null,
          },
        },
        true,
      )?.outcome;
    expect(call('TypeError', true)).toBe('error');
    expect(call('tool_error', true)).toBe('tool_error');
    expect(call('McpOperationError', null)).toBe('tool_error');
  });

  it("takes a transport wrapper's sizes and error code over what the step says", () => {
    const call = callOf(
      {
        event: step({ kind: 'tool.call', http: null }),
        mcpSpan: {
          name: 'mcp.tools/call:confirm_order',
          status: 2,
          errorType: 'McpJsonRpcError',
        },
        mcp: {
          method: 'tools/call',
          errorCode: -32601,
          isError: null,
          requestBytes: 64,
          responseBytes: 128,
        },
      },
      true,
    );
    expect(call).toMatchObject({
      outcome: 'error',
      jsonrpcErrorCode: -32601,
      requestBytes: 64,
      responseBytes: 128,
    });
  });

  it('makes a WebMCP row from a page tool run, unverified, with its outcome', () => {
    const run = (outcome: string) =>
      callOf(
        {
          event: step({
            surface: 'browser',
            kind: 'agent.tool.executed',
            clock: 'browser',
            http: null,
            actor: { egress: null, userAgent: 'Mozilla/5.0', client: null },
            webmcp: {
              tool: 'add_to_cart',
              outcome,
              argumentBytes: 20,
              resultBytes: 90,
            },
          }),
        },
        false,
      );
    expect(run('answered')).toMatchObject({
      surface: 'webmcp',
      method: 'execute',
      name: 'add_to_cart',
      outcome: 'ok',
      requestBytes: 20,
      responseBytes: 90,
      verified: false,
    });
    expect(run('threw')?.outcome).toBe('error');
    expect(run('is_error')?.outcome).toBe('tool_error');
  });

  it('counts an API request from a CLI on the CLI tab, by its route', () => {
    const call = callOf(
      {
        event: step({
          surface: 'http',
          kind: 'http.request',
          http: httpOf({
            method: 'GET',
            path: '/v1/orders?h=ABC',
            status: 200,
          }),
          actor: {
            egress: null,
            userAgent: 'agentrail-cli/0.4.1',
            client: null,
          },
        }),
      },
      true,
    );
    expect(call).toMatchObject({
      surface: 'cli',
      method: 'GET',
      name: '/v1/orders',
      clientName: 'Agentrail CLI',
      clientVersion: '0.4.1',
      clientClass: 'cli',
    });
  });

  // Fails if someone puts a plain HTTP client or an agent's own harness on
  // the CLI list again: they are programmatic API requests and belong on the
  // `api` tab, never `cli`.
  it('counts API requests from HTTP clients and agent harnesses on the api tab, not cli', () => {
    const rows = [
      'curl/8.7.1',
      'Wget/1.21.4',
      'HTTPie/3.2.4',
      'claude-cli/2.1.3 (external, cli)',
      'codex_cli_rs/0.169.0',
      'GeminiCLI/0.9.0',
      'python-requests/2.34.2',
    ].map((userAgent) =>
      callOf(
        {
          event: step({
            surface: 'http',
            kind: 'http.request',
            http: httpOf({ method: 'GET', path: '/v1/leaderboard' }),
            actor: { egress: null, userAgent, client: null },
          }),
        },
        true,
      ),
    );
    expect(rows.map((row) => row?.surface)).toEqual(rows.map(() => 'api'));
  });

  // Fails if someone counts every HTTP step a CLI's user agent names: a CLI's
  // request through a customer's edge to an origin on agentrail-node is recorded
  // twice, by the edge and by the origin's server span continuing its trace,
  // and would be two rows on the CLI tab.
  it('counts a request an edge and its origin both recorded once, where it entered', () => {
    const cli = {
      egress: null,
      userAgent: 'stripe-cli/1.40.0',
      client: null,
    };
    const http = httpOf({ method: 'GET', path: '/v1/orders' });
    const span = (publicEntry: boolean) => ({
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: publicEntry ? 'b7ad6b7169203331' : 'c7ad6b7169203331',
      parentSpanId: publicEntry ? null : 'b7ad6b7169203331',
      kind: 'server',
      publicEntry,
      subtreeSpanIds: [],
      links: [],
    });
    const rows = [
      step({ surface: 'edge', kind: 'http.request', http, actor: cli }),
      step({
        id: 'event-2',
        surface: 'edge',
        kind: 'http.request',
        http,
        actor: cli,
        span: span(true),
      }),
      step({
        id: 'event-3',
        surface: 'http',
        kind: 'http.request',
        http,
        actor: cli,
        span: span(false),
      }),
    ].map((event) => callOf({ event }, true)?.surface ?? null);
    expect(rows).toEqual(['cli', 'cli', null]);
  });

  // Fails if someone passes an accepted event's kind or status straight into
  // the row: a column refusing it would fail the whole ingest call as a 500.
  // A kind of `mcp.` alone names no method, and an empty one fails the
  // method's check the same way.
  it("keeps an accepted event's long kind and odd status within the row's columns", () => {
    const call = callOf(
      {
        event: step({
          kind: `mcp.${'x'.repeat(300)}`,
          http: httpOf({ status: 40000 }),
        }),
      },
      true,
    );
    expect(Array.from(call?.method ?? '')).toHaveLength(128);
    expect(call?.httpStatus).toBeNull();
    expect(callOf({ event: step({ kind: 'mcp.' }) }, true)?.method).toBe(
      'request',
    );
  });

  it('makes no row for a page view or a browser request', () => {
    expect(
      callOf(
        {
          event: step({
            surface: 'http',
            kind: 'http.request',
            http: httpOf({ method: 'GET', path: '/pricing' }),
            actor: {
              egress: null,
              userAgent: 'Mozilla/5.0 (Macintosh)',
              client: null,
            },
          }),
        },
        true,
      ),
    ).toBeNull();
  });
});

describe('Who called', () => {
  it("names the agent before any scanner rule can, from prod's Codex client", () => {
    expect(
      classifyClient(
        'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
        'codex-mcp-client/0.167.0-alpha.3.2',
        'mcp',
      ),
    ).toEqual({ clientClass: 'agent', harness: 'Codex' });
    // Crawler lists name AI agents' fetchers as bots.
    expect(
      classifyClient(
        null,
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)',
        'mcp',
      ),
    ).toEqual({ clientClass: 'agent', harness: 'ChatGPT' });
  });

  // Fails if a connected app's row is named by its token's client id: prod's
  // connected Codex showed as its client metadata URL, a row stored before
  // the id had a field of its own as well as one after.
  it.each([
    [
      'as the recorder stores it now',
      {
        egress: null,
        userAgent: 'codex-mcp-client/0.167.0',
        client: 'codex-mcp-client',
      },
      {
        kind: 'oauth_client',
        id: 'hashed-consent',
        actingUserId: null,
        client: 'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
      },
      'codex-mcp-client',
    ],
    [
      'as it was stored before',
      {
        egress: null,
        userAgent: 'codex-mcp-client/0.167.0',
        client: 'https://chatgpt.com/oauth/codex/BX7tHb-89K8_/client.json',
      },
      { kind: 'oauth_client', id: 'hashed-consent', actingUserId: null },
      null,
    ],
  ])(
    'names a connected app by its own name, %s',
    (_, actor, principal, name) => {
      expect(callOf({ event: step({ actor, principal }) }, true)).toMatchObject(
        { clientName: name, harness: 'Codex' },
      );
    },
  );

  // The shapes prod's probes named themselves in, 2026-11. Fails if someone
  // removes agent-index from the shared crawler list.
  it('classes MCP surveys as scanners', () => {
    for (const [client, agent] of [
      ['internet-census-mcp-scanner', null],
      ['mcp-fingerprint-probe', null],
      ['agent-index', null],
      ['mcp-discovery-survey', null],
      [null, 'mcp-ad-survey/1.0 (academic research)'],
      [null, 'Mozilla/5.0 zgrab/0.x'],
      ['workos-rfc9207-scan', 'WorkOS-RFC9207-readiness-scan/1.0'],
      // A crawler on the list is no agent doing a task, though it is named.
      [
        null,
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)',
      ],
    ] as const)
      expect(classifyClient(client, agent, 'mcp').clientClass).toBe('scanner');
  });

  // Fails if someone classes every program that is not a browser as a bot,
  // as isbot does: MCP clients nobody named would vanish from the default
  // view as scanners.
  it('classes an MCP client nobody named as an agent, and a CLI as a CLI', () => {
    for (const [client, agent] of [
      ['acme-desktop', 'node'],
      ['acme-ide', 'undici'],
      ['my-agent', 'python-httpx/0.28.1'],
      [null, 'mcp-remote/0.1.0'],
      [null, 'curl/8.7.1'],
    ] as const)
      expect(classifyClient(client, agent, 'mcp')).toEqual({
        clientClass: 'agent',
        harness: null,
      });
    expect(classifyClient(null, 'agentrail-cli/0.4.1', 'cli').clientClass).toBe(
      'cli',
    );
    expect(
      classifyClient(
        null,
        'Mozilla/5.0 (compatible; ExampleBot/1.0; +https://example.test/bot)',
        'mcp',
      ).clientClass,
    ).toBe('scanner');
  });

  // Fails if someone reads isbot on WebMCP rows again: agents drive
  // headless browsers, which isbot calls crawlers, so every WebMCP run an
  // agent made through Playwright would be hidden as a scanner's.
  it('classes a headless browser running a WebMCP tool as an agent', () => {
    const headless =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36';
    expect(classifyClient(null, headless, 'webmcp')).toEqual({
      clientClass: 'agent',
      harness: null,
    });
    expect(classifyClient(null, headless, 'mcp').clientClass).toBe('scanner');
  });

  it("classes Agentrail's own checks as internal", () => {
    expect(
      classifyClient(null, 'agentrail-postdeploy-check/1.0', 'mcp').clientClass,
    ).toBe('internal');
    expect(
      classifyClient('Agentrail signup check', null, 'mcp').clientClass,
    ).toBe('internal');
  });
});

describe('Personal agents who called', () => {
  // Fails if someone drops a personal agent's token or client name, or lets
  // `isbot` read Manus's or Nova Act's browser as a scanner: their calls
  // would be counted as a survey's, or as an agent nobody named.
  it.each([
    [
      null,
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36; Manus-User/1.0',
      'Manus',
    ],
    [null, 'Cursor-GrokBot-HTTP/1.0', 'Grok Bot'],
    [
      null,
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36 Agent-NovaAct/0.9',
      'Nova Act',
    ],
    [null, 'GitHubCopilotRuntime-WebFetch', 'GitHub Copilot'],
    ['openclaw-bundle-mcp', 'undici', 'OpenClaw'],
    ['openclaw-node-host', 'undici', 'OpenClaw'],
    ['hermes-agent', 'python-httpx/0.28.1', 'Hermes Agent'],
    ['Alexa+ MCP Client', 'node', 'Alexa+'],
  ] as const)('names %j / %j as %j', (client, userAgent, harness) => {
    expect(classifyClient(client, userAgent, 'api')).toEqual({
      clientClass: 'agent',
      harness,
    });
  });

  // Fails if a crawler's token is ever read as a personal agent's.
  it('keeps ShapBot and ExaSearchBot scanners', () => {
    for (const userAgent of [
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0',
      'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)',
    ])
      expect(classifyClient(null, userAgent, 'api')).toEqual({
        clientClass: 'scanner',
        harness: null,
      });
  });
});
