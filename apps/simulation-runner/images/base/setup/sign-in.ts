/**
 * The test account's sign-in (runtime LLD 5.4, step 3), for
 * `argus-setup prepare`: over CDP to the run's browser, with the persona
 * naming the login page's fields and saying whether the next page is signed
 * in. `judgeSignedIn` asks only the last question, of a page a restored
 * state opened (runtime-and-capture LLD A-D3). Node runs it as it is: it
 * imports no package.
 */

import {
  type CdpConnection,
  click,
  connectCdp,
  nextEvent,
  nodeOf,
  readPage,
  replaceText,
} from '../driver/cdp.ts';
import { askPersonaPage, PersonaPageError } from '../driver/persona-client.ts';

/**
 * How long each page is waited for -- the login page, then the page after
 * the submit -- so a sign-in that never moves on cannot hold the run: long
 * enough for a slow server.
 */
const PAGE_WAIT_MS = 60_000;

/**
 * The exit codes of `argus-setup prepare` a sign-in or a restored state
 * decides; the full list is in argus-setup.ts.
 */
export const SIGN_IN_FAILED = 4;
export const SAVED_SIGN_IN_STALE = 5;

/**
 * What the persona says a page shows: the working product signed in, a
 * sign-in or session-expired page, a second factor asked, or an account,
 * organization or app error.
 */
export type SignedInState =
  'signed_in' | 'signed_out' | 'second_factor' | 'error';

/** How the sign-in ended, for the record and the exit code. */
export interface SignInResult {
  readonly state: SignedInState;
  /** The page the persona judged, or the one that never loaded. */
  readonly url: string;
  /** Why it ended `error` without the persona being asked. */
  readonly reason?: string;
}

/**
 * Opens the sign-in page in a new tab, has the persona name the login, the
 * password and the submit, types and clicks, waits for the next page, and
 * has the persona say what that page is.
 */
export async function signIn(input: {
  readonly cdpEndpoint: string;
  readonly personaBaseUrl: string;
  readonly url: string;
  readonly login: string;
  readonly password: string;
}): Promise<SignInResult> {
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
    const opened = nextEvent(cdp, ['Page.loadEventFired'], sessionId, {
      withinMs: PAGE_WAIT_MS,
    });
    await cdp.send('Page.navigate', { url: input.url }, sessionId);
    // A login page that never loads cannot be signed in to: exit 4.
    if ((await opened) === undefined) {
      return {
        state: 'error',
        url: input.url,
        reason: 'the sign-in page did not load',
      };
    }

    const loginPage = await readPage(cdp, sessionId);
    const fields = await askPersonaPage(
      input.personaBaseUrl,
      'login_fields',
      loginPage,
    );
    const login = nodeOf(loginPage, fields.login).backendId;
    const password = nodeOf(loginPage, fields.password).backendId;
    const submit = nodeOf(loginPage, fields.submit).backendId;

    await replaceText(cdp, sessionId, login, input.login);
    await replaceText(cdp, sessionId, password, input.password);
    // The next page: a load, or a single-page app's own route change. A page
    // that shows its error in place never moves on, so after
    // PAGE_WAIT_MS the persona is asked about the page as it is: an
    // inline "incorrect password" is then `error`, exit 4.
    const submitted = nextEvent(
      cdp,
      ['Page.loadEventFired', 'Page.navigatedWithinDocument'],
      sessionId,
      { withinMs: PAGE_WAIT_MS },
    );
    await click(cdp, sessionId, submit);
    await submitted;

    return await askSignedIn(cdp, sessionId, input.personaBaseUrl);
  } finally {
    cdp.close();
  }
}

/** The persona's answer on the page the tab shows: what it is, and where. */
async function askSignedIn(
  cdp: CdpConnection,
  sessionId: string,
  personaBaseUrl: string,
): Promise<SignInResult> {
  const page = await readPage(cdp, sessionId);
  const answered = await askPersonaPage(personaBaseUrl, 'signed_in', page);
  const { state } = answered;
  if (
    state !== 'signed_in' &&
    state !== 'signed_out' &&
    state !== 'second_factor' &&
    state !== 'error'
  ) {
    throw new PersonaPageError(
      `the persona named no sign-in state: ${JSON.stringify(answered)}`,
    );
  }
  return { state, url: page.url };
}

/**
 * Whether the page a restored state opened in `targetId` is signed in, by
 * the same question the sign-in asks after it submits. Nothing is typed or
 * clicked.
 */
export async function judgeSignedIn(input: {
  readonly cdpEndpoint: string;
  readonly personaBaseUrl: string;
  readonly targetId: string;
}): Promise<SignInResult> {
  const cdp = await connectCdp(input.cdpEndpoint);
  try {
    const { sessionId } = (await cdp.send('Target.attachToTarget', {
      targetId: input.targetId,
      flatten: true,
    })) as { sessionId: string };
    return await askSignedIn(cdp, sessionId, input.personaBaseUrl);
  } finally {
    cdp.close();
  }
}

/** What a restored state's judged page means for the run. */
export type RestoredOutcome =
  | { readonly recorded: 'signed_in' }
  | {
      readonly recorded: 'stale' | 'second_factor' | 'error';
      readonly exit: typeof SIGN_IN_FAILED | typeof SAVED_SIGN_IN_STALE;
      /** For stderr: the state and the page, never a cookie or a login. */
      readonly diagnostic: string;
    };

/**
 * Origin and path only, so query parameters or fragments (such as OAuth
 * `code` or `state`) never reach stderr, logs or Sentry.
 */
export function diagnosticUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch (error: unknown) {
    if (error instanceof TypeError) return raw;
    throw error;
  }
}

/**
 * Only a sign-in or session-expired page says the saved sign-in is gone:
 * exit 5, and the runner clears it and has it renewed. A second factor or an
 * account, organization or app error is a sign-in that could not finish:
 * exit 4, nothing is cleared, because a renewal lands on the same page. An
 * "Organization unavailable" page judged stale looped five renewals in six
 * minutes in prod.
 */
export function restoredOutcome(judged: SignInResult): RestoredOutcome {
  if (judged.state === 'signed_in') return { recorded: 'signed_in' };
  const diagnostic = `restore_state: ${judged.state} on ${diagnosticUrl(judged.url)}\n`;
  if (judged.state === 'signed_out') {
    return { recorded: 'stale', exit: SAVED_SIGN_IN_STALE, diagnostic };
  }
  return { recorded: judged.state, exit: SIGN_IN_FAILED, diagnostic };
}
