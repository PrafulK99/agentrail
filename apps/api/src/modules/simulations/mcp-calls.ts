import { surfaceForHost, type BrandVaultSnapshot } from '@agentrail/contracts';

import { mcpServerName, safeServerName } from './mcp-server-name.js';
import type { StoredLine } from './session-rendering.js';

/**
 * Which MCP server and tool a call named: one reading for the log's rows
 * (session rendering) and judging's steps, so a call the log files under a
 * product's MCP server is the call judging credits to it.
 */

/** An MCP server the agent's client was configured with, as its calls name it. */
export interface ConfiguredServer {
  /**
   * What starts each of its tools' names: `mcp__<server>__` as Claude Code
   * (and every client the rows write in its form) names them, or
   * `<server>_` as OpenCode names them.
   */
  readonly prefix: string;
  /** The server as every reader names it (`mcpServerName`). */
  readonly server: string;
}

/** The run's browser's MCP server, by the name every agent image gives it (`run_mcp_servers`). */
export const BROWSER_SERVER = 'playwright';

/** The discovery recorder's MCP server: ours, never a product's (`mcp-server-name.ts`). */
export const RECORDER_SERVER = 'agentrail';

/**
 * The MCP servers the agent's client says it was configured with, longest
 * name first:
 *
 * - Claude Code's init line (`mcp_servers`). It writes a tool's name as
 *   `mcp__<server>__<tool>` with any character other than a letter, digit,
 *   `_` or `-` in the server's name made `_`, so the prefix is matched in
 *   that form; a safe name (`mcpServerName`) is the same in it.
 * - OpenCode's `mcp.tools.changed`, one per server it connected, which names
 *   a tool `<server>_<tool>` (measured on a scheduled run, JobBoard
 *   website, 2026-11-21). A server's name can hold `_`, so only a server it
 *   named can split one.
 *
 * Every other client's rows already write an MCP call in Claude Code's form
 * (session rendering). An agent whose stream names no server gives none.
 * Each line's `type` is looked at once, and only those two are read further.
 */
export function configuredServersOf(
  lines: readonly Pick<StoredLine, 'event'>[],
): ConfiguredServer[] {
  const servers = lines.flatMap(({ event }): ConfiguredServer[] => {
    if (typeof event !== 'object' || event === null) return [];
    const record = event as Record<string, unknown>;
    if (record['type'] === 'system' && record['subtype'] === 'init') {
      const listed = record['mcp_servers'];
      if (!Array.isArray(listed)) return [];
      return listed.flatMap((one: unknown): ConfiguredServer[] => {
        const name = nameOf(one);
        return name === undefined
          ? []
          : [
              {
                prefix: `mcp__${name.replace(/[^A-Za-z0-9_-]/gu, '_')}__`,
                server: safeServerName(name),
              },
            ];
      });
    }
    if (record['type'] === 'mcp.tools.changed') {
      const properties = record['properties'];
      const server =
        typeof properties === 'object' && properties !== null
          ? (properties as Record<string, unknown>)['server']
          : undefined;
      return typeof server === 'string'
        ? [{ prefix: `${server}_`, server: safeServerName(server) }]
        : [];
    }
    return [];
  });
  return [...new Map(servers.map((one) => [one.prefix, one])).values()].sort(
    (one, other) => other.prefix.length - one.prefix.length,
  );
}

function nameOf(entry: unknown): string | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const name = (entry as Record<string, unknown>)['name'];
  return typeof name === 'string' ? name : undefined;
}

/**
 * An MCP call's server and tool: the configured server whose prefix is the
 * longest, since a server's name can hold underscores, even "__"; otherwise
 * (the client listed no servers) an `mcp__<server>__<tool>` name split at
 * the first "__", read through the same rule.
 */
export function mcpCallOf(
  tool: string,
  servers: readonly ConfiguredServer[],
): { readonly server: string; readonly tool: string } | undefined {
  for (const { prefix, server } of servers)
    if (tool.startsWith(prefix) && tool.length > prefix.length)
      return { server, tool: tool.slice(prefix.length) };
  const split = /^mcp__(.+?)__(.+)$/u.exec(tool);
  return split?.[1] === undefined || split[2] === undefined
    ? undefined
    : { server: safeServerName(split[1]), tool: split[2] };
}

/**
 * The workspace's MCP server a web address is on, by the name its calls
 * carry (`mcpServerName`); undefined for any other address. The run's Brand
 * Vault version says where each server is (`surfaceForHost`, the one
 * reading of a host and path against the vault's surfaces), so an agent that
 * calls a product's server with `curl` instead of an MCP client still called
 * that server (measured: a Claude Code JobBoard run, 2026-11-22, every
 * call a `curl -X POST https://mcp.gigs.example.org/mcp`).
 */
export type ProductMcpServerAt = (url: string) => string | undefined;

export function productMcpServerAt(
  snapshot: BrandVaultSnapshot,
): ProductMcpServerAt {
  return (url) => {
    const parsed = URL.parse(url);
    if (parsed === null) return undefined;
    const match = surfaceForHost(
      snapshot,
      parsed.hostname.toLowerCase(),
      parsed.pathname,
    );
    return match !== undefined &&
      match.owner.kind !== 'competitor' &&
      match.surface.kind === 'mcp_server'
      ? mcpServerName(match.surface)
      : undefined;
  };
}
