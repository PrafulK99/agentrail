import { once } from 'node:events';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET, POST } from '../app/api/[...path]/route';
import proxy from '../proxy';

vi.mock('server-only', () => ({}));
vi.mock('@edition/auth-adapter', () => ({
  webAuth: () => {
    throw new Error('Protocol requests must bypass browser authentication');
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('routes requests from different web origins to the runtime target and passes through the first chunk before completion', async () => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const release = Promise.withResolvers<void>();
  let produced = false;
  const fetchUpstream = vi.fn(async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer example');
    expect(headers.get('cookie')).toBe('session=example');
    expect(headers.has('x-hop')).toBe(false);
    if (init.method === 'POST')
      expect(await new Response(init.body).text()).toBe('request');
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(encoder.encode(url.href));
          await release.promise;
          produced = true;
          controller.enqueue(encoder.encode('finished'));
          controller.close();
        },
      }),
      {
        headers: [
          ['connection', 'x-hop'],
          ['x-hop', 'private'],
          ['set-cookie', 'one=1; Path=/'],
          ['set-cookie', 'two=2; Path=/'],
        ],
      },
    );
  });
  vi.stubGlobal('fetch', fetchUpstream);
  const headers = {
    authorization: 'Bearer example',
    cookie: 'session=example',
    connection: 'x-hop',
    'x-hop': 'private',
  };
  vi.stubEnv('API_INTERNAL_URL', 'http://first-api.example.com');
  const first = GET(
    new Request('https://first-web.example.com/api/v1/items?q=1', { headers }),
  );
  const firstResponse = await first;
  vi.stubEnv('API_INTERNAL_URL', 'https://second-api.example.com');
  const secondResponse = await POST(
    new Request('https://second-web.example.com/api/v1/items?q=2', {
      headers,
      method: 'POST',
      body: 'request',
    }),
  );
  for (const [response, target] of [
    [firstResponse, 'http://first-api.example.com/v1/items?q=1'],
    [secondResponse, 'https://second-api.example.com/v1/items?q=2'],
  ] as const) {
    expect(response.headers.has('x-hop')).toBe(false);
    expect(response.headers.getSetCookie()).toEqual([
      'one=1; Path=/',
      'two=2; Path=/',
    ]);
    const reader = response.body?.getReader();
    expect(decoder.decode((await reader?.read())?.value)).toBe(target);
  }
  expect(produced).toBe(false);
  release.resolve();
  await release.promise;
  expect(fetchUpstream).toHaveBeenCalledTimes(2);
});

async function withUpstream(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  run: () => Promise<void>,
) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected a listening TCP socket');
    }
    vi.stubEnv('API_INTERNAL_URL', `http://127.0.0.1:${address.port}`);
    vi.stubEnv('WEB_ORIGIN', 'http://localhost:3000');
    await run();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

// Fails if the web proxy drops a protocol route, strips part of its path,
// or sends the private host to Fastify instead of the public one.
it.each([
  '/mcp',
  '/mcp/readonly',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
  '/oauth/register',
  '/device',
])('forwards %s with the configured public host', async (path) => {
  vi.stubEnv('SESSION_SECRET', 'example-session-secret-32-characters');
  await withUpstream(
    (request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          path: request.url,
          host: request.headers.host,
          protocol: request.headers['x-forwarded-proto'],
        }),
      );
    },
    async () => {
      const response = await proxy(
        new NextRequest(`http://localhost:3000${path}?example=1`, {
          headers: { 'x-forwarded-proto': 'https' },
        }),
      );
      expect(await response.json()).toEqual({
        path: `${path}?example=1`,
        host: 'localhost:3000',
        protocol: 'http',
      });
    },
  );
});

// Fails if forwarding consumes the MCP body, drops the token, or loses the
// server's OAuth challenge.
it('forwards an MCP POST body and passes through the API challenge', async () => {
  const challenge =
    'Bearer resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/mcp"';
  await withUpstream(
    (request, response) => {
      request.setEncoding('utf8');
      let body = '';
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        response.writeHead(401, { 'www-authenticate': challenge });
        response.end(
          JSON.stringify({
            method: request.method,
            authorization: request.headers.authorization,
            body,
          }),
        );
      });
    },
    async () => {
      const response = await proxy(
        new NextRequest('http://localhost:3000/mcp', {
          method: 'POST',
          headers: {
            authorization: 'Bearer example',
            'content-type': 'application/json',
          },
          body: '{"method":"initialize"}',
        }),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toBe(challenge);
      expect(await response.json()).toEqual({
        method: 'POST',
        authorization: 'Bearer example',
        body: '{"method":"initialize"}',
      });
    },
  );
});

// Fails if an OAuth redirect uses the private API origin or gets the /api
// prefix, or if forwarding collapses the browser's two Set-Cookie headers.
it('keeps a device continuation and its cookies on the public origin', async () => {
  await withUpstream(
    (_request, response) => {
      response.writeHead(303, {
        location: '/oauth/interaction/example',
        'set-cookie': [
          'interaction=example; Path=/oauth/interaction',
          'session=example; Path=/',
        ],
      });
      response.end();
    },
    async () => {
      const response = await proxy(
        new NextRequest('http://localhost:3000/device'),
      );
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(
        'http://localhost:3000/oauth/interaction/example',
      );
      expect(response.headers.getSetCookie()).toEqual([
        'interaction=example; Path=/oauth/interaction',
        'session=example; Path=/',
      ]);
      await response.text();
    },
  );
});
