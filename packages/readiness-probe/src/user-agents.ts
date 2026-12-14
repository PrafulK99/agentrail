import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { browserProfile } from './browser/profile.js';

/**
 * Who a scan says it is. Two sets:
 *
 * - **Honest** (the default): every request names this probe,
 *   `Agentrail-Readiness/<version>`, with a link to what it does. It tests
 *   the standards and agent surfaces a site publishes; it never asks as an
 *   AI agent, so the checks that judge how a site treats named agents
 *   (bot-detection, agent-crawler-reachability, agent-ua-markdown) have no
 *   read to judge and leave the score.
 * - **Emulated agents** (opt-in, and the hosted collector's): pages, plain
 *   and in Chrome, are read as a normal browser, as the scoring model
 *   reads them ("no crawler User-Agent"), so a site that answers agents with
 *   Markdown still shows its HTML to the checks that read HTML. The robots.txt
 *   rules it obeys are ChatGPT-User's, a real agent that fetches a page
 *   because a person asked. The metadata files agents read, the probes and
 *   the MCP handshake go out as ChatGPT-User, and the agent checks ask the
 *   entry page again as ChatGPT-User and the agents below. Each agent string
 *   is copied from its company's published page, cited beside it.
 */
export interface UserAgentPolicy {
  /** Whether the entry page and docs root are asked again as each AI agent. */
  readonly emulateAgents: boolean;
  /** Sent on pages, plain and in Chrome. */
  readonly page: string;
  /** Sent on robots.txt, the files agents read, the probes and MCP. */
  readonly scan: string;
  /** The robots.txt group the scan obeys, and the MCP client it names. */
  readonly agent: { readonly name: string; readonly version: string };
  /** The User-Agents the agent checks ask the entry page and docs root as. */
  readonly agentReads: readonly string[];
}

/** The robots.txt group the scan obeys as ChatGPT-User, and the MCP client it names. */
export const SCAN_AGENT = { name: 'ChatGPT-User', version: '1.0' } as const;

/** https://developers.openai.com/api/docs/bots (ChatGPT-User), read 2026-10-11. */
export const SCAN_USER_AGENT =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot';

/**
 * Chrome's own User-Agent on Linux in its reduced form
 * (https://www.chromium.org/updates/ua-reduction/, read 2026-11-15), for the
 * pinned Chrome: the major version, the rest zeroes.
 */
export const BROWSER_USER_AGENT = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browserProfile.version.slice(0, browserProfile.version.indexOf('.'))}.0.0.0 Safari/537.36`;

/**
 * The agents the method asks the homepage (and the docs root) as, beside
 * ChatGPT-User: OAI-SearchBot, Claude-User and PerplexityBot for whether
 * agents get in, Claude-User and Perplexity-User for whether an agent is
 * served Markdown.
 */
export const AGENT_USER_AGENTS = {
  /**
   * https://developers.openai.com/api/docs/bots (OAI-SearchBot), read
   * 2026-11-19: the page's fetch string (the one without `robots.txt;`).
   */
  'OAI-SearchBot':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot',
  /**
   * https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler,
   * read 2026-11-19: Anthropic publishes the name only, not a full string.
   */
  'Claude-User': 'Claude-User',
  /** https://docs.perplexity.ai/guides/bots (PerplexityBot), read 2026-11-19. */
  PerplexityBot:
    'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
  /** https://docs.perplexity.ai/guides/bots (Perplexity-User), read 2026-11-19. */
  'Perplexity-User':
    'Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)',
} as const;

export type AgentName = keyof typeof AGENT_USER_AGENTS;

/** Asking as the agents: what the hosted collector sends, and `--emulate-agents`. */
export const emulatedUserAgents: UserAgentPolicy = Object.freeze({
  emulateAgents: true,
  page: BROWSER_USER_AGENT,
  scan: SCAN_USER_AGENT,
  agent: SCAN_AGENT,
  agentReads: [SCAN_USER_AGENT, ...Object.values(AGENT_USER_AGENTS)],
});

/** The product token the honest set names, and obeys robots.txt as. */
export const HONEST_AGENT_NAME = 'Agentrail-Readiness';

/** This package's version, as its package.json gives it (`dist/` and `src/` sit beside it). */
export const PROBE_VERSION = z
  .object({ version: z.string().min(1) })
  .parse(
    JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ),
  ).version;

/** Naming the probe on every request: the default. */
export function honestUserAgents(
  version: string = PROBE_VERSION,
): UserAgentPolicy {
  const userAgent = `${HONEST_AGENT_NAME}/${version} (+https://www.agentrail.co/docs/guides/agent-readiness)`;
  return Object.freeze({
    emulateAgents: false,
    page: userAgent,
    scan: userAgent,
    agent: Object.freeze({ name: HONEST_AGENT_NAME, version }),
    agentReads: [],
  });
}
