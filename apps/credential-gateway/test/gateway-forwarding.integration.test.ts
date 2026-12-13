import { createServer, type Server as HttpServer } from 'node:http';
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Socket,
} from 'node:net';
import { Writable } from 'node:stream';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { forwardRequest } from '../src/forwarding/http-proxy.js';
import type { ProviderEndpoint } from '../src/forwarding/provider-endpoint.js';
import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * What happens to a forwarded call when something other than the provider
 * ends it, and what an admitted call puts on the wire.
 *
 * A listening socket, because every risk here is a socket or a timer. A real
 * agent through a real gateway proves the happy path end to end; this covers
 * what a live run never exercises -- a container that leaves, a token that
 * dies mid-stream, a provider that accepts a connection and says nothing --
 * and what a live run cannot see: the exact request the provider received.
 *
 * Both of this service's process-killing defects lived in these two files and
 * neither had a test at any boundary. `ProviderEndpoint.port` exists so that a
 * stand-in can be reached at all; in production it is always 443.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';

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

/**
 * A gateway whose forwarding is driven directly, so each case can read the
 * record `forwardRequest` returns rather than the log line built from it. A
 * plain HTTP stand-in plays the provider.
 */
function gatewayOver(
  provider: { port: number },
  options: { expiresAt: Date; headersTimeoutMs?: number },
) {
  const endpoint: ProviderEndpoint = {
    host: '127.0.0.1',
    port: provider.port,
    // The stand-in cannot present a certificate this process would accept.
    // In production every endpoint is `true`.
    secure: false,
    credentialHeader: 'x-api-key',
    credentialPrefix: '',
  };
  const records: Array<Awaited<ReturnType<typeof forwardRequest>>> = [];
  let announce: (
    record: Awaited<ReturnType<typeof forwardRequest>>,
  ) => void = () => undefined;
  /** What the call ended up being recorded as, whoever ended it. */
  const firstRecord = new Promise<Awaited<ReturnType<typeof forwardRequest>>>(
    (resolve) => {
      announce = resolve;
    },
  );
  const server = track(
    createServer((incoming, outgoing) => {
      void forwardRequest({
        incoming,
        outgoing,
        endpoint,
        credential: 'the-real-key',
        upstreamPath: incoming.url ?? '/',
        expiresAt: options.expiresAt,
        headersTimeoutMs: options.headersTimeoutMs ?? 30_000,
        provider: 'anthropic',
        holdMs: 240_000,
        shutdown: new AbortController().signal,
        onRefusal: () => Promise.resolve(),
        now: () => Date.now(),
        random: Math.random,
      }).then((record) => {
        records.push(record);
        announce(record);
      });
    }),
  );
  return { server, records, firstRecord };
}

describe('a forwarded call that something other than the provider ends', () => {
  it('records a container that went away as ours, not as the provider failing', async () => {
    // The runner kills a container at its time budget, on cancel, and while
    // draining. Tearing down our own upstream makes it emit ECONNRESET, which
    // is exactly what a provider dropping us looks like — and with no token
    // counting this log line is the only record the call has.
    const provider = track(
      createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('event: message\n');
        // and then never finishes, as a streaming answer does not
      }),
    );
    const { server, records } = gatewayOver(
      { port: await listen(provider) },
      { expiresAt: new Date(Date.now() + 60_000) },
    );
    const port = await listen(server);

    await new Promise<void>((resolve) => {
      const client: Socket = connect(port, '127.0.0.1', () => {
        client.write('GET /v1/messages HTTP/1.1\r\nhost: g\r\n\r\n');
      });
      client.on('data', () => {
        client.destroy();
        setTimeout(resolve, 200);
      });
    });

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 200, ended: 'client_gone' });
    expect(records[0]).not.toHaveProperty('failure');
  });

  it('closes a stream whose token has expired, and says that is why', async () => {
    // A run ends and its container is destroyed — but a container orphaned by
    // a dead runner keeps going, holding a credential, with nothing left that
    // would stop it. Admission is a moment; this is that moment held for as
    // long as the connection lasts.
    const provider = track(
      createServer((_request, response) => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('event: message\n');
      }),
    );
    const { server, firstRecord } = gatewayOver(
      { port: await listen(provider) },
      { expiresAt: new Date(Date.now() + 250) },
    );
    const port = await listen(server);

    const client: Socket = connect(port, '127.0.0.1', () => {
      client.write('GET /v1/messages HTTP/1.1\r\nhost: g\r\n\r\n');
    });
    // Read the stream. A paused socket never reaches `close`, so without
    // this the assertion below would be waiting on the test rather than on
    // the gateway.
    client.resume();
    client.on('error', () => undefined);
    // The container's connection really goes, rather than merely being
    // recorded as gone: this resolves only when the socket closes.
    const closed = new Promise<void>((resolve) => {
      client.on('close', () => {
        resolve();
      });
    });

    const record = await firstRecord;
    await closed;
    expect(record).toMatchObject({ ended: 'token_expired' });
    expect(record).not.toHaveProperty('failure');
  });

  it('gives up on a provider that takes the connection and says nothing', async () => {
    // Not a body timeout: a model legitimately streams for minutes. This is
    // the provider never answering at all, which would otherwise hold the run
    // open until its own budget expired.
    const provider = track(createServer(() => {}));
    const { server, records } = gatewayOver(
      { port: await listen(provider) },
      { expiresAt: new Date(Date.now() + 60_000), headersTimeoutMs: 200 },
    );
    const port = await listen(server);

    const answer = await new Promise<string>((resolve) => {
      let received = '';
      const client: Socket = connect(port, '127.0.0.1', () => {
        client.write(
          'GET /v1/messages HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n',
        );
      });
      client.on('data', (chunk: Buffer) => {
        received += chunk.toString('utf8');
      });
      client.on('close', () => {
        resolve(received);
      });
    });

    // The caller is answered rather than left hanging, and the record says
    // what happened: this provider DID accept the connection.
    expect(answer).toContain('502');
    expect(records[0]).toMatchObject({ status: 'failed' });
    expect(records[0]?.failure).toBeInstanceOf(Error);
    expect(String(records[0]?.failure)).toContain(
      'accepted the connection and sent no headers',
    );
  });
});

/**
 * The whole gateway, admission included, pointed at a stand-in. In production
 * every endpoint is 443 and TLS; a stand-in can be neither.
 */
async function serverOver(
  providerPort: number,
  over: Partial<ProviderEndpoint> = {},
  provider = 'anthropic',
) {
  const captured = capturingLogger();
  const server = createGatewayServer({
    usage: recordingUsageSender().sender,
    persona: noPersonaForwarder,
    sessions: createProviderSessions({
      headersTimeoutMs: 30_000,
      now: () => Date.now(),
    }),
    secret,
    endpointFor: () => ({
      host: '127.0.0.1',
      port: providerPort,
      secure: false,
      credentialHeader: 'x-api-key' as const,
      credentialPrefix: '',
      ...over,
    }),
    credentials: { forProvider: () => 'the-real-key' },
    headersTimeoutMs: 30_000,
    logger: captured.logger,
    now: () => Date.now(),
  });
  track(server);
  const port = await listen(server);
  const token = mintSimulationRunToken({
    secret,
    executionId,
    provider,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return { port, token, lines: captured.lines };
}

/** A stand-in provider that answers one request and keeps what it was sent. */
async function standIn() {
  const sent = { text: '' };
  const accepted: Socket[] = [];
  const provider = createTcpServer((socket) => {
    accepted.push(socket);
    socket.on('data', (chunk: Buffer) => {
      sent.text += chunk.toString('latin1');
      const seen = sent.text;
      const end = seen.indexOf('\r\n\r\n');
      const length = Number(/content-length: (\d+)/i.exec(seen)?.[1] ?? 0);
      if (end === -1 || seen.length < end + 4 + length) return;
      socket.end(
        'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n' +
          'content-length: 11\r\nconnection: close\r\n\r\n{"id":"ok"}',
      );
    });
  });
  await new Promise<void>((resolve) => {
    provider.listen(0, '127.0.0.1', resolve);
  });
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of accepted) socket.destroy();
        provider.close(() => {
          resolve();
        });
      }),
  );
  return { port: (provider.address() as AddressInfo).port, sent };
}

/** One request through the gateway, answered in full. */
function send(port: number, request: string): Promise<string> {
  return new Promise<string>((resolve) => {
    let received = '';
    const client: Socket = connect(port, '127.0.0.1', () => {
      client.write(request);
    });
    client.on('data', (chunk: Buffer) => {
      received += chunk.toString('utf8');
    });
    client.on('close', () => {
      resolve(received);
    });
  });
}

describe('an admitted call, through the whole gateway', () => {
  it('asks the provider for its own path with the real key, and the token goes nowhere', async () => {
    // Everything this service is for, on one request. Before this test, a
    // throw in this branch, the raw URL forwarded with the token in it, and
    // the key swap dropped each left every test green.
    const provider = await standIn();
    const { port, token, lines } = await serverOver(provider.port);

    const body = '{"model":"claude-opus-5","max_tokens":1}';
    const answer = await send(
      port,
      `POST /r/${token}/v1/messages?beta=true&secret=synthetic-query-secret HTTP/1.1\r\nhost: g\r\n` +
        `x-api-key: ${token}\r\ncontent-type: application/json\r\n` +
        `content-length: ${String(body.length)}\r\nconnection: close\r\n\r\n${body}`,
    );
    const seen = provider.sent.text;

    // The provider was asked for its own path and nothing else, with the
    // real key, addressed to itself -- and the body arrived as it was sent.
    expect(seen.split('\r\n')[0]).toBe(
      `POST /v1/messages?beta=true&secret=synthetic-query-secret HTTP/1.1`,
    );
    expect(seen).toContain('\r\nx-api-key: the-real-key\r\n');
    expect(seen).toContain('\r\nhost: 127.0.0.1\r\n');
    expect(seen.endsWith(`\r\n\r\n${body}`)).toBe(true);
    // The run token is in the URL and in a header on the way in, and in
    // neither on the way out.
    expect(seen).not.toContain('sk-argus-');
    // The provider's answer reached the container.
    expect(answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(answer).toContain('{"id":"ok"}');
    // One line for the call, naming the provider's path -- and no line
    // anywhere carries the token.
    expect(
      lines.find((line) => line.msg === 'forwarded a provider call'),
    ).toMatchObject({
      executionId,
      provider: 'anthropic',
      transport: 'http',
      method: 'POST',
      path: '/v1/messages',
      status: 200,
    });
    expect(JSON.stringify(lines)).not.toContain('sk-argus-');
    expect(JSON.stringify(lines)).not.toContain('the-real-key');
    expect(JSON.stringify(lines)).not.toContain('synthetic-query-secret');
  });

  it.each([
    ['POST', '/v1/organization/api_keys'],
    ['POST', '/v1/messages/../organization/api_keys'],
    ['POST', '/v1/responses'],
    ['GET', '/v1/messages'],
  ])('refuses %s %s before contacting the provider', async (method, path) => {
    const provider = await standIn();
    const { port, token, lines } = await serverOver(provider.port);
    const answer = await send(
      port,
      `${method} /r/${token}${path}?secret=never-log-me HTTP/1.1\r\nhost: g\r\n` +
        `authorization: Bearer ${token}\r\nconnection: close\r\n\r\n`,
    );

    expect(answer).toMatch(/^HTTP\/1\.1 404 /);
    expect(provider.sent.text).toBe('');
    expect(answer).not.toContain(token);
    expect(
      lines.find((line) => line.reason === 'provider_path_denied'),
    ).toMatchObject({
      reason: 'provider_path_denied',
      provider: 'anthropic',
      path,
    });
    expect(JSON.stringify(lines)).not.toContain(token);
    expect(JSON.stringify(lines)).not.toContain('the-real-key');
    expect(JSON.stringify(lines)).not.toContain('never-log-me');
  });

  // Fails if someone drops Azure's `/openai` prefix (every Codex call then
  // 404s at Azure), or sends Azure's key as a bearer token (Azure answers a
  // WebSocket upgrade carrying one with a redirect that puts the key in a
  // URL, measured 2026-11-10).
  it("asks Azure for OpenAI's path under its prefix, with the key in Azure's own header", async () => {
    const provider = await standIn();
    const { port, token, lines } = await serverOver(
      provider.port,
      { credentialHeader: 'api-key', pathPrefix: '/openai' },
      'openai',
    );

    const body = '{"model":"gpt-6.1-sol"}';
    const answer = await send(
      port,
      `POST /r/${token}/v1/responses HTTP/1.1\r\nhost: g\r\n` +
        `authorization: Bearer ${token}\r\ncontent-type: application/json\r\n` +
        `content-length: ${String(body.length)}\r\nconnection: close\r\n\r\n${body}`,
    );

    expect(provider.sent.text.split('\r\n')[0]).toBe(
      'POST /openai/v1/responses HTTP/1.1',
    );
    expect(provider.sent.text).toContain('\r\napi-key: the-real-key\r\n');
    expect(provider.sent.text).not.toMatch(/\r\nauthorization:/i);
    expect(provider.sent.text).not.toContain('sk-argus-');
    expect(answer).toMatch(/^HTTP\/1\.1 200 /);
    expect(
      lines.find((line) => line.msg === 'forwarded a provider call'),
    ).toMatchObject({ provider: 'openai', path: '/openai/v1/responses' });
  });
});
