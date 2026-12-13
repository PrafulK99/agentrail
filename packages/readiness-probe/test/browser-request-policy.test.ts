import { expect, it } from 'vitest';
import { browserRequestPolicy } from '../src/browser/request-policy.js';
import { CrawlScope } from '../src/crawl-scope.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

it.each([
  ['https://public.example/docs/child', null],
  ['https://public.example/outside', null],
  ['https://other.example/docs/', null],
  ['http://public.example/docs/', 'destination.out_of_scope'],
])(
  "follows an entry page's redirect anywhere but back to HTTP: %s",
  async (destination, reason) => {
    const initial = 'https://public.example/docs/';
    const scope = new CrawlScope(
      [{ id: 'docs', kind: 'docs', url: initial }],
      hostedUrlPolicy,
    );
    const policy = browserRequestPolicy(
      initial,
      'main',
      (url, previous) => scope.admit(url, previous, true, false, ['docs']),
      hostedUrlPolicy,
    );
    expect(
      await policy({
        requestId: 'first',
        frameId: 'main',
        resourceType: 'Document',
        request: { url: initial, method: 'GET', headers: {} },
      }),
    ).toBeNull();
    expect(
      await policy({
        requestId: 'redirect',
        redirectedRequestId: 'first',
        frameId: 'main',
        resourceType: 'Document',
        request: { url: destination, method: 'GET', headers: {} },
      }),
    ).toBe(reason);
  },
);
it('allows the confirmed HTTP entry upgrade and public cross-origin subresources', async () => {
  const initial = 'http://public.example/docs/';
  const scope = new CrawlScope(
    [{ id: 'docs', kind: 'docs', url: initial }],
    hostedUrlPolicy,
  );
  const policy = browserRequestPolicy(
    initial,
    'main',
    (url, previous) => scope.admit(url, previous, true, false, ['docs']),
    hostedUrlPolicy,
  );
  expect(
    await policy({
      requestId: 'first',
      frameId: 'main',
      resourceType: 'Document',
      request: { url: initial, method: 'GET', headers: {} },
    }),
  ).toBeNull();
  expect(
    await policy({
      requestId: 'upgrade',
      redirectedRequestId: 'first',
      frameId: 'main',
      resourceType: 'Document',
      request: {
        url: 'https://public.example/docs/',
        method: 'GET',
        headers: {},
      },
    }),
  ).toBeNull();
  expect(
    await policy({
      requestId: 'asset',
      frameId: 'main',
      resourceType: 'Script',
      request: {
        url: 'https://cdn.example/asset.js',
        method: 'GET',
        headers: {},
      },
    }),
  ).toBeNull();
  expect(
    await policy({
      requestId: 'asset-hop',
      redirectedRequestId: 'asset',
      frameId: 'main',
      resourceType: 'Script',
      request: {
        url: 'https://cdn2.example/asset.js',
        method: 'GET',
        headers: {},
      },
    }),
  ).toBeNull();
});
it('refuses a redirect back to HTTP after the entry was upgraded to HTTPS', async () => {
  const initial = 'http://public.example/docs/';
  const scope = new CrawlScope(
    [{ id: 'docs', kind: 'docs', url: initial }],
    hostedUrlPolicy,
  );
  const policy = browserRequestPolicy(
    initial,
    'main',
    (url, previous) => scope.admit(url, previous, true, false, ['docs']),
    hostedUrlPolicy,
  );
  const hop = (requestId: string, url: string, redirectedRequestId?: string) =>
    policy({
      requestId,
      ...(redirectedRequestId ? { redirectedRequestId } : {}),
      frameId: 'main',
      resourceType: 'Document',
      request: { url, method: 'GET', headers: {} },
    });
  expect(await hop('first', initial)).toBeNull();
  expect(
    await hop('upgrade', 'https://public.example/docs/', 'first'),
  ).toBeNull();
  expect(
    await hop('downgrade', 'http://public.example/docs/child', 'upgrade'),
  ).toBe('destination.out_of_scope');
});

it('names a URL with a port as invalid, not as a private address', async () => {
  const policy = browserRequestPolicy(
    'https://example.com/',
    'main',
    () => null,
    hostedUrlPolicy,
  );
  expect(
    await policy({
      requestId: '1',
      frameId: 'main',
      resourceType: 'Script',
      request: {
        url: 'https://cdn.example.com:8443/app.js',
        method: 'GET',
        headers: {},
      },
    }),
  ).toBe('destination.invalid_url');
});
