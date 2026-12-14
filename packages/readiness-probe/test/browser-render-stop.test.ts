import type { BrowserType } from 'playwright-core';
import { expect, it } from 'vitest';
import { createRenderer } from '../src/browser/browser-collector.js';
import { browserProfile } from '../src/browser/profile.js';
import { createContext } from '../src/types.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

/**
 * A stand-in for the pinned Chrome, at the `chromium` seam `createRenderer`
 * takes: the page's answer and how its Chrome calls behave are the test's.
 * Closing a context rejects every call still waiting in it, in Playwright's
 * words, as closing a real one does.
 */
function stubChrome(page: {
  status: number;
  /** A Chrome call that waits on the page and never returns. */
  hangs?: string;
}) {
  const closed = new Error(
    'cdpSession.send: Target page, context or browser has been closed',
  );
  const browser = {
    version: () => browserProfile.version,
    close: () => Promise.resolve(),
    newContext: () => {
      const waiting = new Set<(error: Error) => void>();
      const send = (method: string, params?: { expression?: string }) => {
        if (method === page.hangs)
          return new Promise((_resolve, reject) => waiting.add(reject));
        if (method === 'Runtime.evaluate')
          return Promise.resolve({
            result: {
              value: params?.expression?.includes('NativeSnapshot')
                ? { supported: false, incomplete: false, tools: [] }
                : {
                    html: '<html><body>A page</body></html>',
                    url: 'https://example.com/',
                    base: 'https://example.com/',
                    declarations: [],
                  },
            },
          });
        if (method === 'Accessibility.getFullAXTree')
          return Promise.resolve({ nodes: [] });
        if (method === 'Page.getFrameTree')
          return Promise.resolve({ frameTree: { frame: { id: 'main' } } });
        if (method === 'Page.createIsolatedWorld')
          return Promise.resolve({ executionContextId: 1 });
        return Promise.resolve({});
      };
      const tab = {
        on: () => undefined,
        waitForTimeout: () => Promise.resolve(),
        goto: (url: string) =>
          Promise.resolve({
            url: () => url,
            status: () => page.status,
            ok: () => page.status >= 200 && page.status <= 299,
            headers: () => ({ 'content-type': 'text/html' }),
            // Playwright's own condition and words (`Response.body`).
            body: () =>
              page.status >= 300 && page.status <= 399
                ? Promise.reject(
                    new Error(
                      'response.body: Response body is unavailable for redirect responses',
                    ),
                  )
                : Promise.resolve(Buffer.from('<html></html>')),
          }),
      };
      return Promise.resolve({
        newPage: () => Promise.resolve(tab),
        newCDPSession: () => Promise.resolve({ send, on: () => undefined }),
        routeWebSocket: () => Promise.resolve(),
        on: () => undefined,
        close: () => {
          for (const reject of waiting) reject(closed);
          return Promise.resolve();
        },
      });
    },
  };
  return {
    launch: () => Promise.resolve(browser),
  } as unknown as BrowserType;
}

function context(deadlineMs: number) {
  return createContext({
    urlPolicy: hostedUrlPolicy,
    scanId: '00000000-0000-4000-8000-000000000001',
    referenceTime: '2026-12-13T00:00:00.000Z',
    deadlineAt: Date.now() + deadlineMs,
    pageConcurrency: 1,
    network: {
      fetch,
      lookup: () => Promise.resolve([]),
      dnsServer: { address: '127.0.0.1', port: 53 },
    },
    record: () => undefined,
    stage: () => undefined,
  });
}

it('records a page answered with a redirect Chrome did not follow, instead of ending the collector', async () => {
  // Fails if someone reads the body of the answer Chrome stopped on: a 302
  // with no Location rejected the collector's top-level await and failed the
  // whole scan (exit 1, no coverage.json).
  const renderer = createRenderer(context(60_000), {
    executablePath: '/opt/chrome',
    chromium: stubChrome({ status: 302 }),
  });
  try {
    const observation = await renderer.render(
      { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
      () => Promise.resolve(null),
    );
    expect(observation).toMatchObject({
      kind: 'browser',
      reasonCode: 'browser.redirect_not_followed',
      response: { status: 302 },
    });
  } finally {
    await renderer.close();
  }
});

it.each(['Runtime.evaluate', 'Accessibility.getFullAXTree'])(
  'ends a page whose %s never returns when the scan reaches its deadline',
  async (hangs) => {
    // Fails if a Chrome call after the page loads is left unbounded by the
    // scan's signal: a page that never yields held the collector past its
    // deadline until it was killed (exit 137, no coverage.json).
    const renderer = createRenderer(context(300), {
      executablePath: '/opt/chrome',
      chromium: stubChrome({ status: 200, hangs }),
    });
    try {
      const started = Date.now();
      const observation = await renderer.render(
        { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
        () => Promise.resolve(null),
      );
      expect(observation).toMatchObject({
        reasonCode: 'collection.deadline_exhausted',
        state: 'truncated',
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await renderer.close();
    }
  },
  10_000,
);
