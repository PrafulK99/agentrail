import { expect, it } from 'vitest';
import { createRenderer } from '../src/browser/browser-collector.js';
import { UnguardedConnectionError } from '../src/errors.js';
import { createContext } from '../src/types.js';
import { localUrlPolicy } from '../src/url-policy.js';

// Fails if someone lets a local scan open pages in Chrome before Chrome's
// connections are checked at the socket: Chrome resolves and connects for
// itself, so a public site could send it to localhost, an RFC 1918 address or
// a name that resolves to the metadata service.
it.each([
  ['a public target', 'https://example.com/'],
  ['a target on the user’s own machine', 'http://127.0.0.1:3000/'],
])('refuses to render pages in Chrome for a local scan of %s', (_, target) => {
  const context = createContext({
    urlPolicy: localUrlPolicy({ primaryTarget: target }),
    scanId: '00000000-0000-4000-8000-000000000002',
    referenceTime: '2026-12-04T00:00:00.000Z',
    deadlineAt: Date.now() + 60_000,
    pageConcurrency: 1,
    network: {
      fetch,
      lookup: () => Promise.resolve([]),
      dnsServer: { address: '127.0.0.1', port: 53 },
    },
    record: () => undefined,
    stage: () => undefined,
  });
  expect(() =>
    createRenderer(context, { executablePath: '/nonexistent/chrome' }),
  ).toThrow(UnguardedConnectionError);
});
