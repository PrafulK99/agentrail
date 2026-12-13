import type {
  AgentToolClientClass,
  AgentToolSurface,
} from '@agentrail/contracts';

import { agentNamed, agentOfUserAgent } from '../../domain/agent-names.js';
import { crawlerPosingAsBrowser } from '../../domain/declared-crawler.js';

/**
 * Bumped whenever a list below or the shared list of names
 * (`domain/known-agents.ts`) changes. Rows keep the version that classed
 * them, and `agent-tool-calls reclassify` classes older rows again.
 */
export const CLASSIFIER_VERSION = 10;

/**
 * Agentrail's own checks of a customer's server: never a customer's agent,
 * and left out of the numbers by default.
 */
const INTERNAL = [/agentrail-postdeploy-check/iu, /^agentrail signup check$/iu];

/**
 * Programs that probe MCP servers to survey them: what the prod traffic of
 * 2026-11 named itself (`internet-census-mcp-scanner`,
 * `mcp-fingerprint-probe`, the `mcp-discovery-` and `mcp-ad-` survey programs,
 * academic research crawlers, `zgrab`…). `isbot` covers the long tail of
 * crawlers that write a browser's user agent and say they are one.
 */
const SCANNERS = [
  /\bscan(?:ner)?\b|-scan\b|scan\//iu,
  /\bprobe\b|-probe\b/iu,
  /census/iu,
  /^mcp-(?:discovery|ad)-/iu,
  /academic research/iu,
  /zgrab/iu,
  /infrawatch/iu,
];

export interface ClientClassification {
  readonly clientClass: AgentToolClientClass;
  /** The agent the client is, where its name or user agent says. */
  readonly harness: string | null;
}

export interface CliClassification {
  readonly name: string;
  readonly version: string | null;
}

function matches(patterns: readonly RegExp[], text: string | null): boolean {
  return text !== null && patterns.some((pattern) => pattern.test(text));
}

/**
 * The CLI a user agent names, with its version, or null: from the shared
 * list, where a plain HTTP client (curl, Wget, HTTPie) and an agent's own
 * harness (Claude Code, Codex) are no CLI of the product they call. A request
 * one of them sends to an API is an API request, which no tab counts, as a
 * Python or Node HTTP library's is, and one sent to an MCP server is an
 * agent's.
 */
export function cliOf(userAgent: string | null): CliClassification | null {
  const named = agentOfUserAgent(userAgent, ['cli']);
  return named === null
    ? null
    : { name: named.agent.name, version: named.version };
}

/**
 * Who a call came from, by what the client called itself (its MCP
 * `clientInfo` name) and its user agent. Our own checks first, then a known
 * agent, which no scanner rule may overrule (crawler lists name AI agents'
 * fetchers too), unless the list types it a crawler, which surveys a server
 * and does nobody's task; then scanners, then CLIs. Anything else that calls
 * an agent surface is an agent nobody has named, curl included.
 *
 * A WebMCP tool runs in a page an agent drives, and agents drive headless
 * browsers (HeadlessChrome, Playwright), which `isbot` calls crawlers: on
 * that surface a browser's user agent says nothing of who is driving it.
 */
export function classifyClient(
  clientName: string | null,
  userAgent: string | null,
  surface: AgentToolSurface,
): ClientClassification {
  if (matches(INTERNAL, clientName) || matches(INTERNAL, userAgent))
    return { clientClass: 'internal', harness: null };
  const named = agentNamed(clientName, userAgent);
  if (named?.agent.type === 'crawler')
    return { clientClass: 'scanner', harness: null };
  if (named !== null)
    return { clientClass: 'agent', harness: named.agent.name };
  if (matches(SCANNERS, clientName) || matches(SCANNERS, userAgent))
    return { clientClass: 'scanner', harness: null };
  if (cliOf(userAgent) !== null) return { clientClass: 'cli', harness: null };
  if (surface !== 'webmcp' && crawlerPosingAsBrowser(userAgent))
    return { clientClass: 'scanner', harness: null };
  return { clientClass: 'agent', harness: null };
}
