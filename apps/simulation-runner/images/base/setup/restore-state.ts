/**
 * A saved signed-in state put back into the run's browser, before the agent
 * starts (runtime-and-capture LLD A-D2): the cookies with CDP's
 * `Storage.setCookies`, as stored; each origin's local storage by opening a
 * page on that origin that this function answers itself (CDP `Fetch`), so
 * nothing of the product is requested while restoring; then the page the
 * state was signed in on, the first request the product sees. Nothing is
 * submitted.
 *
 * Used by a brand discovery attempt's recorder in its setup phase and by a
 * simulation run's `argus-setup prepare`. Node runs it as it is: it imports
 * no package.
 *
 * `readState` is the other way: the browser's state as it stands, in the
 * same shape, read without running anything of the product's in a page. The
 * recorder sends it after an attempt's report is accepted done (access LLD
 * D6).
 */

import {
  type CdpConnection,
  type CdpEvent,
  CdpConnectError,
  connectCdp,
  nextEvent,
} from '../driver/cdp.ts';

/** How long each page is waited for, as the sign-in waits. */
const PAGE_WAIT_MS = 60_000;

/**
 * The blank page each origin's local storage is written from. It names an
 * empty icon, so Chromium asks for no `/favicon.ico` after the page loads:
 * that request would come after `Fetch` is turned off and reach the product.
 */
const BLANK_PAGE = Buffer.from(
  '<!doctype html><html><head><title></title><link rel="icon" href="data:,"></head><body></body></html>',
).toString('base64');

/** Playwright's storage-state shape, plus the page it was signed in on. */
export interface SavedBrowserState {
  readonly signedInUrl: string;
  readonly cookies: readonly {
    readonly name: string;
    readonly value: string;
    readonly domain: string;
    readonly path: string;
    /** Seconds since the epoch; -1 for a session cookie. */
    readonly expires: number;
    readonly httpOnly: boolean;
    readonly secure: boolean;
    readonly sameSite: 'Strict' | 'Lax' | 'None';
  }[];
  readonly origins: readonly {
    readonly origin: string;
    readonly localStorage: readonly {
      readonly name: string;
      readonly value: string;
    }[];
  }[];
}

/** A blank origin page did not load, so its local storage was not written. */
export class RestorePageError extends Error {
  override readonly name = 'RestorePageError';
}

/** What was put back, for the setup line; no value of any cookie or item. */
export interface RestoredState {
  readonly cookies: number;
  readonly origins: number;
  /**
   * Where the signed-in page landed, or undefined when it never loaded:
   * no load within the wait, a navigation Chromium could not make, or a
   * page the product failed to serve (a 5xx).
   */
  readonly page: string | undefined;
  /** Why the page did not load, when Chromium or the product said. */
  readonly notLoaded?: string;
  /** The tab the signed-in page is open in, for judging it. */
  readonly targetId: string;
}

/**
 * Answers every request the tab of `sessionId` makes while `Fetch` is on
 * with a blank page, so none reaches the network. `settle` waits for the
 * answers sent so far; each is awaited before `Fetch` is turned off, so none
 * is sent after it.
 */
function answerLocally(
  cdp: CdpConnection,
  sessionId: string,
): { settle(): Promise<unknown> } {
  const answering: Promise<unknown>[] = [];
  cdp.onEvent((event: CdpEvent) => {
    if (event.method !== 'Fetch.requestPaused' || event.sessionId !== sessionId)
      return;
    const { requestId } = event.params as { requestId: string };
    answering.push(
      cdp.send(
        'Fetch.fulfillRequest',
        {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'content-type', value: 'text/html; charset=utf-8' },
          ],
          body: BLANK_PAGE,
        },
        sessionId,
      ),
    );
  });
  return { settle: () => Promise.all(answering.splice(0)) };
}

/**
 * The `networkIdle` lifecycle events of the tab of `sessionId`, by the
 * navigation (`loaderId`) each belongs to, so an earlier page's idle is never
 * taken for this one's. `after` waits on the frame's current navigation: one
 * the page starts by script (`location.replace`, a hop to a sign-in
 * provider) replaces the awaited one, as its `init` arrives. It resolves once
 * that navigation has gone idle, when `withinMs` runs out, or when the
 * browser goes away (the caller's next command then says so).
 */
/**
 * The status of each document the tab of `sessionId` was answered with, by
 * the navigation (`loaderId`) it answered: the signed-in page's own answer,
 * which its load event does not carry.
 */
function documentStatusOf(
  cdp: CdpConnection,
  sessionId: string,
): Map<string, number> {
  const statuses = new Map<string, number>();
  cdp.onEvent((event: CdpEvent) => {
    if (
      event.method !== 'Network.responseReceived' ||
      event.sessionId !== sessionId
    )
      return;
    const { type, loaderId, response } = event.params as {
      type: string;
      loaderId: string;
      response: { status: number };
    };
    if (type === 'Document') statuses.set(loaderId, response.status);
  });
  return statuses;
}

function networkIdleOf(
  cdp: CdpConnection,
  sessionId: string,
): {
  /** Called as `Page.navigate` answers: the navigation to wait on, from now. */
  navigated(frameId: string, loaderId: string): void;
  after(frameId: string, withinMs: number): Promise<void>;
} {
  const idle = new Set<string>();
  const current = new Map<string, string>();
  let changed: (() => void) | undefined;
  cdp.onEvent((event: CdpEvent) => {
    if (event.method !== 'Page.lifecycleEvent' || event.sessionId !== sessionId)
      return;
    const { name, loaderId, frameId } = event.params as {
      name: string;
      loaderId: string;
      frameId: string;
    };
    if (name === 'init') current.set(frameId, loaderId);
    else if (name === 'networkIdle') idle.add(loaderId);
    else return;
    changed?.();
  });
  return {
    // Set here, not from an `init`: enabling lifecycle events replays the
    // blank page's, which is already quiet.
    navigated: (frameId, loaderId) => {
      current.set(frameId, loaderId);
    },
    after: (frameId, withinMs) =>
      new Promise<void>((done) => {
        const quiet = () => {
          const loader = current.get(frameId);
          return loader !== undefined && idle.has(loader);
        };
        if (quiet() || withinMs <= 0) {
          done();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          changed = undefined;
          done();
        };
        const timer = setTimeout(finish, withinMs);
        changed = () => {
          if (quiet()) finish();
        };
        void cdp.closed.then(finish);
      }),
  };
}

/**
 * Opens `origin` in the tab with `Fetch` on, so the page is the blank one
 * `answerLocally` gives and the product is never asked for it. `Fetch` is
 * left on; the caller turns it off once its answers have settled.
 */
async function openBlank(
  cdp: CdpConnection,
  sessionId: string,
  origin: string,
): Promise<void> {
  await cdp.send(
    'Fetch.enable',
    { patterns: [{ urlPattern: '*' }] },
    sessionId,
  );
  const loaded = nextEvent(cdp, ['Page.loadEventFired'], sessionId, {
    withinMs: PAGE_WAIT_MS,
  });
  await cdp.send('Page.navigate', { url: `${origin}/` }, sessionId);
  if ((await loaded) === undefined)
    throw new RestorePageError(
      `the blank page for ${origin} did not load within ${String(PAGE_WAIT_MS)} ms`,
    );
}

export async function restoreState(input: {
  readonly cdpEndpoint: string;
  readonly state: SavedBrowserState;
}): Promise<RestoredState> {
  const cdp = await connectCdp(input.cdpEndpoint);
  try {
    const { targetId } = (await cdp.send('Target.createTarget', {
      url: 'about:blank',
    })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);

    if (input.state.cookies.length > 0)
      await cdp.send('Storage.setCookies', {
        cookies: input.state.cookies.map((cookie) => ({
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain,
          path: cookie.path,
          httpOnly: cookie.httpOnly,
          secure: cookie.secure,
          sameSite: cookie.sameSite,
          // A session cookie has no expiry to give.
          ...(cookie.expires > 0 ? { expires: cookie.expires } : {}),
        })),
      });

    // Every request this tab makes while the origins are written is answered
    // here with a blank page, and never reaches the network.
    const local = answerLocally(cdp, sessionId);
    for (const { origin, localStorage } of input.state.origins) {
      await openBlank(cdp, sessionId, origin);
      await cdp.send(
        'Runtime.evaluate',
        {
          expression: `for (const [name, value] of ${JSON.stringify(
            localStorage.map((item) => [item.name, item.value]),
          )}) localStorage.setItem(name, value);`,
        },
        sessionId,
      );
      await local.settle();
      await cdp.send('Fetch.disable', {}, sessionId);
    }

    const deadline = Date.now() + PAGE_WAIT_MS;
    const quiet = networkIdleOf(cdp, sessionId);
    const documents = documentStatusOf(cdp, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    await cdp.send(
      'Page.setLifecycleEventsEnabled',
      { enabled: true },
      sessionId,
    );
    const opened = nextEvent(cdp, ['Page.loadEventFired'], sessionId, {
      withinMs: PAGE_WAIT_MS,
    });
    const { frameId, loaderId, errorText } = (await cdp.send(
      'Page.navigate',
      { url: input.state.signedInUrl },
      sessionId,
    )) as { frameId: string; loaderId?: string; errorText?: string };
    if (loaderId !== undefined) quiet.navigated(frameId, loaderId);
    const fired = (await opened) !== undefined;
    // A navigation Chromium could not make (a refused connection, a name
    // that does not resolve) still fires a load event, on its own error
    // page, and so does a page the product failed to serve. Neither says
    // the saved sign-in is stale: both read as a page that did not load, so
    // a product's short outage never clears a working sign-in. An answer
    // with no body (`ERR_HTTP_RESPONSE_CODE_FAILURE`, Chromium's error for a
    // bare 401 or 502) is decided by its status alone: a bare 401 is a
    // signed-out page, judged as one.
    const status = loaderId === undefined ? undefined : documents.get(loaderId);
    const navigationError =
      errorText === 'net::ERR_HTTP_RESPONSE_CODE_FAILURE'
        ? undefined
        : errorText;
    const notLoaded =
      navigationError ??
      (status !== undefined && status >= 500
        ? `the page answered ${String(status)}`
        : undefined);
    const loaded = fired && notLoaded === undefined;
    // A page that loads its account after its own load event -- a single-page
    // app asking its API who is signed in -- shows nothing to judge until
    // then (measured: Larder Kitchen drew only its footer at load, and asked
    // for the user 0.6 s later). So the page is read once its network goes
    // quiet (Chromium's `networkIdle`: no request for 500 ms), within the
    // same wait as the load; a page that never goes quiet is read as it is.
    if (loaded && loaderId !== undefined)
      await quiet.after(frameId, deadline - Date.now());
    const page = !loaded
      ? undefined
      : (
          (await cdp.send(
            'Runtime.evaluate',
            { expression: 'location.href', returnByValue: true },
            sessionId,
          )) as { result: { value: string } }
        ).result.value;
    return {
      cookies: input.state.cookies.length,
      origins: input.state.origins.length,
      page,
      ...(notLoaded === undefined ? {} : { notLoaded }),
      targetId,
    };
  } finally {
    cdp.close();
  }
}

type SavedCookie = SavedBrowserState['cookies'][number];

/** One cookie as CDP's `Storage.getCookies` gives it. */
interface CdpCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly expires: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly session: boolean;
  readonly sameSite?: 'Strict' | 'Lax' | 'None';
}

/**
 * The browser's state now: every cookie (`Storage.getCookies`), and the
 * local storage of each origin an open tab shows (`DOMStorage`, read from
 * the tab's session, so no script runs in it). `signedInUrl` is the page the
 * most recently used tab shows, as `/json/list` orders tabs.
 *
 * `origins` are the origins a restore wrote: one no tab shows any more is
 * read from a blank page of its own, answered here as the restore's is, and
 * then closed (after the shown tab's state is read, so `signedInUrl` is
 * unchanged). Without it, a state saved after a restore would lose the
 * local storage of every restored origin with no tab open at the save
 * (measured in brand discovery's keys validation, 2026-11-20), since the API
 * stores the state it is sent whole.
 */
export async function readState(input: {
  readonly cdpEndpoint: string;
  readonly origins?: readonly string[];
}): Promise<SavedBrowserState> {
  let answer: Response;
  try {
    answer = await fetch(`${input.cdpEndpoint}/json/list`);
  } catch (error: unknown) {
    // A browser that is gone: the same error `connectCdp` gives for it.
    if (error instanceof TypeError)
      throw new CdpConnectError(
        `${input.cdpEndpoint}/json/list did not answer`,
        { cause: error },
      );
    throw error;
  }
  if (!answer.ok)
    throw new CdpConnectError(
      `${input.cdpEndpoint}/json/list answered ${String(answer.status)}`,
    );
  const listed = (await answer.json()) as readonly {
    readonly id: string;
    readonly type: string;
    readonly url: string;
  }[];
  const pages = listed.filter(
    (target) => target.type === 'page' && /^https?:/u.test(target.url),
  );
  const shown = pages[0];
  if (shown === undefined)
    throw new NoPageShownError('the browser shows no web page to save from');
  const cdp = await connectCdp(input.cdpEndpoint);
  try {
    const { cookies } = (await cdp.send('Storage.getCookies')) as {
      cookies: readonly CdpCookie[];
    };
    const origins: SavedBrowserState['origins'][number][] = [];
    for (const page of pages) {
      const origin = new URL(page.url).origin;
      if (origins.some((each) => each.origin === origin)) continue;
      const { sessionId } = (await cdp.send('Target.attachToTarget', {
        targetId: page.id,
        flatten: true,
      })) as { sessionId: string };
      await cdp.send('DOMStorage.enable', {}, sessionId);
      const { entries } = (await cdp.send(
        'DOMStorage.getDOMStorageItems',
        { storageId: { securityOrigin: origin, isLocalStorage: true } },
        sessionId,
      )) as { entries: readonly (readonly [string, string])[] };
      await cdp.send('Target.detachFromTarget', { sessionId });
      origins.push({
        origin,
        localStorage: entries.map(([name, value]) => ({ name, value })),
      });
    }
    for (const origin of input.origins ?? []) {
      if (origins.some((each) => each.origin === origin)) continue;
      origins.push({
        origin,
        localStorage: await localStorageOnBlank(cdp, origin),
      });
    }
    return {
      signedInUrl: shown.url,
      cookies: cookies.map((cookie): SavedCookie => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.session ? -1 : cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        // Chromium leaves sameSite out when the site did not set it;
        // Playwright's storage state writes that as Lax, which is what
        // Chromium then applies.
        sameSite: cookie.sameSite ?? 'Lax',
      })),
      origins,
    };
  } finally {
    cdp.close();
  }
}

/**
 * One origin's local storage, read from a blank page of that origin that is
 * answered here, so nothing of the product is requested or run; the tab is
 * closed after.
 */
async function localStorageOnBlank(
  cdp: CdpConnection,
  origin: string,
): Promise<SavedBrowserState['origins'][number]['localStorage']> {
  const { targetId } = (await cdp.send('Target.createTarget', {
    url: 'about:blank',
  })) as { targetId: string };
  const { sessionId } = (await cdp.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  })) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  const local = answerLocally(cdp, sessionId);
  await openBlank(cdp, sessionId, origin);
  await local.settle();
  await cdp.send('Fetch.disable', {}, sessionId);
  await cdp.send('DOMStorage.enable', {}, sessionId);
  const { entries } = (await cdp.send(
    'DOMStorage.getDOMStorageItems',
    { storageId: { securityOrigin: origin, isLocalStorage: true } },
    sessionId,
  )) as { entries: readonly (readonly [string, string])[] };
  // Closed only once read: a read that failed leaves the tab to the
  // browser's own end, and its error is the one that reaches the caller.
  await cdp.send('Target.closeTarget', { targetId });
  return entries.map(([name, value]) => ({ name, value }));
}

/** `readState` found no web page open in the browser. */
export class NoPageShownError extends Error {
  override readonly name = 'NoPageShownError';
}
