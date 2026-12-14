import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  Browser,
  BrowserContext,
  BrowserType,
  Response,
} from 'playwright-core';
import {
  COLLECTION_REASON,
  canonicalResourceIdentity,
  classifyResponseHeaders,
} from '@agentrail/agent-readiness';
import {
  agentReadinessBrowserPayloadSchema,
  type AgentReadinessBrowserPayload,
  type Observation,
} from '@agentrail/readiness-contracts';
import type { RenderPage } from '../crawl.js';
import type { Admission } from '../http-client.js';
import {
  AbandonedReadError,
  BrowserUnavailableError,
  ChromeStartError,
  ChromeVersionError,
  CollectionStoppedError,
  SiteFailureError,
  UnguardedConnectionError,
} from '../errors.js';
import { safeEvidenceUrl } from '../redaction.js';
import { canonicalUrl, type UrlPolicy } from '../url-policy.js';
import {
  BROWSER_CLOSE_TIMEOUT_MS,
  PAGE_LOAD_TIMEOUT_MS,
  captureId,
  errorReason,
  failureState,
  stopReason,
  type CollectionContext,
} from '../types.js';
import { launchBrowser } from './launch.js';
import { browserProfile } from './profile.js';
import { browserRequestPolicy, type BrowserRequest } from './request-policy.js';
import { captureAccessibility, captureStructure } from './observations.js';
import { installWebMcpObserver, readWebMcp } from './webmcp-observer.js';

/** Response headers that shape how a page behaves; their digest is recorded. */
const policyHeaders = [
  'content-type',
  'content-security-policy',
  'content-security-policy-report-only',
  'permissions-policy',
  'document-policy',
  'origin-agent-cluster',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
];

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

async function documentFacts(response: Response, urlPolicy: UrlPolicy) {
  const headers = response.headers();
  const policy = Object.fromEntries(
    policyHeaders.flatMap((name) =>
      headers[name] === undefined ? [] : [[name, headers[name]]],
    ),
  );
  return {
    url: canonicalUrl(response.url(), urlPolicy).href,
    status: response.status(),
    bodySha256: sha256(await response.body()),
    policySha256: sha256(JSON.stringify(policy)),
  };
}

type Variant = AgentReadinessBrowserPayload['variants'][number];

/**
 * Whether a scan's page render was answered with a file Chrome shows inline
 * (a PDF, a video, an image) or asks to save (`Content-Disposition:
 * attachment`): no document the checks read, and reading its body would copy
 * the whole file out of Chrome. Shares `classifyResponseHeaders` with the HTTP
 * client so both apply the exact same header rules. An answer with no type, or
 * a generic one without an attachment disposition, is Chrome's to show or
 * download, as the plain read decides it by its bytes, and an error answer
 * keeps its status. Only a scan's render asks this: a hosted capture's
 * browser fallback reads what Chrome shows, as it always did.
 */
export function showsFile(response: Pick<Response, 'ok' | 'headers'>): boolean {
  if (!response.ok()) return false;
  const headers = response.headers();
  return (
    classifyResponseHeaders({
      contentType: headers['content-type'],
      contentDisposition: headers['content-disposition'],
    }) === 'download'
  );
}

/**
 * One page in Chrome with JavaScript on, for a capture: the document it
 * rendered, its visible text, or why Chrome could not show it.
 */
export type RenderDocument = (
  url: string,
  admitDocument: Admission,
) => Promise<
  | {
      readonly status: number | null;
      readonly finalUrl: string;
      readonly html: string;
      readonly text: string;
    }
  | { readonly reason: string }
>;

/** Chrome's own network errors, in the words the HTTP client uses. */
const chromeNetReasons: Readonly<Record<string, string>> = {
  ERR_NAME_NOT_RESOLVED: 'http.name_not_found',
  ERR_CONNECTION_REFUSED: 'http.connection_refused',
  ERR_CONNECTION_RESET: 'http.connection_reset',
  ERR_CONNECTION_CLOSED: 'http.connection_reset',
  ERR_EMPTY_RESPONSE: 'http.connection_reset',
  ERR_CONNECTION_TIMED_OUT: 'http.timeout',
  ERR_TIMED_OUT: 'http.timeout',
  ERR_ADDRESS_UNREACHABLE: 'http.connection_unreachable',
  ERR_NETWORK_UNREACHABLE: 'http.connection_unreachable',
};

/**
 * Why Chrome could not show a page, in the collector's words: the deadline,
 * a timeout, Chrome's own network error, a page that navigated itself away,
 * or a reason the collector named. Anything else (Chrome would not start, a
 * protocol call broke) is not the site's doing, and is thrown on.
 */
export function browserReason(
  error: unknown,
  context: CollectionContext,
): string {
  const stopped = stopReason(context);
  if (stopped) return stopped;
  return chromeSiteReason(error) ?? errorReason(error, context);
}

/** The site's reason in Chrome's or Playwright's own words, or null. */
function chromeSiteReason(error: unknown): string | null {
  if (error instanceof Error) {
    const net = /\bnet::(ERR_[A-Z_]+)/.exec(error.message)?.[1];
    // A request the collector itself refused never reaches here unnamed.
    if (net && net !== 'ERR_BLOCKED_BY_CLIENT')
      return /^ERR_(?:CERT|SSL)_/.test(net)
        ? 'http.tls_error'
        : (chromeNetReasons[net] ?? 'collection.network_error');
    if (
      // Playwright's and Chrome's words when the page left before it was
      // read, before its document's body could be, or while its WebMCP tools
      // were (each seen on duolingo.com, 2026-10-11).
      /Execution context was destroyed|Cannot find context with specified id|Response body is not available for a response that was navigated away from|Inspected target navigated or closed/.test(
        error.message,
      )
    )
      return 'browser.page_navigated_away';
    // Playwright's words when the page is a file Chrome downloads, and when
    // the page crashed Chrome's renderer.
    if (error.message.includes('Download is starting'))
      return 'browser.download_blocked';
    if (/page crashed|Page crashed|Target crashed/.test(error.message))
      return 'browser.page_crashed';
  }
  return null;
}

/** Playwright's words when the page, context or browser closed first. */
function closedFirst(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.includes('Target page, context or browser has been closed')
  );
}

type RenderedVariant = {
  variant: Variant;
  /** The document as Chrome rendered it. */
  html: string;
  webmcp?: Awaited<ReturnType<typeof readWebMcp>>;
};

/** What a variant's read holds open, and what it learned before it failed. */
type VariantHold = {
  session?: BrowserContext;
  /** The status Chrome's answer had, kept when the page is not read. */
  status: number | null;
  /** Failures of abandoned calls that are not a stop's or the site's. */
  strays: unknown[];
};

/**
 * One page in one fresh browser context, ended by the scan's signal. Only
 * `page.goto` has a timeout of its own; the reads after it are Chrome calls
 * that wait on the page (its script, its WebMCP tools, its accessibility
 * tree), and a page that never yields would hold them, and the scan, past
 * its deadline until the collector is killed. When the scan stops, the read
 * rejects at once with the stop's reason, and its context is closed, which
 * ends whatever Chrome call the page left waiting.
 */
async function renderVariant(
  browser: Browser,
  mode: Variant['mode'],
  entry: boolean,
  initialUrl: string,
  admitDocument: Admission,
  context: CollectionContext,
  note: (url: string | null, code: string) => void,
  /** A scan's render: an answer that is a file is not read (`showsFile`). */
  refuseFiles: boolean,
  hold: VariantHold,
): Promise<RenderedVariant> {
  const signal = context.signal;
  signal.throwIfAborted();
  const reading = readVariant(
    browser,
    mode,
    entry,
    initialUrl,
    admitDocument,
    context,
    note,
    refuseFiles,
    hold,
  );
  try {
    return await untilStopped(reading, context, 'Reading the page in Chrome');
  } finally {
    if (signal.aborted) {
      // The scan stopped mid-page: the read is abandoned, and closing its
      // context ends the Chrome call it waits on.
      abandon(reading, hold.strays);
      if (hold.session) abandon(hold.session.close(), hold.strays);
    } else if (hold.session) {
      const closing = hold.session.close();
      await untilStopped(closing, context, 'Closing the page in Chrome').catch(
        (error: unknown) => {
          if (!(error instanceof CollectionStoppedError)) throw error;
          abandon(closing, hold.strays);
        },
      );
    }
  }
}

/**
 * Waits for a Chrome call until the scan stops: then it rejects at once with
 * the stop, and the call is left to the caller to abandon.
 */
async function untilStopped<T>(
  call: Promise<T>,
  context: CollectionContext,
  what: string,
): Promise<T> {
  const signal = context.signal;
  let onStop: () => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    onStop = () =>
      reject(
        new CollectionStoppedError(`${what} stopped: the scan stopped`, {
          cause: signal.reason,
        }),
      );
    if (signal.aborted) onStop();
    else signal.addEventListener('abort', onStop, { once: true });
  });
  try {
    return await Promise.race([call, stopped]);
  } finally {
    signal.removeEventListener('abort', onStop);
  }
}

/**
 * A Chrome call whose outcome no longer counts, because the scan stopped:
 * the page's result is discarded and the stop is what the observation
 * records. What it settles to is about a read nobody keeps, so the failures a
 * stop or the site causes are let go; anything else (a bug in the read) is
 * kept in `strays`, and closing the renderer throws it.
 */
function abandon(call: Promise<unknown>, strays: unknown[]): void {
  call.catch((error: unknown) => {
    if (!expectedAfterStop(error)) strays.push(error);
  });
}

/** Chrome that would not start, or is not the pinned one: the collector's failure. */
function collectorFailure(error: unknown): boolean {
  return (
    error instanceof ChromeStartError ||
    error instanceof ChromeVersionError ||
    error instanceof BrowserUnavailableError
  );
}

/** A failure a stopped read can end with that is not the collector's bug. */
function expectedAfterStop(error: unknown): boolean {
  return (
    error instanceof CollectionStoppedError ||
    error instanceof SiteFailureError ||
    closedFirst(error) ||
    (error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'TargetClosedError')) ||
    chromeSiteReason(error) !== null
  );
}

/** How a call settled, or null when it has not within `ms`. */
async function settledWithin<T>(
  call: Promise<T>,
  ms: number,
): Promise<PromiseSettledResult<T> | null> {
  const timer = new AbortController();
  try {
    return await Promise.race([
      call.then(
        (value): PromiseSettledResult<T> => ({ status: 'fulfilled', value }),
        (reason: unknown): PromiseSettledResult<T> => ({
          status: 'rejected',
          reason,
        }),
      ),
      sleep(ms, null, { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

/**
 * One page in one fresh browser context. Chrome fetches the page itself; every
 * request passes the policy first, and the main document passes the scan's
 * scope and robots admission. The caller closes the context (`hold`).
 */
async function readVariant(
  browser: Browser,
  mode: Variant['mode'],
  entry: boolean,
  initialUrl: string,
  admitDocument: Admission,
  context: CollectionContext,
  note: (url: string | null, code: string) => void,
  refuseFiles: boolean,
  hold: VariantHold,
): Promise<RenderedVariant> {
  const navigationFailure: { reason: string | null } = { reason: null };
  const session = await browser.newContext({
    javaScriptEnabled: mode === 'rendered',
    serviceWorkers: 'block',
    acceptDownloads: false,
    ignoreHTTPSErrors: false,
    // Chrome reads a page as the plain read does.
    userAgent: context.userAgents.page,
  });
  // The scan may have stopped while Chrome made the context: the caller has
  // already let the page go, so the context is closed here and not used.
  if (context.signal.aborted) {
    abandon(session.close(), hold.strays);
    throw new CollectionStoppedError(
      'Reading the page in Chrome stopped: the scan stopped',
      { cause: context.signal.reason },
    );
  }
  hold.session = session;
  const page = await session.newPage();
  const cdp = await session.newCDPSession(page);
  const issues = new Set<string>();
  // Answers to the page's own events run after the handler returns. One
  // that lands after the context closed is moot; any other failure is a
  // gap in this variant's coverage and is recorded with it.
  const settle = (action: Promise<unknown>, code: string) => {
    action.catch((error: unknown) => {
      if (!closedFirst(error)) issues.add(code);
    });
  };
  await installWebMcpObserver(cdp);
  await session.routeWebSocket('**/*', (socket) => {
    note(socket.url(), 'browser.websocket_blocked');
    settle(socket.close(), 'browser.websocket_not_closed');
  });
  const tree = await cdp.send('Page.getFrameTree');
  const policy = browserRequestPolicy(
    initialUrl,
    tree.frameTree.frame.id,
    admitDocument,
    context.urlPolicy,
  );
  // The policy can wait, to read the robots.txt of a host the page's
  // redirect reached. It throws only on a bug, which rejects unhandled and
  // ends the collector with that error.
  const answer = async (event: BrowserRequest) => {
    const denied = await policy(event);
    if (!denied) {
      settle(
        cdp.send('Fetch.continueRequest', { requestId: event.requestId }),
        'browser.request_interception_failed',
      );
      return;
    }
    note(event.request.url, denied);
    // Only the page's own document decides why the page did not load; a
    // blocked frame inside it is recorded and the page goes on.
    if (
      event.resourceType === 'Document' &&
      event.frameId === tree.frameTree.frame.id
    )
      navigationFailure.reason = denied;
    // A frame is blocked on purpose and recorded as blocked; agents read and
    // call tools in the top document, so its readings stay complete.
    if (
      denied.includes('unsupported') &&
      denied !== 'browser.frame_unsupported'
    )
      issues.add(denied);
    settle(
      cdp.send('Fetch.failRequest', {
        requestId: event.requestId,
        errorReason: 'BlockedByClient',
      }),
      'browser.request_interception_failed',
    );
  };
  cdp.on('Fetch.requestPaused', (event: BrowserRequest) => void answer(event));
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  });
  session.on('page', (popup) => {
    if (popup !== page) {
      note(null, 'browser.popup_blocked');
      settle(popup.close(), 'browser.popup_not_closed');
    }
  });
  page.on('worker', () => issues.add('browser.worker_unsupported'));
  page.on('download', (download) => {
    note(null, 'browser.download_blocked');
    settle(download.cancel(), 'browser.download_not_cancelled');
  });
  page.on('dialog', (dialog) =>
    settle(dialog.dismiss(), 'browser.dialog_not_dismissed'),
  );
  let response: Response | null;
  try {
    response = await page.goto(initialUrl, {
      waitUntil: 'domcontentloaded',
      timeout: Math.max(
        1,
        Math.min(PAGE_LOAD_TIMEOUT_MS, context.deadlineAt - Date.now()),
      ),
    });
  } catch (error) {
    // A navigation the policy refused fails in Chrome's words; the
    // collector's reason is the one that says why.
    throw navigationFailure.reason
      ? new SiteFailureError(
          navigationFailure.reason,
          'Loading the page in Chrome failed: the collector refused its navigation',
          { cause: error },
        )
      : error;
  }
  if (!response)
    throw new SiteFailureError(
      'browser.document_not_loaded',
      'Loading the page in Chrome failed: Chrome gave no response for the document',
    );
  hold.status = response.status();
  // Chrome stops on a redirect it does not follow (one with no Location,
  // or a 300 or 304) and shows that answer as the page. Playwright keeps no
  // body for a 3xx, so there is no document to read: the page is recorded
  // with its status, as the HTTP client records a 3xx it cannot follow.
  if (hold.status >= 300 && hold.status <= 399)
    throw new SiteFailureError(
      'browser.redirect_not_followed',
      'Loading the page in Chrome failed: it answered with a redirect Chrome did not follow',
    );
  if (refuseFiles && showsFile(response))
    throw new SiteFailureError(
      COLLECTION_REASON.NOT_A_PAGE,
      'Loading the page in Chrome failed: it answered with a download, not a page',
    );
  const document = await documentFacts(response, context.urlPolicy);
  await page.waitForTimeout(browserProfile.readinessMs);
  const captured = await captureStructure(cdp, context.urlPolicy);
  if (document.url !== captured.documentUrl)
    throw new SiteFailureError(
      'browser.document_identity_unsupported',
      'Reading the page in Chrome failed: the document read is not the one loaded',
    );
  const webmcp =
    mode === 'rendered' ? await readWebMcp(cdp, captured.contextId) : undefined;
  // The tree a browser agent reads, for the entry page as it renders.
  const accessibility =
    mode === 'rendered' && entry ? await captureAccessibility(cdp) : undefined;
  return {
    variant: {
      mode,
      documentUrl: safeEvidenceUrl(captured.documentUrl),
      baseUrl: safeEvidenceUrl(captured.baseUrl),
      status: document.status,
      bodySha256: document.bodySha256,
      policySha256: document.policySha256,
      structure: captured.structure,
      declarations: captured.declarations,
      reasonCodes: [...issues],
      ...(accessibility ? { accessibility } : {}),
    },
    html: captured.html,
    ...(webmcp ? { webmcp } : {}),
  };
}

/**
 * Starts Chrome on the first page and keeps it for the whole scan; each page
 * gets two fresh contexts, JavaScript off and then on.
 *
 * Hosted scans only. Chrome resolves hostnames and opens its own sockets, so
 * the URL policy reaches it only as a request filter (`browserRequestPolicy`),
 * never at connect time: the hosted collector's firewall is the wall behind
 * it. A local scan (`urlPolicy.mode === 'local'`) has no such wall, so it is
 * refused until Chrome's traffic goes through `guardedNetwork`.
 */
export function createRenderer(
  context: CollectionContext,
  chrome: {
    /** Where the pinned Chrome for Testing (`browserProfile.version`) is installed. */
    executablePath: string;
    /** playwright-core's, when the caller holds it; loaded on first use otherwise. */
    chromium?: BrowserType;
  },
): {
  render: RenderPage;
  renderDocument: RenderDocument;
  close: () => Promise<void>;
  chromeVersion: () => string | null;
} {
  if (context.urlPolicy.mode === 'local')
    throw new UnguardedConnectionError(
      'Starting Chrome failed: a local scan cannot read pages in Chrome yet, because Chrome connects without the URL policy checking each address at the socket. Scan over HTTP alone.',
    );
  let starting: ReturnType<typeof launchBrowser> | undefined;
  /** Failures of abandoned Chrome calls that neither a stop nor the site explains. */
  const strays: unknown[] = [];
  let version: string | null = null;
  const start = () =>
    (starting ??= launchBrowser({
      executablePath: chrome.executablePath,
      timeout: PAGE_LOAD_TIMEOUT_MS,
      ...(chrome.chromium ? { chromium: chrome.chromium } : {}),
    }).then((browser) => {
      version = browser.version();
      return browser;
    }));
  // Chrome that will not start, or is not the one pinned, is this
  // collector's failure: it fails the read rather than being recorded
  // against each page. Waiting for it ends when the scan stops.
  const pinned = async () => {
    if (context.signal.aborted)
      throw new CollectionStoppedError(
        'Starting Chrome stopped: the scan stopped',
        { cause: context.signal.reason },
      );
    let browser: Browser;
    try {
      browser = await untilStopped(start(), context, 'Starting Chrome');
    } catch (error) {
      if (
        error instanceof CollectionStoppedError ||
        error instanceof BrowserUnavailableError
      )
        throw error;
      // Playwright's launch timeout is named TimeoutError: left as it is, it
      // would be read as each page timing out, the site's failure.
      throw new ChromeStartError('Starting Chrome failed', { cause: error });
    }
    if (browser.version() !== browserProfile.version)
      throw new ChromeVersionError(
        `Starting Chrome failed: the collector's Chrome is ${browser.version()}, not the pinned ${browserProfile.version}`,
      );
    return browser;
  };
  const renderDocument: RenderDocument = async (url, admitDocument) => {
    try {
      const browser = await pinned();
      const result = await renderVariant(
        browser,
        'rendered',
        false,
        canonicalUrl(url, context.urlPolicy).href,
        admitDocument,
        context,
        // A capture keeps the document only: the requests the page made, and
        // which the policy refused, are a scan's evidence, not a capture's.
        () => undefined,
        false,
        { status: null, strays },
      );
      return {
        status: result.variant.status,
        finalUrl: result.variant.documentUrl,
        html: result.html,
        text: result.variant.structure.text,
      };
    } catch (error) {
      if (collectorFailure(error)) throw error;
      return { reason: browserReason(error, context) };
    }
  };
  const render: RenderPage = async (input, admitDocument) => {
    // A link the URL guard refuses (a port, credentials) is the site's, as
    // the HTTP read of it records: Chrome is not sent there, and the
    // observation says why instead of ending the collector (a
    // `https://api.example.com:8443` an OpenAPI document names).
    let initialUrl: string;
    let refused: string | null = null;
    try {
      initialUrl = canonicalUrl(input.url, context.urlPolicy).href;
    } catch (error) {
      if (!(error instanceof SiteFailureError)) throw error;
      initialUrl = safeEvidenceUrl(input.url);
      refused = error.reason;
    }
    const identity = canonicalResourceIdentity({
      url: initialUrl,
      method: 'GET',
      representation: browserProfile.id,
    });
    const payload: AgentReadinessBrowserPayload = {
      schemaVersion: 2,
      profile: browserProfile.id,
      browserVersion: null,
      representationProfile: browserProfile.representation,
      restrictions: ['frames', 'non-get'],
      webmcp: {
        state: 'incomplete',
        api: null,
        revision: null,
        reasonCode: 'browser.observation_incomplete',
      },
      tools: [],
      variants: [],
      requests: [],
      reasonCodes: [],
    };
    const note = (url: string | null, code: string) =>
      payload.requests.push({
        url:
          url && url.length <= 2048 && /^https?:/.test(url)
            ? safeEvidenceUrl(url)
            : null,
        reasonCode: code,
      });
    const ordinal = context.nextOrdinal();
    /** The status of Chrome's answer to a variant that was not read. */
    let unreadStatus: number | null = null;
    /** Both variants into the payload; why the page was not wholly read. */
    const read = async (): Promise<string | null> => {
      try {
        const browser = await pinned();
        payload.browserVersion = browser.version();
        for (const mode of ['no-javascript', 'rendered'] as const) {
          const hold: VariantHold = { status: null, strays };
          const result = await renderVariant(
            browser,
            mode,
            input.entry,
            initialUrl,
            admitDocument,
            context,
            note,
            true,
            hold,
          ).catch((error: unknown) => {
            unreadStatus = hold.status;
            throw error;
          });
          payload.variants.push(result.variant);
          if (result.webmcp) {
            const native = result.webmcp;
            const unclear =
              native.incomplete || result.variant.reasonCodes.length;
            payload.webmcp = {
              state: unclear
                ? 'incomplete'
                : native.supported
                  ? 'supported'
                  : 'unsupported',
              api: native.supported ? 'document.modelContext' : null,
              revision: native.supported ? '2026-09-09-experimental' : null,
              reasonCode: unclear
                ? 'browser.native_observation_incomplete'
                : native.supported
                  ? null
                  : 'browser.api_unsupported',
            };
            payload.tools = native.tools;
          }
        }
        return payload.variants.some(
          (v) => !v.structure.complete || v.reasonCodes.length > 0,
        )
          ? 'browser.coverage_incomplete'
          : null;
      } catch (error) {
        if (collectorFailure(error)) throw error;
        return browserReason(error, context);
      }
    };
    const reason = refused ?? (await read());
    if (reason) payload.reasonCodes.push(reason);
    const validated = agentReadinessBrowserPayloadSchema.parse(payload);
    const last = validated.variants.at(-1);
    return {
      id: captureId(context, identity, ordinal),
      attemptId: context.scanId,
      resourceId: identity,
      surfaceIds: [...new Set(input.surfaceIds)].sort(),
      requestedUrl: safeEvidenceUrl(initialUrl),
      finalUrl: last?.documentUrl ?? safeEvidenceUrl(initialUrl),
      capturedAt: new Date().toISOString(),
      kind: 'browser',
      request: { method: 'GET', headers: [], bodySha256: null },
      response: {
        status: last?.status ?? unreadStatus,
        headers: [],
        text: null,
      },
      state: reason
        ? reason.includes('unsupported') ||
          reason === COLLECTION_REASON.NOT_A_PAGE
          ? 'unsupported'
          : reason === 'browser.coverage_incomplete'
            ? 'truncated'
            : failureState(reason)
        : 'complete',
      reasonCode: reason,
      payload: validated,
    } satisfies Observation;
  };
  const closeChrome = async () => {
    if (!starting) return;
    const launch = await settledWithin(starting, BROWSER_CLOSE_TIMEOUT_MS);
    if (launch === null) {
      // Chrome is still starting after the scan: close it once it has,
      // without holding the caller, whose exit ends Chrome with it.
      abandon(
        starting.then((late) => late.close()),
        strays,
      );
      return;
    }
    // A Chrome that failed to start failed the read that started it, and
    // that read threw it: there is nothing to close.
    if (launch.status === 'rejected') return;
    const closing = launch.value.close();
    // A renderer that never yields can hold Chrome's close; the caller must
    // still finish within its grace period, so it stops waiting. Chrome is
    // its child process and ends when it exits.
    const closed = await settledWithin(closing, BROWSER_CLOSE_TIMEOUT_MS);
    if (closed === null) abandon(closing, strays);
    else if (closed.status === 'rejected' && !expectedAfterStop(closed.reason))
      strays.push(closed.reason);
  };
  return {
    render,
    renderDocument,
    close: async () => {
      await closeChrome();
      if (strays.length > 0)
        throw new AbandonedReadError(
          'Reading a page in Chrome failed after the scan stopped',
          {
            cause: strays.length === 1 ? strays[0] : new AggregateError(strays),
          },
        );
    },
    chromeVersion: () => version,
  };
}
