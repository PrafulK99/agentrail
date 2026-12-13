import { expect, it } from 'vitest';
import { createRenderer } from '../src/browser/browser-collector.js';
import { createContext } from '../src/types.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

it('records a page whose address the URL guard refuses, instead of ending the collector', async () => {
  // Fails if someone checks the page's address outside what render records:
  // an OpenAPI link to a host on port 8443 once ended the collector with
  // exit 1 and failed the whole scan.
  const renderer = createRenderer(
    createContext({
      urlPolicy: hostedUrlPolicy,
      scanId: '00000000-0000-4000-8000-000000000001',
      referenceTime: '2026-11-20T00:00:00.000Z',
      deadlineAt: Date.now() + 60_000,
      pageConcurrency: 1,
      network: {
        fetch,
        lookup: () => Promise.resolve([]),
        dnsServer: { address: '127.0.0.1', port: 53 },
      },
      record: () => undefined,
      stage: () => undefined,
    }),
    // Never started: the address is refused before Chrome is needed.
    { executablePath: '/nonexistent/chrome' },
  );
  try {
    const observation = await renderer.render(
      {
        url: 'https://api.example.com:8443/openapi.json',
        surfaceIds: ['website'],
        entry: false,
      },
      () => Promise.resolve(null),
    );
    expect(observation).toMatchObject({
      kind: 'browser',
      requestedUrl: 'https://api.example.com:8443/openapi.json',
      reasonCode: 'destination.invalid_url',
    });
    // Chrome is not started for an address it may not be sent to.
    expect(renderer.chromeVersion()).toBeNull();
  } finally {
    await renderer.close();
  }
});
