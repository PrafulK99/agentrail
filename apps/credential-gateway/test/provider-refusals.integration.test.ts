import {
  createServer as createHttpServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
  type Socket,
} from 'node:net';
import { Writable } from 'node:stream';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import type { ProviderRefusalReport } from '../src/usage/usage-sender.js';
import {
  codexMessages,
  compressedMessages,
  frame,
  UPGRADE_ANSWER,
  usageFixture,
} from './support/provider-answers.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * A provider refusing a run's call, through the whole gateway: a rate limit
 * is waited out and the request asked again in place, so the agent sees only
 * the answer after it; a refusal only we can fix is forwarded at once; and
 * every refusal is on record with the control plane before the agent can act
 * on it. A stand-in plays the provider, on the boundary every one of these
 * is decided at: what bytes a client gets, and when.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function listening<T extends Server | TcpServer>(server: T): Promise<T> {
  const accepted: Socket[] = [];
  server.on('connection', (socket: Socket) => {
    accepted.push(socket);
  });
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of accepted) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

const portOf = (server: Server | TcpServer) =>
  (server.address() as AddressInfo).port;

/** A provider that answers each request with `answer(n)`, n from 1. */
async function standIn(
  answer: (n: number, response: ServerResponse) => void,
): Promise<{ server: Server; bodies: string[] }> {
  const bodies: string[] = [];
  const server = await listening(
    createHttpServer((incoming: IncomingMessage, response) => {
      let body = '';
      incoming.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      incoming.on('end', () => {
        bodies.push(body);
        answer(bodies.length, response);
      });
    }),
  );
  return { server, bodies };
}

async function gatewayReaching(
  provider: Server | TcpServer,
  options: {
    readonly provider?: string;
    readonly expiresInMs?: number;
    readonly refusalHoldMs?: number;
    readonly takeRefusal?: (report: ProviderRefusalReport) => Promise<void>;
  } = {},
) {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      done();
    },
  });
  const usage = recordingUsageSender(
    options.takeRefusal === undefined
      ? {}
      : { takeRefusal: options.takeRefusal },
  );
  const server = await listening(
    createGatewayServer({
      usage: usage.sender,
      persona: noPersonaForwarder,
      sessions: createProviderSessions({
        headersTimeoutMs: 30_000,
        now: () => Date.now(),
      }),
      secret,
      endpointFor: () => ({
        host: '127.0.0.1',
        port: portOf(provider),
        secure: false,
        credentialHeader: 'x-api-key' as const,
        credentialPrefix: '',
      }),
      credentials: { forProvider: () => 'the-real-key' },
      headersTimeoutMs: 30_000,
      ...(options.refusalHoldMs === undefined
        ? {}
        : { refusalHoldMs: options.refusalHoldMs }),
      logger: pino({ level: 'debug' }, destination),
      now: () => Date.now(),
    }),
  );
  const token = mintSimulationRunToken({
    secret,
    executionId,
    provider: options.provider ?? 'anthropic',
    expiresAt: new Date(Date.now() + (options.expiresInMs ?? 60_000)),
  });
  return { port: portOf(server), token, lines, usage, server };
}

/** One call through the gateway, answered in full. */
function post(
  port: number,
  token: string,
  body: string,
  path = '/v1/messages',
): Promise<{
  status: number;
  headers: IncomingMessage['headers'];
  body: string;
  at: number;
}> {
  return new Promise((resolve, reject) => {
    request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: `/r/${token}${path}`,
        headers: { 'content-type': 'application/json' },
      },
      (response) => {
        let text = '';
        response.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8');
        });
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: text,
            at: Date.now(),
          });
        });
      },
    )
      .on('error', reject)
      .end(body);
  });
}

const callLine = (lines: Array<Record<string, unknown>>) =>
  lines.filter((line) => typeof line.attempts === 'number');

const RATE_LIMITED =
  '{"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}';

function rateLimited(response: ServerResponse, retryAfter: string): void {
  response.writeHead(429, {
    'content-type': 'application/json',
    'retry-after': retryAfter,
  });
  response.end(RATE_LIMITED);
}

describe('a provider that refuses a call', () => {
  // Fails if someone forwards the 429 instead of waiting it out, resends
  // anything but the request's own body, or records the refusal after the
  // answer it waited for (the control plane would clear nothing: the
  // answer's `answeredAt` must be after the refusal's `at`).
  it('waits out a rate limit and forwards only the answer after it', async () => {
    const provider = await standIn((n, response) => {
      if (n === 1) {
        rateLimited(response, '0');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(usageFixture('anthropic-messages.sse'));
    });
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
    );

    const body = '{"model":"claude-sonnet-5-5","max_tokens":1}';
    const answer = await post(port, token, body);

    expect(answer.status).toBe(200);
    expect(answer.body).toBe(usageFixture('anthropic-messages.sse'));
    expect(provider.bodies).toEqual([body, body]);
    await vi.waitFor(() => {
      expect(usage.events.map((event) => event.kind)).toEqual([
        'refusal',
        'usage',
      ]);
    });
    const [refusal] = usage.refusals;
    const [report] = usage.reports;
    expect(refusal).toMatchObject({
      executionId,
      provider: 'anthropic',
      status: 429,
      reason: 'rate_limit',
    });
    expect(report).toMatchObject({ completed: true, outputTokens: 177 });
    expect(Date.parse(report?.answeredAt ?? '')).toBeGreaterThanOrEqual(
      Date.parse(refusal?.at ?? ''),
    );
    expect(callLine(lines)).toMatchObject([{ status: 200, attempts: 2 }]);
  });

  // Fails if someone waits out an empty balance (it never clears inside a
  // run), or forwards it before the control plane has taken the refusal
  // (the agent could exit, and the run be blamed on it, before the refusal
  // is on record).
  it('forwards an empty balance at once, once the control plane has it on record', async () => {
    const credit =
      '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';
    const provider = await standIn((_n, response) => {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(credit);
    });
    let takenAt = 0;
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
      {
        takeRefusal: () =>
          new Promise((resolve) => {
            setTimeout(() => {
              takenAt = Date.now();
              resolve();
            }, 150);
          }),
      },
    );

    const answer = await post(port, token, '{}');

    expect(answer).toMatchObject({ status: 400, body: credit });
    expect(provider.bodies).toHaveLength(1);
    expect(usage.refusals).toMatchObject([{ status: 400, reason: 'credit' }]);
    expect(usage.refusals[0]?.retryAt).toBeUndefined();
    expect(takenAt).toBeGreaterThan(0);
    expect(answer.at).toBeGreaterThanOrEqual(takenAt);
    expect(callLine(lines)).toMatchObject([
      { status: 400, attempts: 1, refusal: 'credit', refusalFinal: true },
    ]);
  });

  // Fails if someone lets a held request outlive its run token, or answers
  // the agent with anything but the provider's own last refusal when it ends.
  it('forwards the last refusal when the token expires during the wait', async () => {
    const provider = await standIn((_n, response) => {
      rateLimited(response, '60');
    });
    const { port, token, lines } = await gatewayReaching(provider.server, {
      expiresInMs: 1_500,
    });

    const answer = await post(port, token, '{}');

    expect(answer).toMatchObject({ status: 429, body: RATE_LIMITED });
    expect(provider.bodies).toHaveLength(1);
    expect(callLine(lines)).toMatchObject([
      { status: 429, ended: 'token_expired', refusal: 'rate_limit' },
    ]);
  });

  // Fails if someone holds a request past the bound (the agent abandons it
  // mid-wait at its own deadline), stops holding the agent's next request
  // once one has been forwarded, or reports only a held request's first
  // refusal (another call's completed answer would clear it, and the
  // refusal the agent was finally given would be off the record).
  it('forwards the last refusal at the hold bound, and holds the next request again', async () => {
    let clearsAt = Number.POSITIVE_INFINITY;
    const provider = await standIn((_n, response) => {
      if (Date.now() < clearsAt) {
        response.writeHead(429, {
          'content-type': 'application/json',
          'retry-after-ms': '20',
        });
        response.end(RATE_LIMITED);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"id":"ok"}');
    });
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
      { refusalHoldMs: 300 },
    );

    const startedAt = Date.now();
    const first = await post(port, token, '{}');
    expect(first).toMatchObject({ status: 429, body: RATE_LIMITED });
    // Bounded by the hold, give or take one try.
    expect(first.at - startedAt).toBeLessThan(1_000);

    clearsAt = Date.now() + 150;
    const second = await post(port, token, '{}');

    expect(second).toMatchObject({ status: 200, body: '{"id":"ok"}' });
    const [firstLine, secondLine] = callLine(lines);
    expect(firstLine).toMatchObject({ status: 429, refusal: 'rate_limit' });
    expect(firstLine).not.toHaveProperty('ended');
    expect(firstLine?.attempts).toBeGreaterThan(1);
    const refusedTries =
      Number(firstLine?.attempts) + Number(secondLine?.attempts) - 1;
    expect(usage.refusals).toHaveLength(refusedTries);
    expect(secondLine).toMatchObject({ status: 200 });
    expect(secondLine?.attempts).toBeGreaterThan(1);
  });

  // Fails if someone sleeps to the hold bound and asks again when the
  // provider's own wait runs past it: that request is refused again and
  // keeps the agent waiting past the bound for nothing. Also fails if someone
  // drops `retryAt` when `retry-after-ms` exceeds the hold, prefers
  // `retry-after` over `retry-after-ms`, or alters the forwarded 429 headers.
  it("forwards the refusal at once when the provider's wait would outlast the hold, propagating exact retryAt and original headers", async () => {
    const provider = await standIn((_n, response) => {
      response.writeHead(429, {
        'content-type': 'application/json',
        'retry-after-ms': '300000',
        'retry-after': '60',
      });
      response.end(RATE_LIMITED);
    });
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
      { provider: 'openai', refusalHoldMs: 1_000 },
    );

    const startedAt = Date.now();
    const answer = await post(port, token, '{}', '/v1/responses');

    expect(answer).toMatchObject({ status: 429, body: RATE_LIMITED });
    expect(answer.headers).toMatchObject({
      'retry-after-ms': '300000',
      'retry-after': '60',
    });
    expect(answer.at - startedAt).toBeLessThan(900);
    expect(provider.bodies).toHaveLength(1);
    expect(usage.refusals).toHaveLength(1);
    const [refusal] = usage.refusals;
    expect(refusal).toMatchObject({
      provider: 'openai',
      status: 429,
      reason: 'rate_limit',
    });
    expect(refusal?.retryAt).toBeDefined();
    expect(
      Date.parse(refusal?.retryAt ?? '') - Date.parse(refusal?.at ?? ''),
    ).toBe(300_000);
    expect(callLine(lines)).toMatchObject([
      { status: 429, attempts: 1, refusal: 'rate_limit' },
    ]);
  });

  // Fails if someone waits for the control plane to take the refusal
  // without bounding that wait by the hold: with the control plane down, the
  // agent's request would hang until it gave up on it or its token expired.
  // Or if someone forwards it without the error log line that says so.
  it.each([
    ['a rate limit', 429, RATE_LIMITED],
    [
      'an empty balance',
      400,
      '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}',
    ],
  ] as const)(
    'forwards %s within the hold when the control plane never takes it',
    async (_name, status, body) => {
      const provider = await standIn((_n, response) => {
        response.writeHead(status, {
          'content-type': 'application/json',
          'retry-after': '1',
        });
        response.end(body);
      });
      const { port, token, lines } = await gatewayReaching(provider.server, {
        refusalHoldMs: 500,
        takeRefusal: () => new Promise<void>(() => undefined),
      });

      const startedAt = Date.now();
      const answer = await post(port, token, '{}');

      expect(answer).toMatchObject({ status, body });
      expect(answer.at - startedAt).toBeLessThan(1_500);
      expect(provider.bodies).toHaveLength(1);
      // The call's error line, then its own.
      expect(callLine(lines)).toMatchObject([
        {
          level: 50,
          msg: 'forwarded a provider refusal the control plane had not taken',
          refusalUnacknowledged: true,
        },
        { status, attempts: 1, refusalUnacknowledged: true },
      ]);
    },
  );

  // Fails if someone keeps asking a provider for a client that has gone
  // (spending the run's money on an answer nobody reads), or drops the
  // refusal from the record when the agent leaves.
  it('asks nothing more once the client hangs up during the wait, and keeps the refusal on record', async () => {
    const provider = await standIn((_n, response) => {
      rateLimited(response, '1');
    });
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
    );

    const client = connect(port, '127.0.0.1', () => {
      client.write(
        `POST /r/${token}/v1/messages HTTP/1.1\r\nhost: g\r\n` +
          'content-length: 2\r\n\r\n{}',
      );
    });
    client.on('error', () => undefined);
    await vi.waitFor(() => {
      expect(usage.refusals).toHaveLength(1);
    });
    client.destroy();
    await vi.waitFor(() => {
      expect(callLine(lines)).toMatchObject([
        { status: 429, ended: 'client_gone' },
      ]);
    });
    // Past the provider's `retry-after`: nothing more was asked.
    await new Promise((resolve) => setTimeout(resolve, 1_300));

    expect(provider.bodies).toHaveLength(1);
    expect(usage.refusals).toMatchObject([{ reason: 'rate_limit' }]);
  });

  // Fails if someone resends a request whose answer had begun (the agent
  // would get a second answer spliced onto the first, billed twice), loses
  // a refusal that arrives inside a stream, or calls such an answer complete
  // (the control plane would clear the refusal it ended with).
  it('never resends a stream that broke off with a refusal, and records it', async () => {
    const fixture = usageFixture('anthropic-messages.sse');
    const start = fixture.slice(
      0,
      fixture.indexOf('event: content_block_start'),
    );
    const provider = await standIn((_n, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(
        `${start}event: error\n` +
          'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
      );
    });
    const { port, token, usage } = await gatewayReaching(provider.server);

    const answer = await post(port, token, '{}');

    expect(answer.status).toBe(200);
    expect(answer.body).toContain('overloaded_error');
    expect(provider.bodies).toHaveLength(1);
    await vi.waitFor(() => {
      expect(usage.reports).toHaveLength(1);
    });
    expect(usage.refusals).toMatchObject([{ status: 200, reason: 'overload' }]);
    // Fails if someone omits the backoff fallback `retryAt` on a structured
    // stream refusal that carries no provider retry hint.
    const streamRefusal = usage.refusals[0];
    expect(streamRefusal?.retryAt).toBeDefined();
    const fallbackDelayMs =
      Date.parse(streamRefusal?.retryAt ?? '') -
      Date.parse(streamRefusal?.at ?? '');
    expect(fallbackDelayMs).toBeGreaterThanOrEqual(500);
    expect(fallbackDelayMs).toBeLessThanOrEqual(1_000);
    expect(usage.reports[0]).toMatchObject({ completed: false });
  });

  // Fails if someone ignores the HTTP response's `Retry-After` header on an
  // SSE stream and falls back to default short backoff when an in-stream
  // rate-limit event arrives.
  it('propagates SSE response Retry-After header deadline when an in-stream rate-limit event arrives', async () => {
    const provider = await standIn((_n, response) => {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'retry-after': '300',
      });
      response.end(
        'event: error\n' +
          'data: {"type":"error","error":{"type":"rate_limit_error","message":"Rate limit exceeded"}}\n\n',
      );
    });
    const { port, token, usage } = await gatewayReaching(provider.server);

    const answer = await post(port, token, '{}');

    expect(answer.status).toBe(200);
    await vi.waitFor(() => {
      expect(usage.refusals).toHaveLength(1);
    });
    const [refusal] = usage.refusals;
    expect(refusal).toMatchObject({ status: 200, reason: 'rate_limit' });
    expect(refusal?.retryAt).toBeDefined();
    const delayMs =
      Date.parse(refusal?.retryAt ?? '') - Date.parse(refusal?.at ?? '');
    expect(delayMs).toBeGreaterThan(295_000);
    expect(delayMs).toBeLessThanOrEqual(300_000);
  });

  // Fails if an out-of-range `retry-after-ms` like `10000000000000000` throws
  // `RangeError` when formatting `retryAt` instead of falling back to backoff
  // and forwarding the refusal cleanly.
  it('handles out-of-range retry-after-ms without RangeError and forwards the refusal cleanly', async () => {
    const provider = await standIn((_n, response) => {
      response.writeHead(429, {
        'content-type': 'application/json',
        'retry-after-ms': '10000000000000000',
      });
      response.end(RATE_LIMITED);
    });
    const { port, token, lines, usage } = await gatewayReaching(
      provider.server,
      { provider: 'openai', refusalHoldMs: 300 },
    );

    const answer = await post(port, token, '{}', '/v1/responses');

    expect(answer).toMatchObject({ status: 429, body: RATE_LIMITED });
    expect(usage.refusals).toHaveLength(1);
    const [refusal] = usage.refusals;
    expect(refusal).toMatchObject({
      provider: 'openai',
      status: 429,
      reason: 'rate_limit',
    });
    expect(refusal?.retryAt).toBeDefined();
    const delayMs =
      Date.parse(refusal?.retryAt ?? '') - Date.parse(refusal?.at ?? '');
    expect(Number.isFinite(delayMs)).toBe(true);
    expect(delayMs).toBeGreaterThanOrEqual(500);
    expect(delayMs).toBeLessThanOrEqual(1_000);
    expect(lines.filter((line) => line.level === 50)).toEqual([]);
  });

  // Fails if someone resends after a connection reset: the provider may have
  // started the work, and a resend could run it twice.
  it('never resends a request whose connection was reset before any answer', async () => {
    let asked = 0;
    const provider = await listening(
      createTcpServer((socket) => {
        socket.once('data', () => {
          asked += 1;
          socket.resetAndDestroy();
        });
      }),
    );
    const { port, token, usage } = await gatewayReaching(provider);

    const answer = await post(port, token, '{}');

    expect(answer.status).toBe(502);
    expect(asked).toBe(1);
    expect(usage.refusals).toEqual([]);
  });
});

/** An upgrade through the gateway; everything the client receives. */
function upgradeThrough(
  port: number,
  token: string,
  until: (received: Buffer) => boolean,
): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const client = connect(port, '127.0.0.1', () => {
      client.write(
        `GET /r/${token}/v1/responses HTTP/1.1\r\nhost: g\r\n` +
          'upgrade: websocket\r\nconnection: Upgrade\r\n' +
          'sec-websocket-version: 13\r\n' +
          'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
      );
    });
    client.on('error', () => undefined);
    client.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      const received = Buffer.concat(chunks);
      if (until(received)) {
        client.end();
        resolve(received);
      }
    });
  });
}

describe('a provider that refuses a WebSocket', () => {
  // Fails if someone forwards a refused upgrade before reading all of it
  // (a chunked body arrives in pieces), forwards a rate limit instead of
  // asking again, or loses the refusal.
  it('waits out a refused upgrade, read whole though chunked, and relays the one after it', async () => {
    const sent = Buffer.concat([
      Buffer.from(UPGRADE_ANSWER),
      ...compressedMessages(codexMessages()).map((payload) =>
        frame(payload, { fin: true, compressed: true, opcode: 0x1 }),
      ),
    ]);
    let upgrades = 0;
    const provider = await listening(
      createTcpServer((socket) => {
        let asked = '';
        socket.on('data', (chunk: Buffer) => {
          asked += chunk.toString('latin1');
          if (!asked.includes('\r\n\r\n')) return;
          upgrades += 1;
          if (upgrades === 1) {
            socket.write(
              'HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\n' +
                'retry-after: 0\r\ntransfer-encoding: chunked\r\n\r\n' +
                '10\r\n{"error":{"code"\r\n',
            );
            setTimeout(() => {
              socket.end(
                ':"rate_limit_exceeded"}}'.length.toString(16) +
                  '\r\n:"rate_limit_exceeded"}}\r\n0\r\n\r\n',
              );
            }, 50);
            return;
          }
          socket.write(sent);
        });
      }),
    );
    const { port, token, usage, lines } = await gatewayReaching(provider, {
      provider: 'openai',
    });

    const received = await upgradeThrough(
      port,
      token,
      (bytes) => bytes.length >= sent.length,
    );

    expect(received.equals(sent)).toBe(true);
    expect(upgrades).toBe(2);
    expect(usage.refusals).toMatchObject([
      { provider: 'openai', status: 429, reason: 'rate_limit' },
    ]);
    await vi.waitFor(() => {
      expect(callLine(lines)).toMatchObject([{ status: 101, attempts: 2 }]);
    });
  });

  // Fails if someone stops reading refusals on an open WebSocket, or dates a
  // later answer on it by the connection rather than by its own beginning
  // (a recovery on the same connection would never clear the refusal).
  it('records an error message on an open WebSocket, and dates each later answer by its own beginning', async () => {
    const error =
      '{"type":"error","status":429,"error":{"type":"invalid_request_error","code":"rate_limit_exceeded","message":"Rate limit reached"}}';
    const [errorFrame, ...answerFrames] = compressedMessages([
      error,
      ...codexMessages(),
    ]).map((payload) =>
      frame(payload, { fin: true, compressed: true, opcode: 0x1 }),
    );
    const provider = await listening(
      createTcpServer((socket) => {
        let asked = '';
        socket.on('data', (chunk: Buffer) => {
          asked += chunk.toString('latin1');
          if (!asked.includes('\r\n\r\n')) return;
          socket.write(
            Buffer.concat([Buffer.from(UPGRADE_ANSWER), errorFrame as Buffer]),
          );
          setTimeout(() => {
            socket.write(Buffer.concat(answerFrames));
          }, 30);
        });
      }),
    );
    const { port, token, usage } = await gatewayReaching(provider, {
      provider: 'openai',
    });

    const total =
      UPGRADE_ANSWER.length +
      (errorFrame as Buffer).length +
      Buffer.concat(answerFrames).length;
    await upgradeThrough(port, token, (bytes) => bytes.length >= total);

    await vi.waitFor(() => {
      expect(usage.reports).toHaveLength(4);
    });
    expect(usage.events[0]?.kind).toBe('refusal');
    expect(usage.refusals).toMatchObject([
      { provider: 'openai', status: 429, reason: 'rate_limit' },
    ]);
    const refusedAt = Date.parse(usage.refusals[0]?.at ?? '');
    for (const report of usage.reports) {
      expect(report.completed).toBe(true);
      expect(Date.parse(report.answeredAt)).toBeGreaterThan(refusedAt);
    }
  });
});
