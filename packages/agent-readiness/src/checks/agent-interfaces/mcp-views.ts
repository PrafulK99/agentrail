import type { Observation } from '@agentrail/readiness-contracts';
import { parse, type DefaultTreeAdapterMap } from 'parse5';

import { metadata, object } from '../api-auth/metadata.js';

type Node = DefaultTreeAdapterMap['node'];
type Json = Record<string, unknown>;

/**
 * What the MCP exchange recorded beside a server's listings: each listed
 * resource read once (`resources/read`), and the one request sent without
 * the `uri` it requires, to see how the server answers a bad request.
 */
export interface McpRead {
  readonly uri: string;
  readonly reasonCode: string | null;
  readonly result: Json | null;
}
export interface McpMalformed {
  readonly status: number | null;
  readonly reasonCode: string | null;
  readonly error: Json | null;
}

function mcpPayload(o: Observation): Json | null {
  return object(o.payload) && object(o.payload.mcp) ? o.payload.mcp : null;
}

/** The resource reads recorded for a server, or null when none were made. */
export function mcpReads(o: Observation): McpRead[] | null {
  const reads = mcpPayload(o)?.reads;
  if (!Array.isArray(reads)) return null;
  return reads.flatMap((r): McpRead[] =>
    object(r) && typeof r.uri === 'string'
      ? [
          {
            uri: r.uri,
            reasonCode: typeof r.reasonCode === 'string' ? r.reasonCode : null,
            result: object(r.result) ? r.result : null,
          },
        ]
      : [],
  );
}

/** How the server answered the bad request, or null when none was sent. */
export function mcpMalformed(o: Observation): McpMalformed | null {
  const m = mcpPayload(o)?.malformed;
  if (!object(m)) return null;
  return {
    status: typeof m.status === 'number' ? m.status : null,
    reasonCode: typeof m.reasonCode === 'string' ? m.reasonCode : null,
    error: object(m.error) ? m.error : null,
  };
}

/** The resources a server listed, as listed. */
export function listedResources(o: Observation): Json[] {
  const results = mcpPayload(o)?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((r): Json[] =>
    object(r) &&
    r.method === 'resources/list' &&
    object(r.result) &&
    Array.isArray(r.result.resources)
      ? r.result.resources.filter(object)
      : [],
  );
}

/** The contents a resource read returned. */
export function readContents(read: McpRead): Json[] {
  return Array.isArray(read.result?.contents)
    ? read.result.contents.filter(object)
    : [];
}

/** What a view's HTML says about itself. */
export interface ViewFacts {
  readonly doctype: boolean;
  /** A `<meta name="color-scheme">` whose content names `dark`. */
  readonly darkMode: boolean;
  /** A password field: a login form. */
  readonly passwordField: boolean;
  /** Where the view loads from, by `<base href>` or `<meta http-equiv="refresh">`. */
  readonly external: string | null;
}

function attribute(node: Node, name: string): string | null {
  return 'attrs' in node
    ? (node.attrs.find((a) => a.name === name)?.value ?? null)
    : null;
}

/** What an MCP App view's HTML declares, read with the HTML parser. */
export function viewFacts(html: string): ViewFacts {
  const document = parse(html);
  let darkMode = false,
    passwordField = false,
    external: string | null = null;
  const pending: Node[] = [...document.childNodes];
  while (pending.length) {
    const node = pending.pop();
    if (!node) break;
    if ('tagName' in node) {
      const tag = node.tagName;
      if (
        tag === 'meta' &&
        attribute(node, 'name')?.toLowerCase() === 'color-scheme' &&
        /\bdark\b/i.test(attribute(node, 'content') ?? '')
      )
        darkMode = true;
      if (
        tag === 'input' &&
        attribute(node, 'type')?.toLowerCase() === 'password'
      )
        passwordField = true;
      // <base href> only resolves relative links; the view stays inline.
      const refresh =
        tag === 'meta' &&
        attribute(node, 'http-equiv')?.toLowerCase() === 'refresh'
          ? /url\s*=\s*['"]?([^'";\s]+)/i.exec(attribute(node, 'content') ?? '')
          : null;
      if (refresh?.[1] && /^https?:\/\//i.test(refresh[1]))
        external ??= refresh[1];
    }
    if ('childNodes' in node) pending.push(...node.childNodes);
    if ('content' in node) pending.push(...node.content.childNodes);
  }
  return {
    doctype: document.childNodes.some((n) => n.nodeName === '#documentType'),
    darkMode,
    passwordField,
    external:
      external && URL.canParse(external) ? new URL(external).href : null,
  };
}

/** One MCP App view: a `ui://` resource and what reading it returned. */
export interface McpView {
  readonly server: Observation;
  readonly uri: string;
  /** Its resources/list entry; `{ uri }` for a view only a tool names. */
  readonly listed: Json;
  readonly read: McpRead | null;
}

/** The view a tool renders (MCP Apps `_meta.ui.resourceUri`), as named. */
export function toolViewUri(tool: Json): string | null {
  const meta = object(tool._meta) ? tool._meta : {};
  const uri = object(meta.ui) ? meta.ui.resourceUri : meta['ui/resourceUri'];
  return typeof uri === 'string' ? uri : null;
}

/** The tools a server listed. */
export function listedTools(o: Observation): Json[] {
  const results = mcpPayload(o)?.results;
  if (!Array.isArray(results)) return [];
  return results.flatMap((r): Json[] =>
    object(r) &&
    r.method === 'tools/list' &&
    object(r.result) &&
    Array.isArray(r.result.tools)
      ? r.result.tools.filter(object)
      : [],
  );
}

/**
 * Every MCP App view the scan's MCP servers offer, with its read: each
 * `ui://` resource listed, and each `ui://` view a tool names that the
 * listing leaves out (MCP Apps lets a server omit UI-only resources there).
 */
export function mcpViews(observations: readonly Observation[]): McpView[] {
  const seen = new Set<string>();
  const views: McpView[] = [];
  for (const o of observations) {
    if (metadata(o)?.operation !== 'mcp.runtime') continue;
    const reads = mcpReads(o) ?? [];
    const candidates: Json[] = [
      ...listedResources(o),
      ...listedTools(o).flatMap((t) => {
        const uri = toolViewUri(t);
        return uri ? [{ uri }] : [];
      }),
    ];
    for (const listed of candidates) {
      if (typeof listed.uri !== 'string' || !listed.uri.startsWith('ui://'))
        continue;
      const key = `${o.requestedUrl} ${listed.uri}`;
      if (seen.has(key)) continue;
      seen.add(key);
      views.push({
        server: o,
        uri: listed.uri,
        listed,
        read: reads.find((r) => r.uri === listed.uri) ?? null,
      });
    }
  }
  return views;
}

/** The HTML a view's read returned: its text contents, joined. */
export function viewHtml(read: McpRead): string | null {
  const texts = readContents(read).flatMap((c) =>
    typeof c.text === 'string' ? [c.text] : [],
  );
  return texts.length ? texts.join('\n') : null;
}

/** Where each view that loads from elsewhere loads from. */
export function externalViews(observations: readonly Observation[]): string[] {
  return [
    ...new Set(
      mcpViews(observations).flatMap((v) => {
        const html = v.read ? viewHtml(v.read) : null;
        const external = html ? viewFacts(html).external : null;
        return external ? [external] : [];
      }),
    ),
  ];
}
