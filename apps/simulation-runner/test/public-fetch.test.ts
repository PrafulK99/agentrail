import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import {
  PrivateAddressError,
  publicFetch,
  type PublicFetch,
} from '../src/inspect/public-fetch.js';

/**
 * A connector inspection reaches only public addresses: a private literal,
 * a name that resolves to one, and a redirect to one are refused before a
 * socket opens, and the refusal is named.
 */
describe('publicFetch', () => {
  let server: Server | undefined;
  let guarded: PublicFetch | undefined;
  afterEach(async () => {
    await guarded?.close();
    server?.closeAllConnections();
    await new Promise((closed) => server?.close(closed));
    server = undefined;
  });

  async function listen(
    answer: (url: string) => { status: number; location?: string },
  ): Promise<number> {
    server = createServer((request, response) => {
      const { status, location } = answer(request.url ?? '/');
      response.writeHead(status, location ? { location } : {});
      response.end('ok');
    });
    await new Promise<void>((listening) =>
      server?.listen(0, '127.0.0.1', listening),
    );
    return (server.address() as AddressInfo).port;
  }

  it('refuses a private address given as it is, and one a name resolves to', async () => {
    const port = await listen(() => ({ status: 200 }));
    guarded = publicFetch({ resolve: () => Promise.resolve(['10.0.0.7']) });

    await expect(
      guarded.fetch(`http://127.0.0.1:${String(port)}/`),
    ).rejects.toBeInstanceOf(PrivateAddressError);
    await expect(
      guarded.fetch('http://internal.example/'),
    ).rejects.toBeInstanceOf(PrivateAddressError);
    await expect(guarded.fetch('http://[fd00::1]/')).rejects.toBeInstanceOf(
      PrivateAddressError,
    );
    await expect(
      guarded.fetch('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toBeInstanceOf(PrivateAddressError);
  });

  it('refuses the private address a redirect names', async () => {
    // The first hop is let through so the redirect is followed; the second
    // is the instance metadata address.
    const port = await listen(() => ({
      status: 302,
      location: 'http://169.254.169.254/latest/meta-data/',
    }));
    guarded = publicFetch({ blocked: (address) => address !== '127.0.0.1' });

    await expect(
      guarded.fetch(`http://127.0.0.1:${String(port)}/`),
    ).rejects.toBeInstanceOf(PrivateAddressError);
  });

  it('reaches an address the policy lets through', async () => {
    const port = await listen(() => ({ status: 200 }));
    guarded = publicFetch({ blocked: (address) => address !== '127.0.0.1' });

    const answer = await guarded.fetch(`http://127.0.0.1:${String(port)}/`);
    expect(await answer.text()).toBe('ok');
  });
});
