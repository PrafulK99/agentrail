import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { proxyApiRequest } from '../../lib/api-proxy';

describe('proxyApiRequest', () => {
  const originalApiInternalUrl = process.env.API_INTERNAL_URL;
  const originalTrustProxyHeaders = process.env.TRUST_PROXY_HEADERS;

  afterEach(() => {
    if (originalApiInternalUrl === undefined)
      delete process.env.API_INTERNAL_URL;
    else process.env.API_INTERNAL_URL = originalApiInternalUrl;
    if (originalTrustProxyHeaders === undefined)
      delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = originalTrustProxyHeaders;
  });

  // Fails if someone forwards client-supplied X-Forwarded-For or Forwarded
  // headers unchanged when TRUST_PROXY_HEADERS is not enabled, letting direct
  // clients spoof their IP to bypass self-hosted rate limits.
  it('strips untrusted X-Forwarded-For and Forwarded headers by default', async () => {
    let seenHeaders: IncomingHttpHeaders | undefined;
    const server = createServer((req, res) => {
      seenHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const { port } = server.address() as AddressInfo;
      process.env.API_INTERNAL_URL = `http://127.0.0.1:${String(port)}`;
      delete process.env.TRUST_PROXY_HEADERS;

      const req = new Request('http://localhost:3000/api/v1/health', {
        headers: {
          'x-forwarded-for': '203.0.113.99',
          forwarded: 'for=203.0.113.99',
        },
      });
      const res = await proxyApiRequest(req);
      expect(res.status).toBe(200);
      expect(seenHeaders?.['x-forwarded-for']).toBeUndefined();
      expect(seenHeaders?.forwarded).toBeUndefined();

      process.env.TRUST_PROXY_HEADERS = 'true';
      const trustedRes = await proxyApiRequest(
        new Request('http://localhost:3000/api/v1/health', {
          headers: { 'x-forwarded-for': '203.0.113.42' },
        }),
      );
      expect(trustedRes.status).toBe(200);
      expect(seenHeaders?.['x-forwarded-for']).toBe('203.0.113.42');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
