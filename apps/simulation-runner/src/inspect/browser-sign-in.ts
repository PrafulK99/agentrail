import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

import {
  INSPECTION_REDIRECT_URI,
  type SimulationPagePurpose,
  type SimulationPersonaPage,
  type SimulationPersonaPageAnswer,
} from '@agentrail/contracts';

import { ControlPlaneError } from '../claim/control-client.js';
import type { ContainerRuntime } from '../container/agent-container.js';
import {
  CdpClosedError,
  CdpCommandError,
  CdpConnectError,
  click,
  connectCdp,
  nextEvent,
  nodeOf,
  readPage,
  replaceText,
  UnknownNodeError,
  type CdpConnection,
  type FlatPage,
} from './cdp.js';
import {
  InspectionBrowserError,
  type SignIn,
  type SignInResult,
} from './run-inspection.js';

/**
 * A connector inspection's browser sign-in (runtime LLD 26), ported from the
 * image's `setup/sign-in.ts`: the browser image on an outside network of its
 * own, with no proxy and so no record; the persona names the login page's
 * fields, says whether the next page is signed in, and names the consent's
 * approve button. The authorization server's redirect to the loopback address
 * is caught over CDP before it is sent: nothing listens there.
 */

/** Each page's wait: long enough for a slow server, as the run's sign-in. */
const PAGE_WAIT_MS = 60_000;

/** Consent pages clicked through before the check gives up on one. */
const CONSENT_PAGES = 3;

/**
 * The browser image trusts a run's CA before it starts, and an inspection
 * has no proxy and so no run CA. This certificate's private key was destroyed
 * when it was made (2026-11-12), so trusting it lets nothing be signed.
 */
const INERT_CA = `-----BEGIN CERTIFICATE-----
MIIBvTCCAWOgAwIBAgIUKWhR3D6nhQ2soXvDLRuMmYtPaPowCgYIKoZIzj0EAwIw
MzExMC8GA1UEAwwoQXJndXMgaW5zcGVjdGlvbiBicm93c2VyIChubyBrZXkgZXhp
c3RzKTAgFw0yNjExMTMwNDM4MzhaGA8yMTI2MTAyMDA0MzgzOFowMzExMC8GA1UE
AwwoQXJndXMgaW5zcGVjdGlvbiBicm93c2VyIChubyBrZXkgZXhpc3RzKTBZMBMG
ByqGSM49AgEGCCqGSM49AwEHA0IABDEr4PTuq+s+jOoW5cn1iiIXxKE0FOiKlkFc
W3gVqUZEUQ5aCT7lZou1hyQrmfp/vKT09DQ1zCMqzF8QoY9U4jSjUzBRMB0GA1Ud
DgQWBBRUZNnMgEvnfG+XvQt8hxB5WUCKKjAfBgNVHSMEGDAWgBRUZNnMgEvnfG+X
vQt8hxB5WUCKKjAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIFUD
7wbxtDBunrU/daBZ19bNBrTzWAXQCs5xM962hIEoAiEAyj/iXbGjPlG3f6b2XgMw
MICo7qBMPTzuyTcg/rPLSXM=
-----END CERTIFICATE-----
`;

export interface BrowserSignInDependencies {
  readonly container: ContainerRuntime;
  readonly browserImage: string;
  readonly runRoot: string;
  readonly stopGraceSeconds: number;
  /** The persona's answer to a page, asked under the runner's stamp. */
  readonly persona: (
    inspectionId: string,
    page: SimulationPersonaPage,
  ) => Promise<SimulationPersonaPageAnswer>;
}

/** The browser container of an inspection's sign-in; its network adds `-outside`. */
const browserName = (inspectionId: string) => `argus-inspect-${inspectionId}`;

/** The sign-in's folder: the browser's CA, its profile and its recording. */
const signInFolder = (runRoot: string, inspectionId: string) =>
  join(runRoot, `inspection-${inspectionId}`);

/** An inspection's browser or network, by the name `browserName` gives it. */
const SWEPT_SIGN_IN = /^argus-inspect-([0-9a-f-]{36})(?:-outside)?$/u;

/**
 * Removes the folder of every sign-in whose browser or network the startup
 * sweep removed. A runner killed mid-sign-in leaves both its browser,
 * signed in, and this folder, which holds the browser's profile and the
 * recording of the sign-in; the sign-in's own cleanup never ran. Only
 * those the sweep took, which were this runner's: a second runner sharing
 * the run root keeps its live sign-ins. A folder that could not be removed
 * is returned, in the file system's words.
 */
export async function removeLeftSignIns(
  runRoot: string,
  swept: readonly string[],
): Promise<{ readonly removed: string[]; readonly problems: Error[] }> {
  const folders = new Set(
    swept.flatMap((name) => {
      const id = SWEPT_SIGN_IN.exec(name)?.[1];
      return id === undefined ? [] : [signInFolder(runRoot, id)];
    }),
  );
  const removed: string[] = [];
  const problems: Error[] = [];
  for (const folder of folders) {
    try {
      // One at a time: a startup's handful.
      await rm(folder, { recursive: true, force: true });
      removed.push(folder);
    } catch (error: unknown) {
      // A folder that is gone is not an error (`force`); what is left is a
      // disk that refused, and it is reported.
      if (!(error instanceof Error)) throw error;
      problems.push(error);
    }
  }
  return { removed, problems };
}

export function createBrowserSignIn(deps: BrowserSignInDependencies): SignIn {
  return async (request, signal) => {
    const name = browserName(request.inspectionId);
    const root = signInFolder(deps.runRoot, request.inspectionId);
    const caDir = join(root, 'ca');
    const browserDir = join(root, 'browser');
    const networks: string[] = [];
    let started = false;
    let drained: Promise<unknown> = Promise.resolve();
    let outputFailure: Error | undefined;
    let result: SignInResult;
    try {
      await mkdir(caDir, { recursive: true, mode: 0o755 });
      // Open, as a run's browser/ is: the browser writes it as the agent's user.
      await mkdir(browserDir, { recursive: true, mode: 0o777 });
      // `mkdir` applies the process umask, which strips the write bits the
      // browser's own user needs.
      await chmod(browserDir, 0o777);
      await writeFile(join(caDir, 'run-ca.pem'), INERT_CA, { mode: 0o644 });
      const image = await deps.container.ensureImage(deps.browserImage);
      if (image.kind === 'unavailable')
        throw new InspectionBrowserError(
          `pulling the browser image failed: ${image.dockerError}`,
        );
      const network = await deps.container.createOutsideNetwork(
        `${name}-outside`,
      );
      if (network.kind === 'failed')
        throw new InspectionBrowserError(
          `creating the inspection's network failed: ${network.dockerError}`,
        );
      networks.push(network.network);
      const browser = deps.container.startInspectionBrowser({
        name,
        image: deps.browserImage,
        network: network.network,
        caDir,
        browserDir,
      });
      started = true;
      // Read to the end, never kept: the browser's own output is not a record.
      drained = Promise.all([
        pipeline(browser.events, discard()),
        pipeline(browser.errors, browser.errorTail, discard()),
      ]).catch((error: unknown) => {
        // A stream fails with an Error; anything else is not ours to name.
        if (!(error instanceof Error)) throw error;
        outputFailure = error;
      });
      const up = await untilStopped(
        signal,
        Promise.race([
          browser.firstOutput.then(() => true),
          browser.finished.then(() => false),
        ]),
      );
      if (!up)
        throw new InspectionBrowserError(
          `the inspection's browser ended before CDP was up: ${browser.recentErrors()}`,
        );
      const address = await deps.container.addressOn(name, network.network);
      if (address.kind === 'failed')
        throw new InspectionBrowserError(
          `reading the browser's address failed: ${address.dockerError}`,
        );
      try {
        const cdp = await connectCdp(`http://${address.address}:9222`, signal);
        const closeOnStop = () => {
          cdp.close();
        };
        signal.addEventListener('abort', closeOnStop, { once: true });
        try {
          result = await driveSignIn(deps, cdp, request);
        } finally {
          signal.removeEventListener('abort', closeOnStop);
          cdp.close();
        }
      } catch (error: unknown) {
        // A stop closes the connection on purpose: the caller says why.
        if (
          !signal.aborted &&
          (error instanceof CdpConnectError ||
            error instanceof CdpClosedError ||
            error instanceof CdpCommandError)
        )
          throw new InspectionBrowserError(
            `driving the inspection's browser failed: ${error.message}`,
            { cause: error },
          );
        throw error;
      }
    } finally {
      if (started) {
        await deps.container.stop(name, deps.stopGraceSeconds);
        await deps.container.remove(name);
      }
      await drained;
      await deps.container.removeNetworks(networks);
      // The screen recording and screenshots show the sign-in: never kept.
      await rm(root, { recursive: true, force: true });
    }
    if (outputFailure !== undefined)
      throw new InspectionBrowserError(
        `reading the inspection's browser output failed: ${outputFailure.message}`,
        { cause: outputFailure },
      );
    return result;
  };
}

/**
 * `waited`, or a rejection once the check stops: a browser that stays alive
 * without saying it is up must not hold the check past its time limit while
 * heartbeats keep its lease. The caller reads the stop from the signal.
 */
async function untilStopped<T>(
  signal: AbortSignal,
  waited: Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let release = (): void => undefined;
  const stopped = new Promise<never>((_, failed) => {
    const onStop = () => {
      failed(
        new InspectionBrowserError(
          "the inspection stopped before its browser's CDP was up",
          { cause: signal.reason },
        ),
      );
    };
    signal.addEventListener('abort', onStop, { once: true });
    release = () => {
      signal.removeEventListener('abort', onStop);
    };
  });
  try {
    return await Promise.race([waited, stopped]);
  } finally {
    release();
  }
}

export async function driveSignIn(
  deps: Pick<BrowserSignInDependencies, 'persona'>,
  cdp: CdpConnection,
  request: Parameters<SignIn>[0],
): Promise<SignInResult> {
  const { targetId } = (await cdp.send('Target.createTarget', {
    url: 'about:blank',
  })) as { targetId: string };
  const { sessionId } = (await cdp.send('Target.attachToTarget', {
    targetId,
    flatten: true,
  })) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);

  // The redirect to the loopback address, caught before it is sent, and
  // answered with a page of our own.
  let redirected: string | undefined;
  let fulfilFailure: unknown;
  const reached = new Promise<string>((resolve) => {
    cdp.onEvent((event) => {
      if (
        event.method !== 'Fetch.requestPaused' ||
        event.sessionId !== sessionId
      )
        return;
      const { requestId, request: paused } = event.params as {
        requestId: string;
        request: { url: string };
      };
      redirected = paused.url;
      void cdp
        .send(
          'Fetch.fulfillRequest',
          {
            requestId,
            responseCode: 200,
            body: Buffer.from('Signed in.').toString('base64'),
          },
          sessionId,
        )
        .catch((error: unknown) => {
          // The browser is closing, or the request already went: either way
          // the redirect is what the check needed, and it is kept. Anything
          // else is a fault, kept for the sign-in's own ending.
          if (
            error instanceof CdpClosedError ||
            error instanceof CdpCommandError
          )
            return;
          fulfilFailure = error;
        });
      resolve(paused.url);
    });
  });
  await cdp.send(
    'Fetch.enable',
    {
      patterns: [
        { urlPattern: `${INSPECTION_REDIRECT_URI}*`, requestStage: 'Request' },
      ],
    },
    sessionId,
  );

  /** The next page, or the redirect, whichever comes first. */
  const next = () =>
    Promise.race([
      nextEvent(
        cdp,
        ['Page.loadEventFired', 'Page.navigatedWithinDocument'],
        sessionId,
        { withinMs: PAGE_WAIT_MS },
      ),
      reached,
    ]);
  const done = (): SignInResult | null => {
    if (fulfilFailure !== undefined)
      throw new InspectionBrowserError(
        'answering the redirect in the inspection’s browser failed',
        { cause: fulfilFailure },
      );
    return redirected === undefined
      ? null
      : { kind: 'redirected', url: redirected };
  };
  const ask = async (
    purpose: SimulationPagePurpose,
    page: FlatPage,
  ): Promise<SimulationPersonaPageAnswer> =>
    deps.persona(request.inspectionId, {
      purpose,
      page: { url: page.url, nodes: [...page.nodes] },
    });

  const opened = next();
  await cdp.send(
    'Page.navigate',
    { url: request.authorizationUrl.toString() },
    sessionId,
  );
  await opened;
  const early = done();
  if (early) return early;

  const loginPage = await readPage(cdp, sessionId);
  const fields = await ours(() => ask('login_fields', loginPage));
  if (!('login' in fields))
    throw new InspectionBrowserError(
      'the persona answered the login page without naming its fields',
    );
  const [login, password, submit] = await ours(() =>
    Promise.resolve(
      [fields.login, fields.password, fields.submit].map(
        (n) => nodeOf(loginPage, n).backendId,
      ),
    ),
  );
  if (login === undefined || password === undefined || submit === undefined)
    throw new InspectionBrowserError('the persona named too few login fields');
  await replaceText(cdp, sessionId, login, request.login);
  await replaceText(cdp, sessionId, password, request.password);
  const submitted = next();
  await click(cdp, sessionId, submit);
  await submitted;
  const afterLogin = done();
  if (afterLogin) return afterLogin;

  const page = await readPage(cdp, sessionId);
  const ended = afterSignedIn(await ours(() => ask('signed_in', page)));
  if (ended) return ended;

  // The persona names the approve button on each consent page; one that
  // still has not sent the browser back after this many is no consent.
  for (let consent = 0; consent < CONSENT_PAGES; consent += 1) {
    const consentPage = await readPage(cdp, sessionId);
    const answer = await ours(() => ask('consent_button', consentPage));
    // A page that auto-redirects to the callback while the persona is
    // answering has already finished the sign-in; return the caught redirect
    // before treating `null` as missing consent or clicking a stale node.
    const beforeClick = done();
    if (beforeClick) return beforeClick;
    if (!('node' in answer))
      throw new InspectionBrowserError(
        'the persona answered the consent page without naming a button',
      );
    if (answer.node === null) return { kind: 'consent_not_found' };
    const button = await ours(() =>
      Promise.resolve(nodeOf(consentPage, answer.node).backendId),
    );
    const clicked = next();
    await click(cdp, sessionId, button);
    await clicked;
    const after = done();
    if (after) return after;
  }
  return { kind: 'consent_not_found' };
}

/**
 * How the persona's answer on the page after signing in ends the sign-in,
 * or `undefined` when it is signed in and the consent comes next. A page
 * still signed out is a failed sign-in: going on would look for a consent
 * button on the login page.
 */
export function afterSignedIn(
  answer: SimulationPersonaPageAnswer,
): SignInResult | undefined {
  if (!('state' in answer))
    throw new InspectionBrowserError(
      'the persona answered the signed-in question without a state',
    );
  if (answer.state === 'second_factor') return { kind: 'second_factor' };
  if (answer.state === 'error')
    return {
      kind: 'sign_in_failed',
      reason: 'the page after signing in is an error',
    };
  if (answer.state === 'signed_out')
    return {
      kind: 'sign_in_failed',
      reason: 'the page after signing in is still signed out',
    };
  return undefined;
}

/**
 * A persona step: the persona that could not answer, or named a node the
 * page does not have, is our failure, never the customer's sign-in, so it
 * ends the check as ours and is reported.
 */
async function ours<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error: unknown) {
    if (error instanceof ControlPlaneError || error instanceof UnknownNodeError)
      throw new InspectionBrowserError(
        `the persona could not read the sign-in page: ${error.message}`,
        { cause: error },
      );
    throw error;
  }
}

function discard(): Writable {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}
