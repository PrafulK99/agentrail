import { expect, it } from 'vitest';
import { browserReason } from '../src/browser/browser-collector.js';
import { SiteFailureError } from '../src/errors.js';
import { collectHttp } from '../src/http-client.js';
import { createContext, errorReason, type Network } from '../src/types.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

const context = (network: Network, stopSignal?: AbortSignal) =>
  createContext({
    urlPolicy: hostedUrlPolicy,
    scanId: '00000000-0000-4000-8000-000000000001',
    referenceTime: '2026-10-04T12:00:00.000Z',
    deadlineAt: Date.now() + 20_000,
    pageConcurrency: 4,
    network,
    record: () => undefined,
    stage: () => undefined,
    ...(stopSignal ? { stopSignal } : {}),
  });

it('records a network failure in its own words and throws anything else', () => {
  const c = context({} as Network);
  // The shapes fetch and the resolver were measured to throw.
  const failed = (code: string, message = 'fetch failed') =>
    new TypeError(message, {
      cause: Object.assign(new Error(code), { code }),
    });
  expect(errorReason(failed('ENOTFOUND'), c)).toBe('http.name_not_found');
  expect(errorReason(failed('UND_ERR_SOCKET', 'terminated'), c)).toBe(
    'http.connection_reset',
  );
  expect(errorReason(failed('DEPTH_ZERO_SELF_SIGNED_CERT'), c)).toBe(
    'http.tls_error',
  );
  expect(errorReason(failed('Z_DATA_ERROR', 'terminated'), c)).toBe(
    'collection.network_error',
  );
  expect(
    errorReason(
      Object.assign(new Error('getaddrinfo EAI_AGAIN'), {
        code: 'EAI_AGAIN',
        syscall: 'getaddrinfo',
      }),
      c,
      'dns',
    ),
  ).toBe('dns.name_not_found');
  expect(
    errorReason(
      Object.assign(new Error('aborted'), {
        name: 'AbortError',
        cause: new DOMException('timed out', 'TimeoutError'),
      }),
      c,
      'dns',
    ),
  ).toBe('dns.timeout');
  expect(
    errorReason(
      new SiteFailureError('destination.blocked', 'refused before reading'),
      c,
    ),
  ).toBe('destination.blocked');
  // A bug in the collector is not the site's network failing.
  const bug = new TypeError(
    "Cannot read properties of undefined (reading 'x')",
  );
  expect(() => errorReason(bug, c)).toThrow(bug);
});

it('does not wait on a lookup once collection has stopped', async () => {
  const never: Network = {
    fetch: () => new Promise<Response>(() => undefined),
    lookup: () => new Promise<readonly string[]>(() => undefined),
    dnsServer: { address: '127.0.0.1', port: 9 },
  };
  const o = await collectHttp(
    {
      url: 'https://example.com/',
      method: 'GET',
      accept: 'text/html',
      surfaceIds: ['website'],
    },
    context(never, AbortSignal.abort()),
  );
  expect(o).toMatchObject({
    state: 'truncated',
    reasonCode: 'collection.cancelled',
  });
}, 10_000);

it("names Chrome's page failures and throws Chrome's own", () => {
  const c = context({} as Network);
  // Playwright 1.63's words, as its source writes them.
  const goto = (message: string) => new Error(`page.goto: ${message}`);
  expect(browserReason(goto('Download is starting'), c)).toBe(
    'browser.download_blocked',
  );
  expect(
    browserReason(goto('Navigation failed because page crashed!'), c),
  ).toBe('browser.page_crashed');
  expect(
    browserReason(
      goto('net::ERR_NAME_NOT_RESOLVED at https://example.com/'),
      c,
    ),
  ).toBe('http.name_not_found');
  expect(
    browserReason(
      Object.assign(goto('Timeout 30000ms exceeded.'), {
        name: 'TimeoutError',
      }),
      c,
    ),
  ).toBe('http.timeout');
  expect(
    browserReason(
      new SiteFailureError('browser.navigation_blocked', 'navigation refused'),
      c,
    ),
  ).toBe('browser.navigation_blocked');
  // Chrome itself failing is not the site's doing, though Playwright's
  // message starts with "browser.".
  const closed = new Error(
    'browser.newContext: Target page, context or browser has been closed',
  );
  expect(() => browserReason(closed, c)).toThrow(closed);
});
