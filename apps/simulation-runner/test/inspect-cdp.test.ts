import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import { connectCdp } from '../src/inspect/cdp.js';

/**
 * A stopped inspection never waits on its browser: an endpoint that takes
 * the request and never answers is left when the signal aborts.
 */
describe('connectCdp', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((closed) => server?.close(closed));
  });

  it('gives up on an endpoint that never answers when the inspection stops', async () => {
    server = createServer(() => {
      // Takes the request and never answers it.
    });
    await new Promise<void>((listening) =>
      server?.listen(0, '127.0.0.1', listening),
    );
    const { port } = server.address() as AddressInfo;
    const stop = new AbortController();

    const connecting = connectCdp(
      `http://127.0.0.1:${String(port)}`,
      stop.signal,
    );
    setTimeout(() => {
      stop.abort(new Error('the inspection stopped'));
    }, 50);

    await expect(connecting).rejects.toThrow('the inspection stopped');
  }, 2_000);
});
