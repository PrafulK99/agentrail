import { agentOfUserAgent } from './agent-names.js';
import { MAX_USER_AGENT } from './user-agent-tokens.js';

/**
 * Crawlers that say what they are in their user agent but are not on the
 * list (`known-agents.ts`): SEO and site-audit bots, small indexes, company
 * caches (`AhrefsBot`, `SemrushBot`, `Barkrowler`, `ibou-search`, seen in
 * live traffic 2026-11). The list names what it knows with a cited token; this
 * reads only the crawler's own word, so a reader that has the list asks it
 * first.
 */

const BROWSER_SHAPED = /^Mozilla\//u;

/**
 * A crawler that writes a browser's user agent and names itself in it.
 * `isbot` is read only for these: it calls every program that is not a
 * browser a bot, so it would class each MCP client and HTTP library alike.
 */
export function crawlerPosingAsBrowser(
  userAgent: string | null,
  isbot: (text: string) => boolean,
): boolean {
  return (
    userAgent !== null && BROWSER_SHAPED.test(userAgent) && isbot(userAgent)
  );
}

/**
 * Browsers an agent drives, which `isbot` calls bots: headless and
 * automation browsers, and an app's own window (Cursor's, an Electron app,
 * whose `Cursor/` token `isbot` reads as Cursor's agent). A page opened in one
 * says nothing of who drove it.
 */
const DRIVEN_BROWSER =
  /headless|playwright|puppeteer|selenium|webdriver|electron\//iu;

/**
 * A fetch an agent makes for its task, which names where it came from as a
 * crawler does: the reference MCP fetch server's
 * `ModelContextProtocol/1.0 (User-Specified; +https://github.com/modelcontextprotocol/servers)`,
 * or `(Autonomous; …)` when the model chose the page. A person asked for it,
 * or their agent did: no crawler, and not one to hide.
 */
const AGENT_FETCH = /^ModelContextProtocol\//iu;

/** The crawler's convention for its contact page: `(+https://example.com/bot)`. */
const CONTACT = /\+https?:\/\//u;

/** A product name that calls itself a crawler: `ExampleBot`, `site-crawler`, `Baiduspider`. */
const CRAWLER_WORD = /(?:bot|crawler|spider)$/iu;

/** A name as a crawler writes its own: a letter, then letters, digits, `.`, `_` or `-`. */
const CLEAN_NAME = /^[a-z][\w.-]*$/iu;

/** The name in `(compatible; Name/1.0; …)`, up to its `/`, `;` or `)`. */
const COMPATIBLE = /compatible;\s*([^\s;()/]+)(?=[/;)])/iu;

/** The first product token's name, before its `/`: `ccrawl` in `ccrawl/1.0 (…)`. */
function firstProductName(userAgent: string): string {
  const [word = ''] = userAgent.split(/[\s;,()]/u, 1);
  const slash = word.indexOf('/');
  return slash === -1 ? word : word.slice(0, slash);
}

/**
 * The name a crawler gives itself: the one in `(compatible; Name/1.0; …)`,
 * else, where its user agent is not a browser's, its first product token's.
 * Null where that is no clean name or is longer than a client's own name may
 * be: a browser's first token is `Mozilla`, which names no one.
 */
function ownName(
  userAgent: string,
  browserShaped: boolean,
  maxNameLength: number,
): string | null {
  const written =
    COMPATIBLE.exec(userAgent)?.[1] ??
    (browserShaped ? null : firstProductName(userAgent));
  return written !== null &&
    written.length <= maxNameLength &&
    CLEAN_NAME.test(written)
    ? written
    : null;
}

/**
 * A crawler a user agent declares that the list does not name, with the
 * name it gives itself; null where it declares none. One that writes a
 * browser's user agent declares itself by what `isbot` reads in it; any
 * other by its contact URL (`+https://…`) or a product name that ends in
 * bot, crawler or spider. Never a browser an agent drives, and never what
 * the list names, whatever its kind: the list wins, so a fetcher, a CLI or a
 * library (`Claude-User`, `curl`, `node`) is never read here; nor the MCP
 * fetch server, which fetches for an agent's task. One past 1,024
 * characters names nothing, as it names nothing on the list.
 */
export function declaredCrawlerOf(
  userAgent: string | null,
  isbot: (text: string) => boolean,
  maxNameLength: number,
): { readonly name: string | null } | null {
  if (
    userAgent === null ||
    userAgent.length > MAX_USER_AGENT ||
    DRIVEN_BROWSER.test(userAgent) ||
    AGENT_FETCH.test(userAgent) ||
    agentOfUserAgent(userAgent) !== null
  )
    return null;
  const browserShaped = BROWSER_SHAPED.test(userAgent);
  const declares = browserShaped
    ? crawlerPosingAsBrowser(userAgent, isbot)
    : CONTACT.test(userAgent) || CRAWLER_WORD.test(firstProductName(userAgent));
  return declares
    ? { name: ownName(userAgent, browserShaped, maxNameLength) }
    : null;
}
