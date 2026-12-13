import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type {
  SimulationInspectionAssignment,
  SimulationInspectionReport,
} from '@agentrail/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { inspectionAttempt } from '../src/claim/inspection-attempt.js';
import type { LoopObserver } from '../src/claim/claim-loop.js';
import type { ControlClient } from '../src/claim/control-client.js';
import { publicFetch } from '../src/inspect/public-fetch.js';
import type { SignIn } from '../src/inspect/run-inspection.js';

/**
 * An inspection end to end in the runner process, against a local OAuth
 * authorization server and MCP server on one port: the challenge, the
 * metadata, a dynamic registration, PKCE, the code exchange and every list.
 * The browser is the one stand-in: it follows the authorize redirect as a
 * person who approved would.
 *
 * Two properties are what this file is for. The access token the server
 * minted reaches nothing that leaves the runner -- not the report, not a
 * line logged -- and a client already registered for the issuer is used
 * rather than a second one registered.
 */

const ACCESS_TOKEN = 'fixture-access-token-0f3c9a7e';
const CODE = 'fixture-code';

interface Fixture {
  readonly base: string;
  registrations: number;
  sessionsWith: string[];
  close(): Promise<void>;
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** Where the server publishes its protected resource metadata. */
const WELL_KNOWN_RESOURCE = '/.well-known/oauth-protected-resource/mcp';

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly text: string;
}

/** A signed-in MCP request's answer in place of the fixture's own, or none. */
type SessionAnswer = (message: {
  readonly id: number;
  readonly method: string;
}) => Answer | undefined;

async function startFixture(
  resourcePath = WELL_KNOWN_RESOURCE,
  /** The authorization server the resource names; this server by default. */
  issuer?: string,
  session?: SessionAnswer,
): Promise<Fixture> {
  let base = '';
  let challenge = '';
  const fixture = {
    base: '',
    registrations: 0,
    sessionsWith: [] as string[],
    close: () => Promise.resolve(),
  };
  const json = (status: number, value: unknown, headers = {}): Answer => ({
    status,
    headers: { 'content-type': 'application/json', ...headers },
    text: JSON.stringify(value),
  });
  /** A request to the MCP endpoint: signed in, or the challenge. */
  const mcp = (request: IncomingMessage, text: string): Answer => {
    const authorization = request.headers.authorization ?? '';
    if (authorization !== `Bearer ${ACCESS_TOKEN}`)
      return json(
        401,
        { error: 'unauthorized' },
        {
          'www-authenticate': `Bearer resource_metadata="${base}${resourcePath}"`,
        },
      );
    fixture.sessionsWith.push(authorization);
    if (request.method !== 'POST') return json(405, {});
    const message = JSON.parse(text) as {
      id?: number;
      method: string;
    };
    if (message.id === undefined) return { status: 202, headers: {}, text: '' };
    const instead = session?.({
      id: message.id,
      method: message.method,
    });
    if (instead) return instead;
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'fixture', version: '1.0.0' },
            instructions: 'A fixture.',
          }
        : {
            tools: [
              {
                name: 'list_invoices',
                title: 'List invoices',
                description: 'Lists invoices.',
                inputSchema: { type: 'object' },
                annotations: { readOnlyHint: true },
              },
            ],
          };
    return json(200, { jsonrpc: '2.0', id: message.id, result });
  };
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', base);
      const text = await body(request);
      const answer = ((): Answer => {
        if (url.pathname === resourcePath)
          return json(200, {
            resource: `${base}/mcp`,
            authorization_servers: [issuer ?? base],
          });
        switch (url.pathname) {
          case '/.well-known/oauth-authorization-server':
            return json(200, {
              issuer: base,
              authorization_endpoint: `${base}/authorize`,
              token_endpoint: `${base}/token`,
              registration_endpoint: `${base}/register`,
              response_types_supported: ['code'],
              grant_types_supported: ['authorization_code'],
              code_challenge_methods_supported: ['S256'],
              token_endpoint_auth_methods_supported: ['none'],
            });
          case '/register':
            fixture.registrations += 1;
            return json(201, {
              ...(JSON.parse(text) as object),
              client_id: 'fixture-client',
            });
          case '/authorize':
            challenge = url.searchParams.get('code_challenge') ?? '';
            return {
              status: 302,
              headers: {
                location: `${url.searchParams.get('redirect_uri') ?? ''}?code=${CODE}&state=${url.searchParams.get('state') ?? ''}`,
              },
              text: '',
            };
          case '/token': {
            const form = new URLSearchParams(text);
            const verifier = form.get('code_verifier') ?? '';
            const expected = createHash('sha256')
              .update(verifier)
              .digest('base64url');
            return form.get('code') === CODE && expected === challenge
              ? json(200, { access_token: ACCESS_TOKEN, token_type: 'Bearer' })
              : json(400, { error: 'invalid_grant' });
          }
          case '/mcp':
            return mcp(request, text);
          case '/privacy':
            return {
              status: 200,
              headers: { 'content-type': 'text/html' },
              text: '<p>Privacy</p>',
            };
          default:
            return json(404, {});
        }
      })();
      response.writeHead(answer.status, answer.headers);
      response.end(answer.text);
    })();
  });
  await new Promise<void>((listening) => {
    server.listen(0, '127.0.0.1', () => {
      listening();
    });
  });
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return Object.assign(fixture, {
    base,
    close: () =>
      new Promise<void>((closed) => {
        server.close(() => {
          closed();
        });
      }),
  });
}

/** A browser that signs in and approves at once: it follows the redirect. */
const approving: SignIn = async (request) => {
  const answered = await fetch(request.authorizationUrl, {
    redirect: 'manual',
  });
  return { kind: 'redirected', url: answered.headers.get('location') ?? '' };
};

function recorder() {
  const lines: unknown[] = [];
  const observe: LoopObserver = {
    event: (event) => lines.push(event),
    problem: (problem, error) => lines.push({ problem, error: String(error) }),
    retrying: (problem, error) => lines.push({ problem, error: String(error) }),
  };
  return { lines, observe };
}

async function inspect(
  fixture: Fixture,
  clients: SimulationInspectionAssignment['clients'],
  fetch: typeof globalThis.fetch = globalThis.fetch,
  signIn: SignIn = approving,
) {
  const reports: SimulationInspectionReport[] = [];
  const control = {
    inspectionReport: (report: SimulationInspectionReport) => {
      reports.push(report);
      return Promise.resolve({ kind: 'recorded' as const });
    },
  } as unknown as ControlClient;
  const { lines, observe } = recorder();
  const attempt = inspectionAttempt(
    {
      runnerId: 'runner-a/boot-1',
      control,
      inspect: { fetch, signIn },
      observe,
      reportBackoffMs: 1,
      wait: () => Promise.resolve(),
    },
    {
      inspectionId: '0195a000-0000-7000-8000-0000000000c1',
      serverUrl: `${fixture.base}/mcp`,
      credential: {
        kind: 'login',
        login: 'reviewer@fixture.test',
        password: 'a-made-up-password',
      },
      clients,
      clientMetadataUrl: null,
      pages: [`${fixture.base}/privacy`],
      leaseExpiresAt: '2026-11-12T10:01:00.000Z',
    },
  );
  await attempt.finished;
  return { reports, lines };
}

describe('a connector inspection', () => {
  let fixture: Fixture;
  beforeEach(async () => {
    fixture = await startFixture();
  });
  afterEach(async () => {
    await fixture.close();
  });

  it('signs in, lists the tools, and keeps the token out of everything it sends or logs', async () => {
    const { reports, lines } = await inspect(fixture, []);

    expect(reports).toHaveLength(1);
    const [report] = reports;
    // The session really was signed in with the token...
    expect(fixture.sessionsWith).toContain(`Bearer ${ACCESS_TOKEN}`);
    // ...and the token is in nothing that leaves the runner.
    expect(JSON.stringify(report)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(lines)).not.toContain(ACCESS_TOKEN);
    expect(report).toMatchObject({
      outcome: 'inspected',
      challenge: { status: 401 },
      registration: { kind: 'registered', status: 201 },
      registeredClient: {
        issuer: fixture.base,
        clientId: 'fixture-client',
        clientSecret: null,
      },
      pages: [{ url: `${fixture.base}/privacy`, status: 200, nonEmpty: true }],
    });
    expect(report?.mcp?.map((r) => r.method)).toEqual([
      'initialize',
      'tools/list',
    ]);
    expect(report?.metadata.map((m) => new URL(m.url).pathname)).toEqual([
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
    ]);
  });

  it('uses the client already registered for the issuer instead of registering again', async () => {
    const { reports } = await inspect(fixture, [
      { issuer: fixture.base, clientId: 'fixture-client', clientSecret: null },
    ]);

    expect(fixture.registrations).toBe(0);
    expect(reports[0]).toMatchObject({
      outcome: 'inspected',
      registration: { kind: 'stored', status: null },
      registeredClient: null,
    });
  });

  it('keeps the resource metadata the challenge names outside the well-known path', async () => {
    await fixture.close();
    fixture = await startFixture('/oauth/resource');
    const { reports } = await inspect(fixture, []);

    expect(reports[0]?.outcome).toBe('inspected');
    expect(reports[0]?.metadata.map((m) => new URL(m.url).pathname)).toEqual([
      '/oauth/resource',
      '/.well-known/oauth-authorization-server',
    ]);
  });

  it('stops, and says why, at a server at a private address', async () => {
    const guarded = publicFetch();
    try {
      const { reports } = await inspect(fixture, [], guarded.fetch);
      expect(reports[0]).toMatchObject({
        outcome: 'private_address',
        mcp: null,
      });
    } finally {
      await guarded.close();
    }
  });

  it('stops, and says why, at a sign-in server at a private address', async () => {
    await fixture.close();
    fixture = await startFixture(WELL_KNOWN_RESOURCE, 'http://auth.test');
    // The fixture's own address stands in for a public one; the sign-in
    // server it names resolves to a private one.
    const guarded = publicFetch({
      resolve: () => Promise.resolve(['10.0.0.7']),
      blocked: (address) => address !== '127.0.0.1',
    });
    try {
      const { reports } = await inspect(fixture, [], guarded.fetch);
      // Not "the sign-in failed": the refusal is named.
      expect(reports[0]?.outcome).toBe('private_address');
    } finally {
      await guarded.close();
    }
  });

  it('leaves a list it could not read unread, and reads the rest of the check', async () => {
    await fixture.close();
    // A tool whose input schema is not an object: the client refuses the
    // whole answer.
    fixture = await startFixture(WELL_KNOWN_RESOURCE, undefined, (message) =>
      message.method === 'tools/list'
        ? {
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: {
                tools: [
                  { name: 'list_invoices', inputSchema: { properties: {} } },
                ],
              },
            }),
          }
        : undefined,
    );
    const { reports } = await inspect(fixture, []);

    // Fails if someone lets the client's refusal of a list end the check as
    // a fault of ours.
    expect(reports[0]).toMatchObject({
      outcome: 'inspected',
      registeredClient: { clientId: 'fixture-client' },
      pages: [{ url: `${fixture.base}/privacy`, status: 200, nonEmpty: true }],
    });
    expect(reports[0]?.mcp?.map((r) => r.method)).toEqual(['initialize']);
  });

  it('ends server_invalid at a server that answers the session with a page', async () => {
    await fixture.close();
    fixture = await startFixture(WELL_KNOWN_RESOURCE, undefined, () => ({
      status: 200,
      headers: { 'content-type': 'text/html' },
      text: '<html><body>Welcome</body></html>',
    }));
    const { reports } = await inspect(fixture, []);

    // Fails if someone reads a server that is not MCP as a fault of ours,
    // or as one that could not be reached.
    expect(reports[0]).toMatchObject({
      outcome: 'server_invalid',
      mcp: null,
      registeredClient: { clientId: 'fixture-client' },
      pages: [{ url: `${fixture.base}/privacy`, status: 200, nonEmpty: true }],
    });
  });

  // Fails if someone reads every HTTP error to the session as a server that
  // could not be reached: a site's page at a URL that is not its MCP
  // endpoint answers 404 or 405, which is a server that answered, not as MCP.
  // Also fails if a server that could not serve now (503) is read as one
  // that is no MCP server.
  it.each([
    { status: 404, outcome: 'server_invalid' },
    { status: 405, outcome: 'server_invalid' },
    { status: 503, outcome: 'server_unreachable' },
  ])(
    'ends $outcome at a server that answers the session $status',
    async ({ status, outcome }) => {
      await fixture.close();
      fixture = await startFixture(WELL_KNOWN_RESOURCE, undefined, () => ({
        status,
        headers: { 'content-type': 'text/html' },
        text: '<html><body>Not here</body></html>',
      }));
      const { reports } = await inspect(fixture, []);

      expect(reports[0]).toMatchObject({ outcome, mcp: null });
    },
  );

  it('keeps what it read, the client it registered included, when a fault of ours ends it', async () => {
    // A fault of ours no step names, after the client was registered.
    const failing: SignIn = () =>
      Promise.reject(new RangeError('a fault of ours'));
    const { reports, lines } = await inspect(
      fixture,
      [],
      globalThis.fetch,
      failing,
    );

    // Fails if someone reports nothing read again: the next check would
    // register a second client at the same server.
    expect(reports[0]).toMatchObject({
      outcome: 'runner_failed',
      challenge: { status: 401 },
      registration: { kind: 'registered', status: 201 },
      registeredClient: { issuer: fixture.base, clientId: 'fixture-client' },
      mcp: null,
    });
    expect(reports[0]?.metadata).toHaveLength(2);
    expect(lines).toContainEqual({
      problem: {
        message: 'the inspection failed outside its own handling',
        inspectionId: '0195a000-0000-7000-8000-0000000000c1',
      },
      error: 'RangeError: a fault of ours',
    });
  });
});
