import {
  CdpClosedError,
  CdpCommandError,
  CdpConnectError,
  type CdpConnection,
  click,
  connectCdp,
  nodeOf,
  readPage,
  UnknownNodeError,
} from './cdp.ts';
import { requestText } from './http.ts';
import {
  askPersonaPage,
  type PersonaAction,
  PersonaPageError,
} from './persona-client.ts';

/**
 * What the simulated user does with its own hands (runtime LLD 7.1): when
 * the persona's answer carries an action, the driver has it performed in
 * the run's browser before it gives the agent the words. `open_link` opens
 * the link in the browser's current tab; `approve_consent` reads the page,
 * has the persona name the button that approves, and clicks it.
 *
 * Every action leaves one `argus.simulated-user` line on stdout, between the
 * agent's events, with `failed` saying why when it could not be done. The
 * API's `simulated-user/<n>.json` is the evidence; this line is the trace on
 * the agent's side. A failed action never stops the words reaching the
 * agent.
 */

/** The run has no browser, so nothing can be done in one. */
class NoBrowserError extends Error {
  override readonly name = 'NoBrowserError';
}

/** Chromium's own reason a navigation did not open the page. */
class NavigationFailedError extends Error {
  override readonly name = 'NavigationFailedError';
}

/**
 * The tab the agent is using: the first page of the CDP proxy's
 * `/json/list`, which lists the page a control command last acted on first
 * -- Playwright MCP's, or the sign-in's before the agent has driven any.
 */
async function currentTab(
  cdp: CdpConnection,
  cdpEndpoint: string,
): Promise<{ readonly sessionId: string }> {
  let listed;
  try {
    listed = await requestText(`${cdpEndpoint}/json/list`, 'GET');
  } catch (error: unknown) {
    // Only the request itself fails here: a refused or reset connection.
    if (error instanceof Error) {
      throw new CdpConnectError(
        `${cdpEndpoint}/json/list did not answer: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (listed.status !== 200) {
    throw new CdpConnectError(
      `${cdpEndpoint}/json/list answered ${String(listed.status)}`,
    );
  }
  // The CDP proxy's own answer: an array of pages.
  const [page] = JSON.parse(listed.body) as readonly { id: string }[];
  if (page === undefined) {
    throw new CdpConnectError('the browser has no tab open');
  }
  const { sessionId } = (await cdp.send('Target.attachToTarget', {
    targetId: page.id,
    flatten: true,
  })) as { sessionId: string };
  // In front, as the tab a person acts in is: a click sent to a tab behind
  // another does not land.
  await cdp.send('Page.bringToFront', {}, sessionId);
  return { sessionId };
}

/** The errors an action can meet, each kept as the line's `failed`. */
function failureOf(error: unknown): string {
  if (
    error instanceof CdpCommandError ||
    error instanceof CdpClosedError ||
    error instanceof CdpConnectError ||
    error instanceof PersonaPageError ||
    error instanceof UnknownNodeError ||
    error instanceof NoBrowserError ||
    error instanceof NavigationFailedError
  ) {
    return error.message;
  }
  throw error;
}

/**
 * Does the action and returns its line. `cdpEndpoint` is `/input/browser`'s,
 * or `undefined` for a run with no browser.
 */
export async function performAction(input: {
  readonly action: PersonaAction;
  /** The words the persona gave, which the agent is about to read. */
  readonly message: string;
  readonly cdpEndpoint: string | undefined;
  readonly personaBase: string;
}): Promise<string> {
  const { action, message, cdpEndpoint } = input;
  const what: Record<string, string> =
    action.kind === 'open_link' ? { url: action.url } : {};
  const line = (extra: Readonly<Record<string, string>>): string =>
    JSON.stringify({
      type: 'argus.simulated-user',
      action: action.kind,
      ...what,
      ...extra,
      message,
      at: new Date().toISOString(),
    });
  try {
    if (cdpEndpoint === undefined) {
      throw new NoBrowserError('the run has no browser');
    }
    const cdp = await connectCdp(cdpEndpoint);
    try {
      const { sessionId } = await currentTab(cdp, cdpEndpoint);
      if (action.kind === 'open_link') {
        const { errorText } = await cdp.send(
          'Page.navigate',
          { url: action.url },
          sessionId,
        );
        if (typeof errorText === 'string') {
          throw new NavigationFailedError(errorText);
        }
        return line({});
      }
      const page = await readPage(cdp, sessionId);
      const answer = await askPersonaPage(
        input.personaBase,
        'consent_button',
        page,
      );
      if (answer.node === null) {
        return line({ failed: 'no approval button found on the page' });
      }
      const { node, backendId } = nodeOf(page, answer.node);
      what.button = node.name;
      await click(cdp, sessionId, backendId);
      return line({});
    } finally {
      cdp.close();
    }
  } catch (error: unknown) {
    return line({ failed: failureOf(error) });
  }
}
