import {
  createServer as createHttpServer,
  request,
  type Server,
} from 'node:http';
import {
  connect,
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
  type Socket,
} from 'node:net';

import { gzipSync } from 'node:zlib';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProviderSessions } from '../src/credentials/provider-session.js';
import { createGatewayServer } from '../src/server.js';
import {
  codexMessages,
  compressedMessages,
  frame,
  gzippedEventByEvent,
  UPGRADE_ANSWER,
  usageFixture,
} from './support/provider-answers.js';
import { noPersonaForwarder } from './support/persona-forwarder.js';
import { recordingUsageSender } from './support/usage-sender.js';

/**
 * What each call spent, read beside the forward through the whole gateway:
 * the container gets the provider's bytes exactly as they were sent, and the
 * spend goes to the control plane under the execution and provider the
 * call's run token named.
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

async function gatewayReaching(provider: Server | TcpServer, name: string) {
  const usage = recordingUsageSender();
  const gateway = await listening(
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
        credentialHeader: 'authorization' as const,
        credentialPrefix: 'Bearer ',
      }),
      credentials: { forProvider: () => 'the-real-key' },
      headersTimeoutMs: 30_000,
      logger: pino({ level: 'silent' }),
      now: () => Date.now(),
    }),
  );
  const token = mintSimulationRunToken({
    secret,
    executionId,
    provider: name,
    expiresAt: new Date(Date.now() + 60_000),
  });
  return { port: portOf(gateway), token, reports: usage.reports };
}

describe('what a call spent, through the whole gateway', () => {
  it("forwards a gzip-compressed answer byte for byte, and reports the call's usage", async () => {
    const answer = await gzippedEventByEvent(
      usageFixture('anthropic-messages.sse'),
    );
    const provider = await listening(
      createHttpServer((_request, response) => {
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'content-encoding': 'gzip',
        });
        // Two writes, as an answer arrives over time.
        const middle = answer.eventEnds[0] ?? 0;
        response.write(answer.bytes.subarray(0, middle));
        response.end(answer.bytes.subarray(middle));
      }),
    );
    const { port, token, reports } = await gatewayReaching(
      provider,
      'anthropic',
    );

    const received = await new Promise<Buffer>((resolve) => {
      request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: `/r/${token}/v1/messages?beta=true`,
          headers: { 'accept-encoding': 'gzip, deflate, br, zstd' },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            resolve(Buffer.concat(chunks));
          });
        },
      ).end('{}');
    });

    expect(received.equals(answer.bytes)).toBe(true);
    await vi.waitFor(() => {
      expect(reports).toStrictEqual([
        {
          executionId,
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 177,
          cacheReadTokens: 0,
          cacheWriteTokens: 28_831,
          reasoningTokens: 0,
          answeredAt: expect.any(String) as string,
          completed: true,
        },
      ]);
    });
  });

  it.each([
    {
      providerName: 'anthropic',
      path: '/v1/messages',
      body: {
        type: 'message',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Finished the work.' }],
        usage: {
          input_tokens: 2,
          output_tokens: 177,
          cache_creation_input_tokens: 28_831,
        },
      },
      usage: {
        model: 'claude-sonnet-5-5',
        inputTokens: 2,
        outputTokens: 177,
        cacheWriteTokens: 28_831,
        completed: true,
      },
    },
    {
      providerName: 'openai',
      path: '/v1/responses',
      body: {
        object: 'response',
        status: 'incomplete',
        model: 'gpt-6-luna',
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 80 },
          output_tokens: 20,
        },
      },
      usage: {
        model: 'gpt-6-luna',
        inputTokens: 20,
        outputTokens: 20,
        cacheReadTokens: 80,
        completed: false,
      },
    },
    {
      providerName: 'openai',
      path: '/v1/chat/completions',
      body: {
        object: 'chat.completion',
        model: 'gpt-6-luna',
        usage: {
          prompt_tokens: 120,
          prompt_tokens_details: { cached_tokens: 80, cache_write_tokens: 20 },
          completion_tokens: 20,
          completion_tokens_details: { reasoning_tokens: 10 },
        },
      },
      usage: {
        model: 'gpt-6-luna',
        inputTokens: 20,
        outputTokens: 20,
        cacheReadTokens: 80,
        cacheWriteTokens: 20,
        reasoningTokens: 10,
        completed: true,
      },
    },
    {
      providerName: 'google',
      path: '/v1beta/models/gemini-4-hydrogen:generateContent',
      body: {
        modelVersion: 'gemini-4-hydrogen',
        usageMetadata: {
          promptTokenCount: 120,
          cachedContentTokenCount: 80,
          candidatesTokenCount: 20,
          thoughtsTokenCount: 10,
        },
      },
      usage: {
        model: 'gemini-4-hydrogen',
        inputTokens: 40,
        outputTokens: 30,
        cacheReadTokens: 80,
        reasoningTokens: 10,
        completed: true,
      },
    },
  ])(
    'forwards compressed JSON unchanged and reports usage for $path',
    async ({ providerName, path, body, usage }) => {
      const answer = gzipSync(JSON.stringify(body));
      const provider = await listening(
        createHttpServer((_request, response) => {
          response.writeHead(200, {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
          });
          response.end(answer);
        }),
      );
      const { port, token, reports } = await gatewayReaching(
        provider,
        providerName,
      );
      const received = await new Promise<Buffer>((resolve, reject) => {
        request(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: `/r/${token}${path}`,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('end', () => resolve(Buffer.concat(chunks)));
            response.on('error', reject);
          },
        )
          .on('error', reject)
          .end('{}');
      });
      expect(received).toEqual(answer);
      await vi.waitFor(() => {
        expect(reports).toMatchObject([
          { executionId, provider: providerName, ...usage },
        ]);
      });
    },
  );

  it('relays a WebSocket byte for byte, and reports each answer on it as it completes', async () => {
    const sent = Buffer.concat([
      Buffer.from(UPGRADE_ANSWER),
      ...compressedMessages(codexMessages()).map((payload) =>
        frame(payload, { fin: true, compressed: true, opcode: 0x1 }),
      ),
    ]);
    const provider = await listening(
      createTcpServer((socket) => {
        let asked = '';
        socket.on('data', (chunk: Buffer) => {
          asked += chunk.toString('latin1');
          if (asked.includes('\r\n\r\n')) socket.write(sent);
        });
      }),
    );
    const { port, token, reports } = await gatewayReaching(provider, 'openai');

    const received = await new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      let length = 0;
      const client = connect(port, '127.0.0.1', () => {
        client.write(
          `GET /r/${token}/v1/responses HTTP/1.1\r\nhost: g\r\n` +
            'upgrade: websocket\r\nconnection: Upgrade\r\n' +
            'sec-websocket-version: 13\r\n' +
            'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'sec-websocket-extensions: permessage-deflate; client_max_window_bits\r\n\r\n',
        );
      });
      client.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        length += chunk.length;
        if (length === sent.length) {
          client.end();
          resolve(Buffer.concat(chunks));
        }
      });
    });

    expect(received.equals(sent)).toBe(true);
    await vi.waitFor(() => {
      expect(
        reports.map((report) => [
          report.executionId,
          report.provider,
          report.model,
          report.outputTokens,
        ]),
      ).toStrictEqual(
        [0, 88, 128, 89].map((output) => [
          executionId,
          'openai',
          'gpt-6-luna',
          output,
        ]),
      );
    });
  });
});
