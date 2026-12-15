import type { BrowserType } from 'playwright-core';
import { expect, it } from 'vitest';
import { createRenderer } from '../src/browser/browser-collector.js';
import { browserProfile } from '../src/browser/profile.js';
import {
  BROWSER_CLOSE_TIMEOUT_MS,
  createContext,
  stopReason,
} from '../src/types.js';
import { hostedUrlPolicy } from '../src/url-policy.js';

/**
 * A stand-in for the pinned Chrome, at the `chromium` seam `createRenderer`
 * takes: the page's answer and how its Chrome calls behave are the test's.
 * Closing a context rejects every call still waiting in it, in Playwright's
 * words, as closing a real one does.
 */
function stubChrome(page: {
  /** A waiting call ends with this when its context closes: a bug, not a close. */
  waitingFails?: Error;
  /** Chrome's launch rejects with this, as a launch that timed out does. */
  launchFails?: Error;
  status: number;
  /** A Chrome call that waits on the page and never returns. */
  hangs?: string;
  /** Chrome's own close never returns, as with a renderer that never yields. */
  closeHangs?: boolean;
  /** Closing a context fails, as one whose renderer crashed can. */
  contextCloseFails?: boolean;
}) {
  const closed = new Error(
    'cdpSession.send: Target page, context or browser has been closed',
  );
  const browser = {
    version: () => browserProfile.version,
    close: () =>
      page.closeHangs ? new Promise<void>(() => undefined) : Promise.resolve(),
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
          for (const reject of waiting) reject(page.waitingFails ?? closed);
          return page.contextCloseFails
            ? Promise.reject(new Error('browserContext.close: Target crashed'))
            : Promise.resolve();
        },
      });
    },
  };
  return {
    launch: () =>
      page.launchFails
        ? Promise.reject(page.launchFails)
        : Promise.resolve(browser),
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
    // scan's signal: a page that never yields held the read past its
    // deadline, past the caller's grace period.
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

it('stops waiting for a Chrome whose close never returns, so the collector can still write its coverage', async () => {
  // Fails if someone awaits Chrome's close unbounded again: the collector
  // writes coverage.json only after closing Chrome, and a Chrome held by a
  // page that never yields held it past the caller's grace period, so it
  // could not write what the scan saw.
  const renderer = createRenderer(context(300), {
    executablePath: '/opt/chrome',
    chromium: stubChrome({
      status: 200,
      hangs: 'Runtime.evaluate',
      closeHangs: true,
    }),
  });
  const observation = await renderer.render(
    { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
    () => Promise.resolve(null),
  );
  expect(observation).toMatchObject({
    reasonCode: 'collection.deadline_exhausted',
  });

  const closing = Date.now();
  await renderer.close();

  expect(Date.now() - closing).toBeLessThan(BROWSER_CLOSE_TIMEOUT_MS + 2_000);
}, 20_000);

it('lets go of a page Chrome fails to close after the scan stopped, instead of ending the collector', async () => {
  // Fails if someone rethrows from the cleanup of a page the scan stopped
  // reading: nothing awaits that cleanup, so the failure became an
  // unhandled rejection that ended the caller's process.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const renderer = createRenderer(context(300), {
    executablePath: '/opt/chrome',
    chromium: stubChrome({
      status: 200,
      hangs: 'Runtime.evaluate',
      contextCloseFails: true,
    }),
  });
  try {
    const observation = await renderer.render(
      { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
      () => Promise.resolve(null),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(observation).toMatchObject({
      reasonCode: 'collection.deadline_exhausted',
    });
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await renderer.close();
  }
});

it('calls a read the deadline stopped a deadline, even when its timer fires before the clock reaches it', () => {
  // Fails if someone tells the stop's reason by the clock alone: the
  // deadline's timer can fire a moment early, and the scan was then recorded
  // as cancelled (coverage "stopped") instead of out of budget.
  const early = {
    ...context(60_000),
    signal: AbortSignal.abort(new DOMException('deadline', 'TimeoutError')),
  };
  expect(stopReason(early)).toBe('collection.deadline_exhausted');
  const stopped = { ...context(60_000), signal: AbortSignal.abort() };
  expect(stopReason(stopped)).toBe('collection.cancelled');
  // A stop stays a stop once the clock passes the deadline, as when closing
  // after it takes the read past its deadline.
  const stoppedThenLate = {
    ...context(-1_000),
    signal: AbortSignal.abort(),
  };
  expect(stopReason(stoppedThenLate)).toBe('collection.cancelled');
});

it('fails the read when Chrome will not start, instead of recording each page as timing out', async () => {
  // Fails if a launch failure reaches the page's reasons: Playwright names a
  // launch that timed out TimeoutError, which reads as the site's
  // `http.timeout` on every page, and the scan is scored on pages Chrome
  // never opened.
  const timedOut = new Error('browserType.launch: Timeout 30000ms exceeded.');
  timedOut.name = 'TimeoutError';
  const renderer = createRenderer(context(60_000), {
    executablePath: '/opt/chrome',
    chromium: stubChrome({ status: 200, launchFails: timedOut }),
  });
  await expect(
    renderer.render(
      { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
      () => Promise.resolve(null),
    ),
  ).rejects.toMatchObject({
    name: 'ChromeStartError',
    message:
      'Starting Chrome failed: browserType.launch: Timeout 30000ms exceeded.',
    cause: timedOut,
  });
  await renderer.close();
});

it('lets go of whatever a read the stop abandoned ends with, instead of failing the scan', async () => {
  // Fails if someone lets an abandoned read's failure reach the caller: the
  // scan stopped and the page's result is discarded, so whatever the read
  // ends with afterwards became an unhandled rejection, or failed closing
  // the renderer, and a scan that only ran out of time ended as failed.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const renderer = createRenderer(context(300), {
      executablePath: '/opt/chrome',
      chromium: stubChrome({
        status: 200,
        hangs: 'Accessibility.getFullAXTree',
        waitingFails: new TypeError(
          "Cannot read properties of undefined (reading 'nodes')",
        ),
      }),
    });
    const observation = await renderer.render(
      { url: 'https://example.com/', surfaceIds: ['website'], entry: true },
      () => Promise.resolve(null),
    );
    expect(observation).toMatchObject({
      reasonCode: 'collection.deadline_exhausted',
    });
    await expect(renderer.close()).resolves.toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}, 10_000);
