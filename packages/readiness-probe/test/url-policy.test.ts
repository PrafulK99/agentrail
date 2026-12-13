import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectHttp } from '../src/http-client.js';
import { guardedNetwork } from '../src/network.js';
import { createContext, type Network } from '../src/types.js';
import {
  canonicalUrl,
  hostedUrlPolicy,
  localUrlPolicy,
  type UrlPolicy,
} from '../src/url-policy.js';

const reason = (url: string, policy: UrlPolicy) => {
  try {
    canonicalUrl(url, policy);
    return null;
  } catch (error) {
    return error instanceof Error && 'reason' in error ? error.reason : error;
  }
};

describe('hosted URL policy', () => {
  it.each([
    '168.63.129.16',
    '127.0.0.1',
    '::ffff:127.0.0.1',
    '169.254.169.254',
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '172.31.1.1',
    '192.168.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.1.1.1',
    '::',
    '::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::',
    '64:ff9b::7f00:1',
    '100::1',
    'not-an-address',
  ])('blocks %s', (address) => {
    expect(hostedUrlPolicy.admitsAddress(address)).toBe(false);
  });
  it.each(['2606:4700:4700::1111', '2001:4860:4860::8888'])(
    'admits public %s',
    (address) => {
      expect(hostedUrlPolicy.admitsAddress(address)).toBe(true);
    },
  );
  it.each([
    'http://2130706433/',
    'http://0177.0.0.1/',
    'http://0x7f000001/',
    'http://[::ffff:7f00:1]/',
    'ftp://example.com/',
    'https://user:pass@example.com/',
    'https://example.com:8080/',
    'https://example.com:8443/',
    'http://localhost:3000/',
    'http://metadata.google.internal/computeMetadata/v1/',
  ])('rejects unsafe URL %s', (url) => {
    expect(() => canonicalUrl(url, hostedUrlPolicy)).toThrow();
  });
  it('preserves meaningful query variants, strips fragments, and rejects credentials', () => {
    expect(
      canonicalUrl(
        'HTTPS://Example.COM:443/docs?version=2#intro',
        hostedUrlPolicy,
      ).href,
    ).toBe('https://example.com/docs?version=2');
    expect(() =>
      canonicalUrl('https://example.com/?access_token=secret', hostedUrlPolicy),
    ).toThrow();
  });
});

describe('local URL policy', () => {
  // Fails if someone lets a local scan of a public site follow it into the
  // user's own network: a link, an OpenAPI `servers` entry or a redirect to
  // 127.0.0.1, 10.0.0.1 or the metadata service is refused, as hosted.
  it('holds a public target to the hosted policy on every URL it leads to', () => {
    const policy = localUrlPolicy({ primaryTarget: 'https://example.com/' });
    for (const url of [
      'http://127.0.0.1/admin',
      'http://10.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
    ])
      expect(reason(url, policy)).toBe('destination.blocked');
    expect(reason('http://localhost:3000/', policy)).toBe(
      'destination.invalid_url',
    );
    for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.20', '::1'])
      expect(policy.admitsAddress(address)).toBe(false);
    expect(policy.admitsAddress('2001:4860:4860::8844')).toBe(true);
  });

  // Fails if someone stops a local scan of the user's own server from
  // reading it: a dev server on an explicit port, by loopback or LAN address.
  it.each([
    'http://localhost:3000/',
    'http://127.0.0.1:4321/',
    'http://[::1]:8080/',
    'http://192.168.1.20:8080/',
    'http://app.localhost:5173/',
  ])('reads a private target on its own port: %s', (target) => {
    const policy = localUrlPolicy({ primaryTarget: target });
    expect(reason(target, policy)).toBeNull();
    for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.20', '::1'])
      expect(policy.admitsAddress(address)).toBe(true);
  });

  // Fails if someone lets a private target open the cloud metadata service:
  // the one address a CI runner's network always holds a credential behind.
  it('refuses link-local and metadata addresses even for a private target', () => {
    const policy = localUrlPolicy({ primaryTarget: 'http://127.0.0.1:4321/' });
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.1.1:8080/',
      'http://[fe80::1]/',
      'http://[fd00:ec2::254]/',
      'http://168.63.129.16/',
      'http://metadata.google.internal/computeMetadata/v1/',
    ])
      expect(reason(url, policy)).toBe('destination.blocked');
    for (const address of ['169.254.169.254', 'fe80::1', 'fd00:ec2::254'])
      expect(policy.admitsAddress(address)).toBe(false);
  });

  it('treats a link-local target as public, never as the user own network', () => {
    const policy = localUrlPolicy({
      primaryTarget: 'http://169.254.169.254/',
    });
    expect(policy.allowsPorts).toBe(false);
    expect(policy.admitsAddress('127.0.0.1')).toBe(false);
  });
});

describe('a local scan of a public site', () => {
  let server: Server;
  let port: number;
  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('private');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const context = (network: Network, policy: UrlPolicy) =>
    createContext({
      scanId: '00000000-0000-4000-8000-000000000001',
      referenceTime: '2026-12-04T00:00:00.000Z',
      deadlineAt: Date.now() + 20_000,
      pageConcurrency: 1,
      network,
      urlPolicy: policy,
      record: () => undefined,
      stage: () => undefined,
    });

  // Fails if someone checks a redirect's target less strictly than the URL
  // the scan started from: the public site sends the scan to 127.0.0.1.
  it.each([
    'http://127.0.0.1/admin',
    'http://10.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
  ])('refuses a redirect to %s', async (location) => {
    const fetched: string[] = [];
    const network: Network = {
      fetch: (input) => {
        fetched.push(new Request(input).url);
        return Promise.resolve(
          new Response(null, { status: 302, headers: { location } }),
        );
      },
      lookup: () => Promise.resolve(['2001:4860:4860::8844']),
      dnsServer: { address: '127.0.0.1', port: 53 },
    };
    const o = await collectHttp(
      {
        url: 'https://example.com/',
        method: 'GET',
        accept: 'text/html',
        surfaceIds: ['website'],
      },
      context(
        network,
        localUrlPolicy({ primaryTarget: 'https://example.com/' }),
      ),
    );
    expect(o).toMatchObject({
      state: 'blocked',
      reasonCode: 'destination.blocked',
    });
    expect(fetched).toEqual(['https://example.com/']);
  });

  // Fails if someone drops the check at the socket: a hostname that resolved
  // public for the scan's own lookup and private when the connection is made
  // (DNS rebinding) would reach the user's own server.
  it('refuses at connect time an address the hostname resolves to', async () => {
    const rebinding = () => Promise.resolve(['127.0.0.1']);
    const url = `http://rebind.example:${port}/`;
    const publicTarget = guardedNetwork(
      localUrlPolicy({ primaryTarget: 'https://example.com/' }),
      rebinding,
    );
    const failure: unknown = await publicTarget
      .fetch(url)
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as TypeError).cause).toMatchObject({
      reason: 'destination.blocked',
    });
    const ownTarget = guardedNetwork(
      localUrlPolicy({ primaryTarget: `http://127.0.0.1:${port}/` }),
      rebinding,
    );
    expect(await (await ownTarget.fetch(url)).text()).toBe('private');
  });
});
