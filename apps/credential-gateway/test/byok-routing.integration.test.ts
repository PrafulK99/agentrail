import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import {
  mintSimulationRunToken,
  SIMULATION_GATEWAY_STAMP_HEADER,
} from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createByokResolver } from '../src/credentials/byok-resolver.js';
import { createProviderSessions } from '../src/credentials/provider-session.js';
import { swapCredential } from '../src/forwarding/credential-swap.js';
import { createGatewayServer } from '../src/server.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';
const credentialId = '0193f8c2-e7c2-7000-8000-00000000b40c';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function track(server: HttpServer): HttpServer {
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  return server;
}

async function listen(server: HttpServer): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as AddressInfo).port;
}

function capturingLogger() {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      done();
    },
  });
  return { logger: pino({ level: 'debug' }, destination), lines };
}

describe('BYOK credential resolution and routing', () => {
  it('maps direct OpenAI BYOK credentials to api.openai.com with Bearer auth and caches lookups', async () => {
    const { logger } = capturingLogger();
    const calls: Array<{ url: string; stamp: string | null }> = [];
    const resolver = createByokResolver({
      controlUrl: 'https://control.example.com',
      secret,
      logger,
      now: () => Date.parse('2026-12-04T00:00:00.000Z'),
      fetchFn: (input, init) => {
        const headers = new Headers(init?.headers);
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        calls.push({
          url,
          stamp: headers.get(SIMULATION_GATEWAY_STAMP_HEADER),
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({
              source: 'byok',
              provider: 'openai',
              baseUrl: null,
              apiKey: 'sk-byok-openai-example',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      },
    });

    const first = await resolver.resolve({
      executionId,
      credentialId,
      provider: 'openai',
      expiresAt: new Date('2026-12-04T01:00:00.000Z'),
    });
    const second = await resolver.resolve({
      executionId,
      credentialId,
      provider: 'openai',
      expiresAt: new Date('2026-12-04T01:00:00.000Z'),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://control.example.com/internal/simulations/provider-credentials/${executionId}?provider=openai&credentialId=${credentialId}`,
    );
    expect(calls[0]?.stamp).toBeTruthy();
    expect(first).toEqual(second);
    expect(first.source).toBe('byok');
    if (first.source !== 'byok') throw new Error('expected byok');
    expect(first.endpoint.host).toBe('api.openai.com');
    expect(first.endpoint.credentialHeader).toBe('authorization');
    expect(first.endpoint.credentialPrefix).toBe('Bearer ');

    const swapped = swapCredential({
      headers: { authorization: 'Bearer run-token-junk' },
      endpoint: first.endpoint,
      credential: first.credential,
    });
    expect(swapped.authorization).toBe('Bearer sk-byok-openai-example');
    expect(swapped.host).toBe('api.openai.com');
  });

  // Fails if Azure host header inference, query-param preservation, IP pinning,
  // or explicit 404 failure regresses.
  it('infers Azure api-key header, preserves baseUrl query params, pins public IP, and refuses 404s', async () => {
    const azureHost = ['tenant', 'openai.azure.com'].join('.');
    const { logger } = capturingLogger();
    const resolver = createByokResolver({
      controlUrl: 'https://control.example.com',
      secret,
      logger,
      now: () => Date.parse('2026-12-04T00:00:00.000Z'),
      lookupFn: () => Promise.resolve([{ address: '192.0.2.234', family: 4 }]),
      fetchFn: (input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.includes('provider=openai')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                source: 'byok',
                provider: 'openai',
                baseUrl: `https://${azureHost}/openai/v1?api-version=2025-04-01-preview`,
                apiKey: 'az-byok-key',
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
    });

    const azure = await resolver.resolve({
      executionId,
      credentialId,
      provider: 'openai',
      expiresAt: new Date('2026-12-04T01:00:00.000Z'),
    });
    expect(azure.source).toBe('byok');
    if (azure.source !== 'byok') throw new Error('expected byok');
    expect(azure.endpoint).toMatchObject({
      host: azureHost,
      port: 443,
      secure: true,
      credentialHeader: 'api-key',
      credentialPrefix: '',
      pathPrefix: '/openai',
      defaultQueryParams: { 'api-version': '2025-04-01-preview' },
      resolvedAddress: { address: '192.0.2.234', family: 4 },
    });

    // A 404 on a frozen BYOK credential must return unavailable (never platform).
    const missing = await resolver.resolve({
      executionId,
      credentialId,
      provider: 'anthropic',
      expiresAt: new Date('2026-12-04T01:00:00.000Z'),
    });
    expect(missing.source).toBe('unavailable');
  });

  // Fails if platform tokens call the BYOK resolver or if BYOK refusals leak into
  // global platform holds.
  it('skips BYOK lookup on platform tokens, routes BYOK tokens, and isolates BYOK refusals', async () => {
    const receivedHeaders: Array<
      Record<string, string | string[] | undefined>
    > = [];
    let upstreamStatus = 200;
    let upstreamBody = JSON.stringify({ ok: true });
    let byokLookups = 0;

    const byokUpstream = track(
      createServer((req, res) => {
        receivedHeaders.push(req.headers);
        res.writeHead(upstreamStatus, { 'content-type': 'application/json' });
        res.end(upstreamBody);
      }),
    );
    const byokPort = await listen(byokUpstream);

    const platformUpstream = track(
      createServer((req, res) => {
        receivedHeaders.push(req.headers);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ source: 'platform' }));
      }),
    );
    const platformPort = await listen(platformUpstream);

    const { logger, lines } = capturingLogger();
    const usage = recordingUsageSender();
    const gateway = track(
      createGatewayServer({
        secret,
        endpointFor: () => ({
          host: '127.0.0.1',
          port: platformPort,
          secure: false,
          credentialHeader: 'x-api-key',
          credentialPrefix: '',
        }),
        credentials: {
          forProvider: () => 'platform-key-should-not-be-used',
        },
        byok: {
          resolve: ({ credentialId: id }) => {
            byokLookups += 1;
            return Promise.resolve(
              id === credentialId
                ? {
                    source: 'byok',
                    endpoint: {
                      host: '127.0.0.1',
                      port: byokPort,
                      secure: false,
                      credentialHeader: 'authorization',
                      credentialPrefix: 'Bearer ',
                    },
                    credential: 'org-byok-secret-key',
                  }
                : { source: 'unavailable', reason: 'missing credential' },
            );
          },
        },
        sessions: createProviderSessions({
          headersTimeoutMs: 5_000,
          now: () => Date.now(),
        }),
        headersTimeoutMs: 5_000,
        refusalHoldMs: 50,
        usage: usage.sender,
        persona: noPersonaForwarder,
        logger,
        now: () => Date.now(),
      }),
    );
    const gatewayPort = await listen(gateway);

    // 1. Platform token (no byokCredentialId) never calls BYOK resolver at all.
    const platformToken = mintSimulationRunToken({
      secret,
      executionId,
      provider: 'anthropic',
      expiresAt: new Date(Date.now() + 60_000),
    });
    const platformRes = await fetch(
      `http://127.0.0.1:${String(gatewayPort)}/r/${platformToken}/v1/messages`,
      { method: 'POST', body: '{}' },
    );
    expect(platformRes.status).toBe(200);
    expect(byokLookups).toBe(0);
    expect(receivedHeaders[0]?.['x-api-key']).toBe(
      'platform-key-should-not-be-used',
    );

    // 2. BYOK token routes to BYOK upstream with tenant key.
    const byokToken = mintSimulationRunToken({
      secret,
      executionId,
      provider: 'openai',
      expiresAt: new Date(Date.now() + 60_000),
      byokCredentialId: credentialId,
    });
    const ok = await fetch(
      `http://127.0.0.1:${String(gatewayPort)}/r/${byokToken}/v1/responses`,
      { method: 'POST', body: '{}' },
    );
    expect(ok.status).toBe(200);
    expect(byokLookups).toBe(1);
    expect(receivedHeaders[1]?.authorization).toBe(
      'Bearer org-byok-secret-key',
    );

    // 3. BYOK credit exhaustion / quota refusal must NOT notify global refusal queue.
    upstreamStatus = 429;
    upstreamBody = JSON.stringify({
      error: {
        type: 'insufficient_quota',
        code: 'insufficient_quota',
        message: 'You exceeded your current quota',
      },
    });
    const refused = await fetch(
      `http://127.0.0.1:${String(gatewayPort)}/r/${byokToken}/v1/responses`,
      { method: 'POST', body: '{}' },
    );
    expect(refused.status).toBe(429);
    expect(usage.refusals).toHaveLength(0);
    expect(lines.some((line) => line.byok === true)).toBe(true);

    // 4. Frozen BYOK token whose credential is gone refuses with 502 (never bills platform).
    const brokenByokToken = mintSimulationRunToken({
      secret,
      executionId,
      provider: 'openai',
      expiresAt: new Date(Date.now() + 60_000),
      byokCredentialId: '0193f8c2-e7c2-7000-8000-00000000dead',
    });
    const refusedMissing = await fetch(
      `http://127.0.0.1:${String(gatewayPort)}/r/${brokenByokToken}/v1/responses`,
      { method: 'POST', body: '{}' },
    );
    expect(refusedMissing.status).toBe(502);
  });

  // Fails if BYOK baseUrl permits HTTP, metadata/private IPs, DNS rebinding,
  // or a custom baseUrl on Cursor.
  it('blocks SSRF baseUrls, DNS rebinding to metadata IPs, and custom baseUrl on Cursor', async () => {
    const { logger } = capturingLogger();
    const cases: Array<{
      readonly label: string;
      readonly provider?: string;
      readonly baseUrl: string | null;
      readonly resolvedIp?: string;
    }> = [
      { label: 'http scheme', baseUrl: 'http://api.example.com/v1' },
      { label: 'EC2 IMDS', baseUrl: 'https://169.254.169.254/latest' },
      { label: 'ECS metadata', baseUrl: 'https://169.254.170.2/v2' },
      { label: 'loopback', baseUrl: 'https://127.0.0.1/v1' },
      { label: 'RFC1918', baseUrl: 'https://10.0.0.5/v1' },
      {
        label: 'DNS rebinding to IMDS',
        baseUrl: 'https://rebind.example.com/v1',
        resolvedIp: '169.254.169.254',
      },
      {
        label: 'Cursor custom baseUrl',
        provider: 'cursor',
        baseUrl: 'https://proxy.example.com/v1',
      },
    ];

    for (const entry of cases) {
      const provider = entry.provider ?? 'openai';
      const resolver = createByokResolver({
        controlUrl: 'https://control.example.com',
        secret,
        logger,
        now: () => Date.parse('2026-12-04T00:00:00.000Z'),
        lookupFn: () =>
          Promise.resolve([{ address: entry.resolvedIp ?? '192.0.2.234' }]),
        fetchFn: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({
                source: 'byok',
                provider,
                baseUrl: entry.baseUrl,
                apiKey: 'sk-byok-test',
              }),
              { status: 200 },
            ),
          ),
      });
      // eslint-disable-next-line no-await-in-loop
      const result = await resolver.resolve({
        executionId,
        credentialId,
        provider,
        expiresAt: new Date('2026-12-04T01:00:00.000Z'),
      });
      expect(result.source, entry.label).toBe('unavailable');
    }
  });

  // Fails if provider-session caches Cursor sessions by provider alone,
  // leaking Org A's session token to Org B.
  it('isolates cached provider sessions per credential key and endpoint', async () => {
    const fakeJwt = (sub: string) => {
      const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString(
        'base64url',
      );
      const payload = Buffer.from(
        JSON.stringify({
          sub,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ).toString('base64url');
      return `${header}.${payload}.sig`;
    };
    const authServer = track(
      createServer((req, res) => {
        const auth = req.headers.authorization ?? '';
        const token = auth.includes('key-org-a')
          ? fakeJwt('org-a')
          : fakeJwt('org-b');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ accessToken: token, refreshToken: token }));
      }),
    );
    const port = await listen(authServer);
    const sessions = createProviderSessions({
      headersTimeoutMs: 5_000,
      now: () => Date.now(),
    });
    const endpoint = {
      host: '127.0.0.1',
      port,
      secure: false,
      credentialHeader: 'authorization' as const,
      credentialPrefix: 'Bearer ',
      session: { exchangePath: '/auth/exchange_user_api_key' },
    };

    const a = await sessions.tokenFor({
      provider: 'cursor',
      endpoint,
      key: 'key-org-a',
      until: new Date(Date.now() + 60_000),
    });
    const b = await sessions.tokenFor({
      provider: 'cursor',
      endpoint,
      key: 'key-org-b',
      until: new Date(Date.now() + 60_000),
    });

    expect(a.kind).toBe('session');
    expect(b.kind).toBe('session');
    if (a.kind !== 'session' || b.kind !== 'session') throw new Error('failed');
    expect(a.accessToken).not.toBe(b.accessToken);
  });
});
