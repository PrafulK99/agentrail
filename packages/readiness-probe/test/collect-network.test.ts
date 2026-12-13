import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { collectSite } from '../src/collect.js';
import { UnguardedConnectionError } from '../src/errors.js';
import { guardedNetwork } from '../src/network.js';
import { productionNetwork } from '../src/types.js';
import { localUrlPolicy } from '../src/url-policy.js';

let server: Server;
let origin: string;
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
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

// Fails if someone lets a local scan run on a network that does not check the
// URL policy at the socket: paired with Node's own fetch, a hostname that
// resolves somewhere else at connect time (DNS rebinding) reaches the user's
// own network.
it.each([
  ['Node’s own fetch', () => productionNetwork()],
  [
    'a guarded network built for another policy',
    () => guardedNetwork(localUrlPolicy({ primaryTarget: `${origin}/` })),
  ],
])('refuses a local scan on %s before reading anything', async (_, network) => {
  requests = 0;
  const failure: unknown = await collectSite({
    surfaces: [{ id: 'website', kind: 'website', url: `${origin}/` }],
    deadlineAt: Date.now() + 10_000,
    network: network(),
    urlPolicy: localUrlPolicy({ primaryTarget: `${origin}/` }),
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(UnguardedConnectionError);
  expect(requests).toBe(0);
});
