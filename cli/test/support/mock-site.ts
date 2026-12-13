import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A small synthetic docs site on 127.0.0.1, recording every request. */
export interface MockSite {
  readonly origin: string;
  readonly port: number;
  readonly requests: { readonly path: string; readonly userAgent: string }[];
  close(): Promise<void>;
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title>
<meta name="description" content="Documentation for Example Widgets, an API for ordering widgets.">
</head><body><header><nav><a href="/">Home</a> <a href="/guide">Guide</a> <a href="/api">API</a></nav></header>
<main><h1>${title}</h1><p>${body}</p></main></body></html>`;

export async function mockSite(
  options: { readonly title?: string } = {},
): Promise<MockSite> {
  const title = options.title ?? 'Example Widgets docs';
  const requests: { path: string; userAgent: string }[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    requests.push({ path, userAgent: request.headers['user-agent'] ?? '' });
    if (path === '/' || path === '/guide' || path === '/api') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(title, 'Order widgets with one API call. '.repeat(30)));
    } else if (path === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('User-agent: *\nAllow: /\n');
    } else if (path === '/llms.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(
        '# Example Widgets\n\n> An API for ordering widgets.\n\n- [Guide](/guide)\n- [API](/api)\n',
      );
    } else {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    port,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

/** A port on 127.0.0.1 that nothing listens on. */
export async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}
