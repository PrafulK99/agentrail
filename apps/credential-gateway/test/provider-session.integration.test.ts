import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * A provider whose key is traded for a session, as Cursor's is: the container
 * must never hold a session token, and every call it makes must reach the
 * provider with a real one that will not run out under it.
 *
 * A stand-in plays Cursor: it answers the trade with a JWT-shaped token whose
 * `exp` it chooses, and records the credential every other call carried.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';
const EXCHANGE = '/auth/exchange_user_api_key';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function listen(server: HttpServer): Promise<number> {
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as AddressInfo).port;
}

function jwt(exp: number, mark: string): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ exp, sub: mark })}.signature-${mark}`;
}

interface TradeAnswer {
  readonly status: number;
  readonly token?: string;
  /** Sent as it is, when a test needs an answer that is not a session. */
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Cursor, as far as the gateway can see it. */
async function standInCursor(options: {
  answerTrade: (count: number) => TradeAnswer;
}) {
  const trades: string[] = [];
  const calls: Array<{ path: string; authorization: string }> = [];
  const port = await listen(
    createServer((request, response) => {
      const authorization = request.headers.authorization ?? '';
      if (request.url === EXCHANGE) {
        trades.push(authorization);
        const answer = options.answerTrade(trades.length);
        response.writeHead(answer.status, {
          'content-type': 'application/json',
          ...answer.headers,
        });
        response.end(
          answer.body ??
            (answer.token === undefined
              ? '{}'
              : JSON.stringify({
                  accessToken: answer.token,
                  refreshToken: answer.token,
                })),
        );
        return;
      }
      calls.push({ path: request.url ?? '', authorization });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    }),
  );
  return { port, trades, calls };
}

/**
 * A gateway in front of the stand-in, its sessions on a clock the test moves.
 * Admission keeps the real clock, and run tokens are minted against it.
 */
async function gatewayFor(cursorPort: number, clock: () => number = Date.now) {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      done();
    },
  });
  const usage = recordingUsageSender();
  const server = createGatewayServer({
    usage: usage.sender,
    persona: noPersonaForwarder,
    secret,
    endpointFor: () => ({
      host: '127.0.0.1',
      port: cursorPort,
      secure: false,
      credentialHeader: 'authorization',
      credentialPrefix: 'Bearer ',
      session: { exchangePath: EXCHANGE },
    }),
    credentials: { forProvider: () => 'the-real-key' },
    sessions: createProviderSessions({ headersTimeoutMs: 5_000, now: clock }),
    headersTimeoutMs: 5_000,
    logger: pino({ level: 'debug' }, destination),
    now: () => Date.now(),
  });
  const port = await listen(server);
  /** The address of a run whose token lives this many minutes. */
  const runFor = (minutes: number, execution = executionId) => {
    const token = mintSimulationRunToken({
      secret,
      executionId: execution,
      provider: 'cursor',
      expiresAt: new Date(Date.now() + minutes * 60_000),
    });
    return { base: `http://127.0.0.1:${String(port)}/r/${token}`, token };
  };
  return { lines, runFor, refusals: usage.refusals };
}

const call = (base: string, path: string) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: 'Bearer a-stand-in' },
    body: '{}',
  });

/** Sessions that last an hour from their trade, on the given clock. */
const hourLong = (clock: () => number) => (count: number) => ({
  status: 200,
  token: jwt(Math.floor(clock() / 1000) + 3600, `session-${String(count)}`),
});

describe('a provider that trades its key for a session', () => {
  it('never hands the container a session, and puts its own on every call', async () => {
    const real = jwt(Math.floor(Date.now() / 1000) + 3600, 'real');
    const cursor = await standInCursor({
      answerTrade: () => ({ status: 200, token: real }),
    });
    const { runFor } = await gatewayFor(cursor.port);
    const { base, token } = runFor(35);

    // The container trades what it holds -- a run token -- as Cursor does.
    const traded = await fetch(`${base}${EXCHANGE}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(traded.status).toBe(200);
    const answer = (await traded.json()) as {
      accessToken: string;
      refreshToken: string;
    };
    expect(answer.accessToken).not.toBe(real);
    expect(answer.refreshToken).not.toBe(real);
    // Shaped like the real one, so a client reading its claims finds them.
    expect(answer.accessToken.split('.').slice(0, 2)).toEqual(
      real.split('.').slice(0, 2),
    );

    const used = await fetch(`${base}/aiserver.v1.AiService/GetUsableModels`, {
      method: 'POST',
      headers: { authorization: `Bearer ${answer.accessToken}` },
      body: '{}',
    });
    expect(used.status).toBe(200);

    // The provider saw the real key once, from the gateway's own trade, and
    // the call with the real session -- never the stand-in or the run token.
    expect(cursor.trades).toEqual(['Bearer the-real-key']);
    expect(cursor.calls).toEqual([
      {
        path: '/aiserver.v1.AiService/GetUsableModels',
        authorization: `Bearer ${real}`,
      },
    ]);
  });

  it('trades again when its session would not outlive the run', async () => {
    let offset = 0;
    const clock = () => Date.now() + offset;
    const cursor = await standInCursor({ answerTrade: hourLong(clock) });
    const { runFor } = await gatewayFor(cursor.port, clock);

    await call(runFor(35).base, '/agent.v1.AgentService/RunSSE');
    // Forty minutes on, a run whose token outlives the session held.
    offset = 40 * 60_000;
    await call(runFor(75).base, '/agent.v1.AgentService/RunSSE');

    expect(cursor.trades.length).toBe(2);
    expect(cursor.calls.at(-1)?.authorization).toContain(
      jwt(0, 'session-2').split('.')[2],
    );
  });

  it('holds one session through a run longer than a session, trading only as it runs down', async () => {
    let offset = 0;
    const clock = () => Date.now() + offset;
    const cursor = await standInCursor({ answerTrade: hourLong(clock) });
    const { runFor } = await gatewayFor(cursor.port, clock);
    // A two-hour run: no session can outlive it.
    const { base } = runFor(120);

    await call(base, '/agent.v1.AgentService/RunSSE');
    offset = 4 * 60_000;
    await call(base, '/agent.v1.AgentService/RunSSE');
    expect(cursor.trades.length).toBe(1);

    // Less is left than a fresh hour less the five-minute margin.
    offset = 6 * 60_000;
    await call(base, '/agent.v1.AgentService/RunSSE');
    expect(cursor.trades.length).toBe(2);
    expect(cursor.calls.at(-1)?.authorization).toContain(
      jwt(0, 'session-2').split('.')[2],
    );
  });

  // Fails if someone lets the shared trade's refusal be judged once for
  // every run waiting on it (one run's token dying, or its leaving, would
  // stop the others), records it against one execution only, or answers a
  // rate-limited trade at once instead of waiting it out.
  it('waits out a rate-limited trade for each run waiting on it, each under its own token', async () => {
    const cursor = await standInCursor({
      answerTrade: (count) =>
        count === 1
          ? {
              status: 429,
              body: '{"error":"rate limited"}',
              headers: { 'retry-after': '2' },
            }
          : hourLong(Date.now)(count),
    });
    const { lines, runFor, refusals } = await gatewayFor(cursor.port);
    const shortRun = '0193f8c2-e7c2-7000-8000-0000000005a0';
    const longRun = '0193f8c2-e7c2-7000-8000-0000000005a1';

    // A token's expiry is whole seconds: this one dies 0.3 to 1.3 s from
    // now, inside the provider's two-second `retry-after`; the other long
    // after it.
    const shortMinutes =
      (Math.ceil((Date.now() + 300) / 1000) * 1000 - Date.now()) / 60_000;
    const [short, long] = await Promise.all([
      call(
        runFor(shortMinutes, shortRun).base,
        '/agent.v1.AgentService/RunSSE',
      ),
      call(runFor(35, longRun).base, '/agent.v1.AgentService/RunSSE'),
    ]);

    expect(short.status).toBe(502);
    expect(long.status).toBe(200);
    expect(
      refusals.map((refusal) => [refusal.executionId, refusal.reason]),
    ).toEqual(
      expect.arrayContaining([
        [shortRun, 'rate_limit'],
        [longRun, 'rate_limit'],
      ]),
    );
    expect(refusals).toHaveLength(2);
    expect(cursor.calls.map((one) => one.path)).toEqual([
      '/agent.v1.AgentService/RunSSE',
    ]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        status: 502,
        executionId: shortRun,
        reason: '127.0.0.1 refused to open a session: 429',
      }),
    );
  });

  it("answers a session it could not open as the deployment's fault, and logs why", async () => {
    const cursor = await standInCursor({
      answerTrade: () => ({ status: 401 }),
    });
    const { lines, runFor } = await gatewayFor(cursor.port);

    const answer = await call(
      runFor(35).base,
      '/aiserver.v1.AiService/GetUsableModels',
    );

    expect(answer.status).toBe(502);
    expect(cursor.calls).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        status: 502,
        reason: '127.0.0.1 refused to open a session: 401',
        provider: 'cursor',
      }),
    );
  });

  it("answers a session it could not read as the deployment's fault", async () => {
    let answers = 0;
    const cursor = await standInCursor({
      // Not JSON, then JSON that is no session at all.
      answerTrade: () => ({
        status: 200,
        body: (answers += 1) === 1 ? 'not a session' : 'null',
      }),
    });
    const { lines, runFor } = await gatewayFor(cursor.port);

    const answer = await call(
      runFor(35).base,
      '/aiserver.v1.AiService/GetUsableModels',
    );

    expect(answer.status).toBe(502);
    expect(lines).toContainEqual(
      expect.objectContaining({
        status: 502,
        reason:
          '127.0.0.1 answered a session trade with something that is not a session',
      }),
    );

    const again = await call(
      runFor(35).base,
      '/aiserver.v1.AiService/GetUsableModels',
    );
    expect(again.status).toBe(502);
    expect(lines).toContainEqual(
      expect.objectContaining({
        status: 502,
        reason:
          '127.0.0.1 opened a session without an access token that says when it expires',
      }),
    );
  });
});
