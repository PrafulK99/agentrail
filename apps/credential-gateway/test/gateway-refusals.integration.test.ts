import type { Server } from 'node:http';
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
  type Socket,
} from 'node:net';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

import { createProviderCredentials } from '../src/credentials/provider-credential.js';
import { createProviderEndpoints } from '../src/forwarding/provider-endpoint.js';
import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * What the gateway does with calls it will not forward.
 *
 * A listening socket, because that is the boundary: the risk is not what the
 * code decides but what a client is left holding. An upgrade that is neither
 * accepted nor answered leaves an agent waiting on its own timeout, which a
 * test of the decision alone would never show.
 *
 * Nothing here reaches a provider. Forwarding is proven by running a real
 * agent through a real gateway and reporting what happened, which is the same
 * standard the runner holds itself to for anything only a container can show.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';

/**
 * The log is the other half of every answer here, and with no token counting
 * it is the only record a call has. A refusal tells a container one word by
 * design -- "a container told which part failed is a container told how to
 * make a better one" -- so the reason exists nowhere else, and an operator
 * needs it to tell an expired token from a gateway holding the wrong secret.
 */
interface Captured {
  readonly logger: pino.Logger;
  readonly lines: Array<Record<string, unknown>>;
}

function capturingLogger(): Captured {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString('utf8')) as Record<string, unknown>);
      done();
    },
  });
  return { logger: pino({ level: 'debug' }, destination), lines };
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    ),
  );
});

async function listening(captured?: Captured): Promise<number> {
  const server = createGatewayServer({
    usage: recordingUsageSender().sender,
    persona: noPersonaForwarder,
    sessions: createProviderSessions({
      headersTimeoutMs: 30_000,
      now: () => Date.now(),
    }),
    secret,
    endpointFor: createProviderEndpoints({}),
    // No keys at all: nothing below should ever get far enough to want one.
    credentials: createProviderCredentials({
      AGENTRAIL_GATEWAY_PORT: 0,
      AGENTRAIL_GATEWAY_HOST: '127.0.0.1',
      AGENTRAIL_RUN_TOKEN_SECRET: secret,
      AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3001',
      AGENTRAIL_UPSTREAM_HEADERS_TIMEOUT_MS: 1_000,
      AGENTRAIL_SHUTDOWN_SECONDS: 1,
      AGENTRAIL_ENVIRONMENT: 'test',
      AGENTRAIL_LOG_LEVEL: 'silent',
    }),
    headersTimeoutMs: 1_000,
    logger: captured?.logger ?? pino({ level: 'silent' }),
    now: () => Date.now(),
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return (server.address() as AddressInfo).port;
}

/** Sends a raw request and returns everything the server said back. */
function ask(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(port, '127.0.0.1', () => {
      socket.write(request);
    });
    let answer = '';
    socket.on('data', (chunk: Buffer) => {
      answer += chunk.toString('utf8');
    });
    socket.on('close', () => {
      resolve(answer);
    });
    socket.on('error', reject);
    // The point of the test is that the server closes. Nothing here should
    // need this, and a failure to close is the defect it is looking for.
    socket.setTimeout(3_000, () => {
      reject(new Error('the gateway left the socket open'));
    });
  });
}

describe('a call the gateway will not forward', () => {
  it('answers a refused websocket upgrade, closes the socket, and logs why', async () => {
    // An agent that gets no answer to an upgrade waits on its own timeout.
    // Measured: Codex retries the upgrade five times and only then falls back
    // to HTTPS, so a silently dropped socket is five stalls, not one.
    const captured = capturingLogger();
    const port = await listening(captured);

    const answer = await ask(
      port,
      'GET /r/sk-argus-Zm9v.YmFy/v1/responses HTTP/1.1\r\nhost: g\r\n' +
        'upgrade: websocket\r\nconnection: Upgrade\r\n' +
        'sec-websocket-key: t/3mP1HWgUlm4ksdEWwLzw==\r\nsec-websocket-version: 13\r\n\r\n',
    );

    expect(answer).toContain('HTTP/1.1 401 Unauthorized');
    expect(answer).not.toContain('101');
    // The container is told one word by design, so the log is the only place
    // the reason exists -- on this transport as on the other.
    expect(captured.lines).toMatchObject([
      { transport: 'websocket', reason: 'signature' },
    ]);
  });

  it('tells the log which part failed, while telling the caller one word', async () => {
    // Every refusal answers the same, and every refusal is distinguishable in
    // the log. Both halves matter: the first is what stops a container
    // learning how to forge a better token, the second is the only way an
    // operator finds out why a runner's calls stopped working.
    const captured = capturingLogger();
    const port = await listening(captured);
    const expired = mintSimulationRunToken({
      secret,
      executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
      provider: 'openai',
      expiresAt: new Date(Date.now() - 1_000),
    });

    const answers = [
      await ask(
        port,
        `GET /r/${expired}/v1/responses HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n`,
      ),
      await ask(
        port,
        'GET /r/sk-argus-Zm9v.YmFy/v1/responses HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n',
      ),
      await ask(
        port,
        'GET /v1/responses HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n',
      ),
    ];

    // One word to the caller, whatever went wrong with the token.
    expect(answers[0]).toContain('401');
    expect(answers[1]).toContain('401');
    expect(answers[0]?.split('\r\n\r\n')[1]).toBe(
      answers[1]?.split('\r\n\r\n')[1],
    );
    // A path that is not ours is a misconfigured base URL, not a refused run,
    // and an operator debugging one must not be shown the other.
    expect(answers[2]).toContain('404');

    // Three distinct reasons in the log.
    expect(captured.lines.map((line) => line.reason)).toEqual([
      'expired',
      'signature',
      'unmounted',
    ]);
    // And never the token, which arrived in the URL of two of them.
    expect(JSON.stringify(captured.lines)).not.toContain(expired);
    expect(JSON.stringify(captured.lines)).not.toContain('sk-argus-');
  });
});

const standIns: TcpServer[] = [];
afterEach(async () => {
  await Promise.all(
    standIns.splice(0).map(
      (standIn) =>
        new Promise<void>((resolve) => {
          standIn.close(() => {
            resolve();
          });
        }),
    ),
  );
});

/**
 * A gateway holding a key for `anthropic` and none for `openai`, in front of a
 * stand-in provider that only counts connections. The probe must never reach
 * one, whatever it answers.
 */
async function probing(captured?: Captured) {
  let connections = 0;
  const provider = createTcpServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  standIns.push(provider);
  await new Promise<void>((resolve) => {
    provider.listen(0, '127.0.0.1', resolve);
  });
  const providerPort = (provider.address() as AddressInfo).port;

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
    }),
    credentials: {
      forProvider: (name) =>
        name === 'anthropic' ? 'the-real-key' : undefined,
    },
    headersTimeoutMs: 1_000,
    logger: captured?.logger ?? pino({ level: 'silent' }),
    now: () => Date.now(),
  });
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
  };
}

const mint = (over: { secret?: string; provider?: string; expiresAt?: Date }) =>
  mintSimulationRunToken({
    secret: over.secret ?? secret,
    executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
    provider: over.provider ?? 'anthropic',
    expiresAt: over.expiresAt ?? new Date(Date.now() + 60_000),
  });

/** Both spellings an image may ask with. */
const probes = (token: string) => [`/r/${token}`, `/r/${token}/`];

describe('an image asking whether its run can be served', () => {
  // Asked before the agent starts. A gateway that cannot serve the run must
  // say so then, or the agent is launched, fails on its first call, and is
  // blamed for a run that was never its to lose.

  it('says yes when a call would be forwarded, and asks no provider', async () => {
    const { port, connections } = await probing();

    for (const path of probes(mint({}))) {
      const answer = await ask(
        port,
        `GET ${path} HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n`,
      );
      expect(answer).toMatch(/^HTTP\/1\.1 200 /);
      expect(answer).toContain('content-type: text/plain');
      expect(answer).toContain('this gateway will serve this run');
    }
    expect(connections()).toBe(0);
  });

  it('refuses a token a call would be refused with, and says only that', async () => {
    const captured = capturingLogger();
    const { port, connections } = await probing(captured);
    const tokens = [
      mint({ secret: 'a-secret-belonging-to-some-other-deployment' }),
      mint({ expiresAt: new Date(Date.now() - 1_000) }),
    ];

    const answers: string[] = [];
    for (const path of tokens.flatMap(probes)) {
      answers.push(
        await ask(
          port,
          `GET ${path} HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n`,
        ),
      );
    }

    for (const answer of answers) {
      expect(answer).toMatch(/^HTTP\/1\.1 401 /);
      expect(answer).toContain('this gateway refused the run token');
      // The same words whichever part failed; the log carries the part.
      expect(answer.split('\r\n\r\n')[1]).toBe(
        answers[0]?.split('\r\n\r\n')[1],
      );
    }
    expect(captured.lines.map((line) => line.reason)).toEqual([
      'signature',
      'signature',
      'expired',
      'expired',
    ]);
    expect(connections()).toBe(0);
  });

  it('answers 502 for a provider it holds no key for, and says so', async () => {
    const { port, connections } = await probing();

    for (const path of probes(mint({ provider: 'openai' }))) {
      const answer = await ask(
        port,
        `GET ${path} HTTP/1.1\r\nhost: g\r\nconnection: close\r\n\r\n`,
      );
      expect(answer).toMatch(/^HTTP\/1\.1 502 /);
      expect(answer).toContain(
        'the token names a provider this gateway holds no key for',
      );
    }
    expect(connections()).toBe(0);
  });
});
