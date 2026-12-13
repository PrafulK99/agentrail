import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { readMachineAddress } from '../src/claim/machine-address.js';

const TOKEN = 'a-session-token';
const ADDRESS = '203.0.113.7';

/**
 * The real `fetch` against real sockets, because which error it raises for
 * each of these is what the code decides on. Only the host is changed.
 */
describe('reading the address over a real connection', () => {
  const servers: { server: Server; sockets: Set<Socket> }[] = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        ({ server, sockets }) =>
          new Promise<void>((resolve) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => {
              resolve();
            });
          }),
      ),
    );
  });

  /** A service that plays each reply in turn, one per request it reads. */
  async function serving(
    replies: readonly ((socket: Socket) => void)[],
  ): Promise<number> {
    const sockets = new Set<Socket>();
    let next = 0;
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('data', () => {
        const reply = replies[next];
        next += 1;
        reply?.(socket);
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    servers.push({ server, sockets });
    return (server.address() as AddressInfo).port;
  }

  async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    return port;
  }

  function reading(port: number) {
    const warnings: string[] = [];
    return {
      warnings,
      read: readMachineAddress({
        warn: (message) => warnings.push(message),
        fetch: (input, init) =>
          globalThis.fetch(
            (input as URL).href.replace(
              '169.254.169.254',
              `127.0.0.1:${String(port)}`,
            ),
            init,
          ),
      }),
    };
  }

  const http = (status: string, body: string, length = body.length) =>
    `HTTP/1.1 ${status}\r\nContent-Length: ${String(length)}\r\n\r\n${body}`;
  const says =
    (text: string) =>
    (socket: Socket): void => {
      socket.write(text);
    };

  it('reads a whole answer', async () => {
    const { read, warnings } = reading(
      await serving([
        says(http('200 OK', TOKEN)),
        says(http('200 OK', ADDRESS)),
      ]),
    );

    expect(await read).toBe(ADDRESS);
    expect(warnings).toEqual([]);
  });

  it('gives null for a refused connection', async () => {
    const { read, warnings } = reading(await closedPort());

    expect(await read).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it('gives null when nothing answers before the timeout', async () => {
    const { read, warnings } = reading(await serving([() => undefined]));

    expect(await read).toBeNull();
    expect(warnings).toHaveLength(1);
  }, 10_000);

  it.each<[string, (socket: Socket) => void]>([
    [
      'a reply that is not HTTP',
      (socket) => {
        socket.end('this is not http\r\n\r\n');
      },
    ],
    [
      'a body cut off partway',
      (socket) => {
        socket.write(http('200 OK', 'part', 50));
        socket.destroy();
      },
    ],
  ])('stops the process for %s', async (_, reply) => {
    const { read } = reading(await serving([reply]));

    await expect(read).rejects.toBeInstanceOf(TypeError);
  });
});
