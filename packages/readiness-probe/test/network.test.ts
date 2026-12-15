import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SiteFailureError } from '../src/errors.js';
import { guardedNetwork } from '../src/network.js';
import { localUrlPolicy } from '../src/url-policy.js';

let server: Server;
let port: number;
let requests = 0;

beforeAll(async () => {
  server = createServer((_, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

// Fails if guardedNetwork connects only to the first resolved address:
// localhost resolves to ::1 before 127.0.0.1 on macOS, so scanning an
// IPv4-only local dev server (such as Docker Compose bound to 127.0.0.1:3000)
// fails with ECONNREFUSED instead of falling back to the admitted IPv4 address.
it('falls back to the next admitted address when an earlier address refuses the connection', async () => {
  requests = 0;
  const origin = `http://localhost:${port}`;
  const policy = localUrlPolicy({ primaryTarget: `${origin}/` });
  const network = guardedNetwork(policy, () =>
    Promise.resolve(['::1', '127.0.0.1']),
  );

  const response = await network.fetch(`${origin}/`);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('ok');
  expect(requests).toBe(1);
});

// Fails if multi-address fallback admits a host when any resolved address is
// blocked by the URL policy (for example a cloud metadata or link-local IP).
it('refuses to dial any address when one resolved address is blocked by the policy', async () => {
  requests = 0;
  const origin = `http://localhost:${port}`;
  const policy = localUrlPolicy({ primaryTarget: `${origin}/` });
  const network = guardedNetwork(policy, () =>
    Promise.resolve(['127.0.0.1', '169.254.169.254']),
  );

  const failure: unknown = await network
    .fetch(`${origin}/`)
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as { cause?: unknown }).cause).toBeInstanceOf(
    SiteFailureError,
  );
  expect(requests).toBe(0);
});
