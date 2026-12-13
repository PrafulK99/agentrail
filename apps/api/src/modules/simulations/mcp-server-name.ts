import type { SnapshotSurface } from '@agentrail/contracts';

/**
 * The name an MCP server goes by, wherever one is needed: the key of the
 * agent's MCP configuration, the server in each `mcp__<name>__<tool>` call
 * the record reads back, the one a report names, and the one every reader
 * of a record compares a call against.
 *
 * Lowercase letters, digits and single underscores only, never "__": an
 * agent's client rewrites any other character in a tool name (Claude Code
 * makes "https://mcp.acmebot.example/mcp" into "https___mcp_acmebot_example_mcp")
 * and splits server from tool at "__", so a name outside that set comes back
 * as something else, and one holding "__" splits in the wrong place (the
 * AcmeBot record, checkpoint 5, 2026-11-21). From the `server_name` fact when
 * the vault has one ("Mailer MCP" is "mailer_mcp"), otherwise from the
 * server's host ("https://mcp.acmebot.example/mcp" is "acmebot"), or, for a
 * local server, its command line. Empty when nothing is left, which the
 * configuration refuses by name.
 */
export function mcpServerName(surface: SnapshotSurface): string {
  const [named] = surface.facts.server_name ?? [];
  return productServerName(named?.value.name ?? surface.key);
}

/**
 * `mcpServerName` of a product server named by this text: the safe name,
 * and `_mcp` after one our own servers take. For a name stored before
 * servers were named safely (a workflow step's server), which is always a
 * product's; a record's own init line also lists ours, so it reads names
 * with `safeServerName`.
 */
export function productServerName(text: string): string {
  const name = safeServerName(text);
  return RESERVED.has(name) ? `${name}_mcp` : name;
}

/**
 * The names our own servers take in the agent's configuration: the
 * browser's (`playwright`) and the discovery recorder's (`agentrail`). One
 * of a product's servers by the same name would collide with ours: the
 * recorder adds its own after the product's and replaces it, the scenario
 * runner adds the browser first and lets the product's replace it, and
 * either way a call reads as the other's. Agentrail's own server, at
 * mcp.agentrail.co, would be named `agentrail` by its host. A product server
 * named so takes `_mcp` after it (parent's decision, 2026-11-21).
 */
const RESERVED = new Set(['agentrail', 'playwright']);

/**
 * `mcpServerName` of a server named by this text: a URL by its host's own
 * name, anything else with every run of other characters made one
 * underscore. A safe name is its own: so a record made when the agent's
 * configuration still used the vault's own name for a server (its URL, or
 * "Mailer MCP") reads back the same name a new one does.
 */
export function safeServerName(text: string): string {
  return safeName(hostNameOf(text) ?? text);
}

/**
 * A web address's host by its own name: without a leading "mcp." or "www."
 * and without its top-level label, so "mcp.acmebot.example" is "acmebot";
 * an IPv4 address whole. Undefined for any other text: a local server's
 * command line, or a name such as "Acme: Payments", which `URL` would
 * also parse, with no host.
 */
function hostNameOf(text: string): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, hostname } = new URL(text);
  if (protocol !== 'http:' && protocol !== 'https:') return undefined;
  if (hostname.startsWith('[') || /^[\d.]+$/u.test(hostname)) return hostname;
  const labels = hostname.split('.');
  while (labels.length > 2 && ['mcp', 'www'].includes(labels[0] ?? ''))
    labels.shift();
  if (labels.length > 1) labels.pop();
  return labels.join('.');
}

function safeName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '');
}
