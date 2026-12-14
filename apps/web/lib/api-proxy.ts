import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { z } from 'zod';

const hopByHop = [
  'connection',
  'expect',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

function endToEndHeaders(source: Headers) {
  const headers = new Headers(source);
  for (const name of source.get('connection')?.split(',') ?? [])
    headers.delete(name.trim());
  for (const name of hopByHop) headers.delete(name);
  return headers;
}

// Fetch uses the upstream URL's Host even when given a Host header.
function requestWithPublicHost(
  upstream: URL,
  incoming: Request,
  headers: Headers,
): Promise<Response> {
  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      upstream,
      {
        method: incoming.method,
        headers: Object.fromEntries(headers),
        signal: incoming.signal,
      },
      (response) => {
        const status = response.statusCode;
        if (status === undefined) {
          response.resume();
          reject(new Error('Missing API response status'));
          return;
        }

        const responseHeaders = new Headers();
        for (const [name, values] of Object.entries(response.headers)) {
          if (values === undefined) continue;
          for (const value of Array.isArray(values) ? values : [values])
            responseHeaders.append(name, value);
        }
        const hasBody =
          incoming.method !== 'HEAD' && ![204, 205, 304].includes(status);
        if (!hasBody) response.resume();
        // Node and DOM declarations differ for the same built-in stream.
        const body = hasBody
          ? (Readable.toWeb(response) as ReadableStream<Uint8Array>)
          : null;
        resolve(
          new Response(body, {
            status,
            statusText: response.statusMessage ?? '',
            headers: responseHeaders,
          }),
        );
      },
    );
    outgoing.once('error', reject);
    if (incoming.body) {
      const body = Readable.fromWeb(
        incoming.body as NodeReadableStream<Uint8Array>,
      );
      body.once('error', (error) => outgoing.destroy(error));
      outgoing.once('close', () => body.destroy());
      body.pipe(outgoing);
    } else {
      outgoing.end();
    }
  });
}

export function proxyApiRequest(request: Request) {
  return forward(request, '/api');
}

export function proxyPublicApiRequest(request: Request) {
  const publicOrigin = new URL(z.url().parse(process.env.WEB_ORIGIN));
  return forward(request, '', publicOrigin);
}

async function forward(request: Request, prefix: string, publicOrigin?: URL) {
  const incoming = new URL(request.url);
  const upstream = new URL(z.url().parse(process.env.API_INTERNAL_URL));
  upstream.pathname = incoming.pathname.slice(prefix.length);
  upstream.search = incoming.search;

  const headers = endToEndHeaders(request.headers);
  headers.delete('host');
  if (process.env.TRUST_PROXY_HEADERS !== 'true') {
    // Prevent clients reaching the web server directly from spoofing
    // X-Forwarded-For and bypassing IP-keyed rate limits on the API.
    headers.delete('x-forwarded-for');
    headers.delete('forwarded');
  }
  if (publicOrigin) {
    // Fastify mounts OAuth on the public host. The configured origin also
    // tells the OAuth server whether the client-facing connection uses TLS.
    headers.set('host', publicOrigin.host);
    headers.delete('x-forwarded-host');
    headers.set('x-forwarded-proto', publicOrigin.protocol.slice(0, -1));
  }
  headers.delete('content-length');
  headers.set('accept-encoding', 'identity');
  const init: RequestInit & { duplex: 'half' } = {
    method: request.method,
    headers,
    body: request.body,
    duplex: 'half',
    signal: request.signal,
    cache: 'no-store',
    redirect: 'manual',
  };
  const response = publicOrigin
    ? await requestWithPublicHost(upstream, request, headers)
    : await fetch(upstream, init);
  const responseHeaders = endToEndHeaders(response.headers);
  if (!publicOrigin && response.headers.has('content-encoding')) {
    // Node fetch decodes compressed upstream bodies.
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
  }
  const location = responseHeaders.get('location');
  if (location) {
    const redirect = new URL(location, upstream);
    if (redirect.origin === upstream.origin) {
      const path = `${prefix}${redirect.pathname}`;
      responseHeaders.set(
        'location',
        `${publicOrigin?.origin ?? ''}${path}${redirect.search}${redirect.hash}`,
      );
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders,
  });
}
