import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach } from 'vitest';

/**
 * A local server that replays a research provider's captured answers
 * (`test/fixtures/<provider>/`) to the real adapter, so normal CI never calls
 * a provider. Each route answers its replies in order, repeating the last;
 * `{ drop: true }` closes the connection without an answer, as a reset does.
 */

export interface CapturedExchange {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export type Reply = CapturedExchange | { readonly drop: true };

export function readCapture(provider: string, name: string): CapturedExchange {
  return JSON.parse(
    readFileSync(
      new URL(`../fixtures/${provider}/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as CapturedExchange;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

export async function replay(
  routes: Readonly<Record<string, readonly Reply[]>>,
): Promise<{ baseUrl: string; requests: { method: string; path: string }[] }> {
  const requests: { method: string; path: string }[] = [];
  const answered = new Map<string, number>();
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      const path = (request.url ?? '').split('?')[0] ?? '';
      const key = `${request.method ?? ''} ${path}`;
      requests.push({ method: request.method ?? '', path });
      const replies = routes[key];
      if (!replies?.length) {
        response.writeHead(404).end('{}');
        return;
      }
      const index = answered.get(key) ?? 0;
      answered.set(key, index + 1);
      const reply = replies[Math.min(index, replies.length - 1)]!;
      if ('drop' in reply) {
        request.socket.destroy();
        return;
      }
      response.writeHead(reply.status, {
        'content-type': 'application/json',
        ...reply.headers,
      });
      response.end(JSON.stringify(reply.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${String(port)}/`, requests };
}
