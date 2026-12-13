import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  acceptKey,
  createFrameReader,
  encodeFrame,
} from '../images/browser/cdp-proxy.ts';
import { performAction } from '../images/base/driver/simulated-user.ts';

/**
 * The driver's `approve_consent` action against a real local CDP WebSocket
 * stand-in and persona HTTP stand-in: `{ node: null }` is a clean "no approval
 * button found" outcome with no click attempted, while a valid 1-based node is
 * clicked and recorded without `failed`.
 */

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

async function startCdpStub(pageUrl: string, buttonName?: string) {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    const port = (server.address() as AddressInfo).port;
    response.writeHead(200, { 'content-type': 'application/json' });
    if (request.url === '/json/version') {
      response.end(
        JSON.stringify({
          webSocketDebuggerUrl: `ws://127.0.0.1:${String(port)}/devtools/browser`,
        }),
      );
      return;
    }
    if (request.url === '/json/list') {
      response.end(JSON.stringify([{ id: 'page-1' }]));
      return;
    }
    response.writeHead(404);
    response.end();
  });

  server.on('upgrade', (request, socket) => {
    const key = request.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.destroy();
      return;
    }
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey(key)}`,
        '',
        '',
      ].join('\r\n'),
    );
    const reader = createFrameReader();
    socket.on('data', (chunk: Buffer) => {
      for (const frame of reader.feed(chunk)) {
        if (frame.kind === 'close') {
          socket.end();
          return;
        }
        if (frame.kind !== 'message') continue;
        const command = JSON.parse(frame.text) as {
          id: number;
          method: string;
        };
        methods.push(command.method);
        let result: Record<string, unknown> = {};
        if (command.method === 'Target.attachToTarget') {
          result = { sessionId: 'session-1' };
        } else if (command.method === 'Target.getTargetInfo') {
          result = { targetInfo: { url: pageUrl } };
        } else if (command.method === 'Accessibility.getFullAXTree') {
          result = {
            nodes: [
              {
                role: { value: 'heading' },
                name: { value: 'Workspace dashboard' },
                backendDOMNodeId: 101,
              },
              ...(buttonName === undefined
                ? []
                : [
                    {
                      role: { value: 'button' },
                      name: { value: buttonName },
                      backendDOMNodeId: 202,
                    },
                  ]),
            ],
          };
        } else if (command.method === 'DOM.getBoxModel') {
          result = { model: { content: [10, 10, 110, 10, 110, 50, 10, 50] } };
        }
        socket.write(
          encodeFrame(
            0x1,
            Buffer.from(JSON.stringify({ id: command.id, result })),
          ),
        );
      }
    });
  });

  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { cdpEndpoint: `http://127.0.0.1:${String(port)}`, methods };
}

async function startPersonaStub(body: Record<string, unknown>) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${String(port)}/r/test-token/v1`;
}

describe('performAction approve_consent', () => {
  // Fails if someone passes `{ node: null }` to `nodeOf` instead of handling
  // the explicit not-found answer: the driver would record UnknownNodeError
  // ("named node null, which the page does not have") instead of cleanly
  // reporting that no approval button was found on the page.
  it('records no approval button found without clicking when the persona answers { node: null }', async () => {
    const cdp = await startCdpStub('https://app.example.com/dashboard');
    const personaBase = await startPersonaStub({ node: null });

    const line = await performAction({
      action: { kind: 'approve_consent' },
      message: 'Done.',
      cdpEndpoint: cdp.cdpEndpoint,
      personaBase,
    });

    expect(JSON.parse(line)).toMatchObject({
      type: 'argus.simulated-user',
      action: 'approve_consent',
      failed: 'no approval button found on the page',
      message: 'Done.',
    });
    expect(cdp.methods).not.toContain('DOM.scrollIntoViewIfNeeded');
    expect(cdp.methods).not.toContain('Input.dispatchMouseEvent');
  });

  // Fails if someone stops clicking the returned 1-based consent button node.
  it('clicks the named approval button when the persona returns a 1-based node', async () => {
    const cdp = await startCdpStub(
      'https://app.example.com/oauth/consent',
      'Approve',
    );
    const personaBase = await startPersonaStub({ node: 2 });

    const line = await performAction({
      action: { kind: 'approve_consent' },
      message: 'Done.',
      cdpEndpoint: cdp.cdpEndpoint,
      personaBase,
    });

    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      type: 'argus.simulated-user',
      action: 'approve_consent',
      button: 'Approve',
      message: 'Done.',
    });
    expect(parsed).not.toHaveProperty('failed');
    expect(cdp.methods).toContain('Input.dispatchMouseEvent');
  });
});
