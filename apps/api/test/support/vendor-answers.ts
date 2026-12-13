import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local server standing in for a vendor, answering each request with a
 * captured, sanitised answer from `test/fixtures/<vendor>/`, and keeping what
 * it received so a test can check what the adapter sent.
 */

export interface CapturedAnswer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface ReceivedRequest {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export function capturedAnswer(vendor: string, name: string): CapturedAnswer {
  return JSON.parse(
    readFileSync(
      new URL(`../fixtures/${vendor}/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as CapturedAnswer;
}

const servers: Server[] = [];

export async function closeVendorServers(): Promise<void> {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
}

/**
 * `answers` is keyed by `METHOD /path`, the query string left out, or by
 * `METHOD /path?query` exactly as sent, which wins: one path asked with two
 * queries gets two answers.
 */
export async function serveVendorAnswers(
  answers: Readonly<Record<string, CapturedAnswer>>,
) {
  const received: ReceivedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        method: request.method,
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const url = new URL(request.url ?? '/', 'http://localhost');
      const method = request.method ?? '';
      const answer =
        answers[`${method} ${url.pathname}${url.search}`] ??
        answers[`${method} ${url.pathname}`];
      if (answer === undefined) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(answer.status, answer.headers);
      response.end(
        answer.body === undefined ? undefined : JSON.stringify(answer.body),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${String(port)}/`, received };
}
