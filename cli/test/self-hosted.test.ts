import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import {
  canonicalServerOrigin,
  environmentsFrom,
  selectEnvironment,
} from '../src/environments.js';
import { forServer, run } from '../src/program.js';
import { ACME, BETA, startFakeAgentrail } from './support/fake-agentrail.js';
import { memoryKeychain, testRuntime } from './support/test-runtime.js';

function signal() {
  let release: () => void = () => {
    throw new Error('Signal was not initialized');
  };
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe('self-hosted server selection', () => {
  // These fail if a URL is stored verbatim or a supported loopback URL is refused.
  it.each([
    ['http://127.0.0.1:3001/', 'http://127.0.0.1:3001'],
    ['http://localhost:3001', 'http://localhost:3001'],
    ['http://[::1]:3001', 'http://[::1]:3001'],
    ['https://SELFHOSTED.example.com:443/', 'https://selfhosted.example.com'],
  ])('canonicalizes %s', (input, origin) => {
    expect(canonicalServerOrigin(input)).toBe(origin);
  });

  // These fail if URL parsing silently removes credentials or URL suffixes,
  // or permits cleartext off loopback.
  it.each([
    ['http://example.com', /Use https:\/\//],
    ['http://localhost.example.com', /Use https:\/\//],
    ['http://127.0.0.1.example.test', /Use https:\/\//],
    ['http://localhost.', /Use https:\/\//],
    ['http://[::ffff:127.0.0.1]', /Use https:\/\//],
    ['https://user@example.com', /without credentials/],
    ['https://@example.com', /without credentials/],
    ['https://example.com?', /without credentials/],
    ['https://example.com#', /without credentials/],
  ])('rejects %s', (input, message) => {
    expect(() => canonicalServerOrigin(input)).toThrow(message);
  });

  it('chooses the flag, then the variable, then Cloud', () => {
    const environments = environmentsFrom({});
    const runtime = {
      environments,
      env: { AGENTRAIL_SERVER: 'https://env.example.com' },
    };
    expect(
      selectEnvironment(undefined, runtime, 'https://flag.example.com').mcpUrl,
    ).toBe('https://flag.example.com/mcp');
    expect(selectEnvironment(undefined, runtime).mcpUrl).toBe(
      'https://env.example.com/mcp',
    );
    expect(selectEnvironment(undefined, { environments, env: {} })).toBe(
      environments.prod,
    );
  });

  // A discovery redirect, mismatched issuer, or off-origin advertised endpoint
  // must not move OAuth traffic off the origin the user selected.
  it.each(['redirect', 'endpoint', 'issuer'] as const)(
    'rejects an off-origin %s during discovery',
    async (kind) => {
      const origin = 'http://localhost:3001';
      const crossOrigin = 'https://other.example.com/oauth/token';
      const requested: string[] = [];
      const cli = await testRuntime({
        mcpUrl: `${origin}/mcp`,
        fetch: (input, init) => {
          requested.push(
            new URL(input instanceof Request ? input.url : input).href,
          );
          if (kind === 'redirect') {
            if (init?.redirect !== 'error')
              throw new Error('Fetch would follow the redirect');
            return Promise.reject(new TypeError('redirect refused by fetch'));
          }
          if (kind === 'issuer') {
            return Promise.resolve(
              Response.json({
                issuer: 'https://other.example.com',
                device_authorization_endpoint: `${origin}/oauth/device`,
                token_endpoint: `${origin}/oauth/token`,
              }),
            );
          }
          return Promise.resolve(
            Response.json({
              issuer: origin,
              device_authorization_endpoint: `${origin}/oauth/device`,
              token_endpoint: crossOrigin,
            }),
          );
        },
      });
      expect(await run(cli.runtime, ['login', '--server', origin])).toBe(4);
      expect(cli.stderr()).toContain(
        kind === 'redirect'
          ? 'redirect refused by fetch'
          : kind === 'issuer'
            ? 'issuer'
            : 'invalid token_endpoint',
      );
      expect(requested).toEqual([
        `${origin}/.well-known/oauth-authorization-server`,
      ]);
    },
  );

  // Fails if forServer drops its origin guard and lets an off-origin request
  // reach the underlying fetch.
  it('refuses off-origin requests in forServer before calling underlying fetch', async () => {
    let called = false;
    const cli = await testRuntime({
      mcpUrl: 'http://localhost:3001/mcp',
      fetch: () => {
        called = true;
        return Promise.resolve(new Response('ok'));
      },
    });
    const confined = forServer(cli.runtime, 'http://localhost:3001');
    expect(() =>
      confined.fetch('https://other.example.com/oauth/token'),
    ).toThrow(/refused a request to https:\/\/other\.example\.com/);
    expect(called).toBe(false);
  });

  // A shared lock prevents both refreshes from reaching the barrier. A shared
  // credential, client ID, or catalog sends the wrong data to one of the servers.
  it('keeps two local device sign-ins, refreshes and revocations independent', async () => {
    const bothRefreshing = signal();
    const releaseRefresh = signal();
    let remaining = 2;
    const refreshBarrier = async () => {
      remaining -= 1;
      if (remaining === 0) bothRefreshing.release();
      await releaseRefresh.promise;
    };
    const first = await startFakeAgentrail({ local: true, refreshBarrier });
    const second = await startFakeAgentrail({ local: true, refreshBarrier });
    try {
      const firstOrigin = new URL(first.mcpUrl).origin;
      const secondOrigin = new URL(second.mcpUrl).origin;
      const allowed = [firstOrigin, secondOrigin];
      const contacted: string[] = [];
      const keychain = memoryKeychain();
      keychain.set('prod', 'existing-cloud-credential');
      let now = Date.now();
      const cli = await testRuntime({
        mcpUrl: first.mcpUrl,
        env: { AGENTRAIL_SERVER: secondOrigin, AGENTRAIL_NO_UPDATE_CHECK: '' },
        keychain,
        now: () => new Date(now),
        fetch: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          contacted.push(url.origin);
          if (!allowed.includes(url.origin))
            throw new Error(`Unexpected request to ${url.origin}`);
          return globalThis.fetch(input, init);
        },
      });
      const command = (args: string[]) => run(cli.runtime, args);
      const a = ['--server', firstOrigin];
      const b: string[] = [];
      expect(await command([...a, 'login'])).toBe(0);
      expect(await command([...b, 'login'])).toBe(0);
      first.deviceAnswers.push('tokens');
      second.deviceAnswers.push('tokens');
      expect(await command(['login', `--server=${firstOrigin}/`])).toBe(0);
      expect(await command(['login'])).toBe(0);
      expect(keychain.entries.size).toBe(3);
      expect(
        [...keychain.entries.keys()].filter((key) => key.endsWith(`/${ACME}`)),
      ).toHaveLength(2);
      expect(await command([...a, 'competitors', 'list'])).toBe(0);
      expect(await command([...b, 'status'])).toBe(0);

      now += 3_600_000;
      const calls = Promise.all([
        command([...a, 'competitors', 'list']),
        command([...b, 'competitors', 'list']),
      ]);
      const wait = new AbortController();
      try {
        await Promise.race([
          bothRefreshing.promise,
          calls.then(() => {
            throw new Error(cli.stderr());
          }),
          delay(2500, undefined, { signal: wait.signal }).then(() => {
            throw new Error(
              'Both servers did not enter refresh while holding separate locks.',
            );
          }),
        ]);
      } finally {
        wait.abort();
      }
      expect(await readdir(join(cli.configDir, 'locks'))).toHaveLength(2);
      releaseRefresh.release();
      expect(await calls).toEqual([0, 0]);

      for (const server of [first, second]) {
        const port = new URL(server.mcpUrl).port;
        expect(server.registrations).toEqual([
          {
            client_name: 'Agentrail CLI',
            token_endpoint_auth_method: 'none',
            grant_types: [
              'urn:ietf:params:oauth:grant-type:device_code',
              'refresh_token',
            ],
            response_types: [],
            redirect_uris: [],
          },
        ]);
        expect(server.deviceRequests[0]?.get('client_id')).toBe(
          `local-${port}`,
        );
        const refreshes = server.tokenRequests.filter(
          (form) => form.get('grant_type') === 'refresh_token',
        );
        expect(refreshes.map((form) => Object.fromEntries(form))).toEqual([
          {
            grant_type: 'refresh_token',
            refresh_token: `refresh-${port}-1`,
            client_id: `local-${port}`,
            resource: server.mcpUrl,
          },
        ]);
        expect(server.toolCalls.map(({ name }) => name)).toContain(
          'competitors_list',
        );
      }

      first.approveIn = BETA;
      first.deviceAnswers.push('tokens');
      expect(await command([...a, 'login', '--insecure-storage'])).toBe(0);
      expect(await command([...a, 'login', '--insecure-storage'])).toBe(0);
      expect(await command([...a, 'competitors', 'list'])).toBe(0);
      expect(first.toolOrganizations.at(-1)).toBe(BETA);
      expect(await command([...a, 'org', 'use', ACME])).toBe(0);
      expect(await command([...a, 'competitors', 'list'])).toBe(0);
      expect(first.toolOrganizations.at(-1)).toBe(ACME);
      expect(await command([...a, 'logout'])).toBe(0);
      expect(first.revocations.map((form) => form.get('token'))).toEqual([
        `refresh-${new URL(firstOrigin).port}-3`,
        `refresh-${new URL(firstOrigin).port}-2`,
      ]);
      expect(second.revocations).toEqual([]);
      expect(await command(['competitors', 'list'])).toBe(0);
      expect(await command(['logout'])).toBe(0);
      expect(second.revocations[0]?.get('token')).toBe(
        `refresh-${new URL(secondOrigin).port}-2`,
      );
      expect([...keychain.entries]).toEqual([
        ['prod', 'existing-cloud-credential'],
      ]);
      expect(new Set(contacted)).toEqual(new Set(allowed));
    } finally {
      releaseRefresh.release();
      await Promise.all([first.close(), second.close()]);
    }
  });
});
