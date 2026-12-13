import type { Server } from 'node:http';
import {
  createServer as createTcpServer,
  connect,
  type AddressInfo,
  type Server as TcpServer,
  type Socket,
} from 'node:net';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * The transport every Codex run uses.
 *
 * Nothing executed this file before: a `throw` as the first statement of
 * `relayUpgrade` left every test green, because the two tests that sent an
 * upgrade were both refused at admission and returned before the relay was
 * reached. So the handshake rewrite that carries the real provider key, the
 * backpressure pair, and the expiry that stops an orphaned container spending
 * were all deletable with nothing going red.
 *
 * A raw TCP stand-in plays the provider, which is what `ProviderEndpoint`'s
 * `port` and `secure` fields exist for. In production both are always 443 and
 * true.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const executionId = '0193f8c2-e7c2-7000-8000-00000000c0de';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function trackTcp(server: TcpServer): TcpServer {
  // `net.Server.close` waits for open connections and has no
  // `closeAllConnections`, so the sockets it accepted are destroyed here or
  // the teardown hangs.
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
  return server;
}

function trackHttp(server: Server): Server {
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

const portOf = (server: TcpServer | Server) =>
  (server.address() as AddressInfo).port;

async function listening<T extends TcpServer | Server>(server: T): Promise<T> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

/**
 * The gateway, pointed at a stand-in. `openai` is used because its endpoint
 * carries the `Authorization: Bearer` shape Codex sends.
 */
async function gatewayReaching(
  providerPort: number,
  options: { expiresIn: number; headersTimeoutMs?: number },
) {
  const lines: Array<Record<string, unknown>> = [];
  const logger = pino(
    { level: 'debug' },
    {
      write(chunk: string) {
        lines.push(JSON.parse(chunk) as Record<string, unknown>);
      },
    },
  );
  const server = trackHttp(
    createGatewayServer({
      usage: recordingUsageSender().sender,
      persona: noPersonaForwarder,
      sessions: createProviderSessions({
        headersTimeoutMs: 30_000,
        now: () => Date.now(),
      }),
      secret,
      credentials: { forProvider: () => 'the-real-provider-key' },
      headersTimeoutMs: options.headersTimeoutMs ?? 30_000,
      logger,
      now: () => Date.now(),
      // Production is always 443 and TLS; a stand-in can be neither.
      endpointFor: () => ({
        host: '127.0.0.1',
        port: providerPort,
        secure: false,
        credentialHeader: 'authorization' as const,
        credentialPrefix: 'Bearer ',
      }),
    }),
  );
  await listening(server);
  const token = mintSimulationRunToken({
    secret,
    executionId,
    provider: 'openai',
    expiresAt: new Date(Date.now() + options.expiresIn),
  });
  return { port: portOf(server), token, lines };
}

/**
 * The one line the gateway keeps about a call. A refusal is logged with the
 * same transport, so it is selected by message: a forwarded call and a failed
 * one are both records of a call, and a refusal is not.
 */
const callRecord = (lines: Array<Record<string, unknown>>) =>
  lines.find(
    (line) =>
      line.msg === 'forwarded a provider call' ||
      line.msg === 'a provider call failed',
  );

function upgradeTo(port: number, token: string): Socket {
  const client = connect(port, '127.0.0.1', () => {
    client.write(
      `GET /r/${token}/v1/responses HTTP/1.1\r\nhost: g\r\n` +
        'upgrade: websocket\r\nconnection: Upgrade\r\n' +
        'sec-websocket-version: 13\r\n' +
        'sec-websocket-key: t/3mP1HWgUlm4ksdEWwLzw==\r\n' +
        'authorization: Bearer the-worthless-run-token\r\n\r\n',
    );
  });
  client.on('error', () => undefined);
  return client;
}

describe('relaying a websocket to a provider', () => {
  it('swaps the credential on the handshake and carries the bytes back', async () => {
    let seen = '';
    const provider = await listening(
      trackTcp(
        createTcpServer((socket) => {
          socket.on('data', (chunk: Buffer) => {
            seen += chunk.toString('utf8');
            if (!seen.includes('\r\n\r\n')) return;
            socket.write(
              'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n' +
                'connection: Upgrade\r\n' +
                'sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n',
            );
            socket.write(Buffer.alloc(64_000, 0x41));
            socket.end();
          });
        }),
      ),
    );
    const { port, token, lines } = await gatewayReaching(portOf(provider), {
      expiresIn: 60_000,
    });

    const client = upgradeTo(port, token);
    let received = 0;
    client.on('data', (chunk: Buffer) => {
      received += chunk.length;
    });
    await new Promise<void>((resolve) => {
      client.on('close', () => {
        resolve();
      });
    });

    // The real key reached the provider; the container's token did not.
    expect(seen).toContain('authorization: Bearer the-real-provider-key');
    expect(seen).not.toContain('the-worthless-run-token');
    // The provider is asked for its own path. The run token was in the URL on
    // the way in, and is nowhere on the way out, nor in the log.
    expect(seen.split('\r\n')[0]).toBe('GET /v1/responses HTTP/1.1');
    expect(seen).not.toContain('sk-argus-');
    expect(JSON.stringify(lines)).not.toContain('sk-argus-');
    // The client's own key is forwarded untouched, which is what makes the
    // provider's `sec-websocket-accept` valid for it.
    expect(seen).toContain('sec-websocket-key: t/3mP1HWgUlm4ksdEWwLzw==');
    expect(seen).toContain('host: 127.0.0.1');
    // Handshake plus every byte after it.
    expect(received).toBeGreaterThan(64_000);

    const call = callRecord(lines);
    expect(call).toMatchObject({
      status: 101,
      executionId,
      provider: 'openai',
    });
    expect(call?.bytesFromProvider).toBeGreaterThan(64_000);
  });

  it('waits for the whole status line before believing it', async () => {
    // TCP does not promise the line arrives in one read. Marking the
    // handshake seen on whatever the first chunk held recorded a working turn
    // as `failed` -- and cleared the only timer that would close a provider
    // which then stopped talking.
    const provider = await listening(
      trackTcp(
        createTcpServer((socket) => {
          socket.on('data', () => {
            socket.write('HTTP/1.1 10');
            setTimeout(() => {
              socket.write(
                '1 Switching Protocols\r\nupgrade: websocket\r\n' +
                  'connection: Upgrade\r\n\r\n',
              );
              socket.write(Buffer.alloc(1_000, 0x41));
              socket.end();
            }, 60);
          });
        }),
      ),
    );
    const { port, token, lines } = await gatewayReaching(portOf(provider), {
      expiresIn: 60_000,
    });

    const client = upgradeTo(port, token);
    client.resume();
    await new Promise<void>((resolve) => {
      client.on('close', () => {
        resolve();
      });
    });

    // 101, not 10 and not failed.
    expect(callRecord(lines)).toMatchObject({ status: 101 });
  });

  it('closes a relay whose token expires while it is open', async () => {
    // A run ends and its container is destroyed -- but a container orphaned by
    // a dead runner keeps going, holding a credential, with nothing else left
    // that would stop it spending. Admission is a moment; this holds it.
    const provider = await listening(
      trackTcp(
        createTcpServer((socket) => {
          socket.on('data', () => {
            socket.write(
              'HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\n' +
                'connection: Upgrade\r\n\r\n',
            );
            // and then holds the stream open, as a turn does
          });
        }),
      ),
    );
    // Long enough to connect and be relayed, short enough to die inside it.
    const { port, token, lines } = await gatewayReaching(portOf(provider), {
      expiresIn: 1_200,
    });

    const client = upgradeTo(port, token);
    client.resume();
    await new Promise<void>((resolve) => {
      client.on('close', () => {
        resolve();
      });
    });

    const call = callRecord(lines);
    expect(call).toMatchObject({ status: 101, ended: 'token_expired' });
    expect(call).not.toHaveProperty('err');
  });

  it('gives up on a provider that takes the connection and never answers', async () => {
    const provider = await listening(
      trackTcp(createTcpServer(() => undefined)),
    );
    const { port, token, lines } = await gatewayReaching(portOf(provider), {
      expiresIn: 60_000,
      headersTimeoutMs: 250,
    });

    const client = upgradeTo(port, token);
    client.resume();
    await new Promise<void>((resolve) => {
      client.on('close', () => {
        resolve();
      });
    });

    // The agent is not left waiting on its own timeout, and the record says
    // the provider never answered rather than blaming the container.
    const call = callRecord(lines);
    expect(call).toMatchObject({ status: 'failed' });
    expect(call).not.toHaveProperty('ended');
  });
});
