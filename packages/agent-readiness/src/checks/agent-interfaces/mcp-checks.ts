import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import { catalogById, type CatalogId } from '../../catalog.js';
import { mcpAuthRequired } from '../../domain/site-evidence.js';
import type { Check, CheckOutcome, EngineInput } from '../../domain/outcome.js';
import { EngineInvariantError } from '../../domain/engine-error.js';
import {
  LOOKUP_SOURCE_NAMES,
  mcpRegistryListed,
} from '../lookups/outside-checks.js';
import { metadata, object } from '../api-auth/metadata.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  judged,
  warning,
} from '../outcomes.js';

type Json = Record<string, unknown>;

/** Tool names the method calls generic: they say nothing of what a tool does. */
const GENERIC_TOOL_NAMES = new Set(['run', 'get', 'do']);
/** A tool name is descriptive at this length or longer, as the method asks. */
export const TOOL_NAME_MINIMUM = 4;

/** One MCP server the scan reached, as its last exchange summed it up. */
export interface Server {
  readonly o: Observation;
  readonly connected: boolean;
  readonly results: readonly { method: string; result: Json }[];
}

/**
 * The MCP servers the scan has evidence of: each address it handshook with
 * that a page or file pointed it to, or that answered, once each. The
 * handshake every entry address gets, refused by a website, is not a server.
 */
export function servers(bundle: CaptureBundle): Server[] {
  const byUrl = new Map<string, Server>();
  for (const o of bundle.observations) {
    if (metadata(o)?.operation !== 'mcp.runtime' || !object(o.payload))
      continue;
    const mcp = o.payload.mcp;
    if (!object(mcp)) continue;
    const results = (Array.isArray(mcp.results) ? mcp.results : []).filter(
      (r): r is { method: string; result: Json } =>
        object(r) && typeof r.method === 'string' && object(r.result),
    );
    const connected = results.some(
      (r) => r.method === 'initialize' || r.method === 'server/discover',
    );
    if (!connected && !mcpAuthRequired(o) && metadata(o)?.advertised !== true)
      continue;
    if (!byUrl.has(o.requestedUrl))
      byUrl.set(o.requestedUrl, { o, connected, results });
  }
  return [...byUrl.values()];
}

/** The servers the scan connected to, or the outcome when it reached none. */
export function connectedServers(bundle: CaptureBundle, id: CatalogId) {
  const all = servers(bundle);
  const connected = all.filter((s) => s.connected);
  if (connected.length) return { connected } as const;
  if (!all.length)
    return {
      done: judged(id, COULDNT_CHECK, 'collection.not_observed', []),
    } as const;
  // A server that asks for sign-in cannot be looked into: the method calls
  // the check not applicable.
  if (all.some((s) => mcpAuthRequired(s.o)))
    return {
      done: judged(
        id,
        NOT_APPLICABLE,
        'mcp.sign_in_required',
        all.map((s) => s.o),
      ),
    } as const;
  return {
    done: judged(
      id,
      FAILED,
      'mcp.not_connected',
      all.map((s) => s.o),
    ),
  } as const;
}

export function handshake(server: Server): Json | null {
  return (
    server.results.find(
      (r) => r.method === 'initialize' || r.method === 'server/discover',
    )?.result ?? null
  );
}

/**
 * A connected server whose `method` list the scan did not finish reading
 * (no answer, or a last page still naming a next cursor, on an exchange that
 * did not complete): the checks reading that list are couldn't-check. A list
 * that finished is judged even when a later exchange was cut short.
 */
export function unfinished(
  id: CatalogId,
  servers: readonly Server[],
  method: 'tools/list' | 'resources/list',
): CheckOutcome | null {
  const cut = servers.find((s) => {
    if (s.o.state === 'complete') return false;
    const pages = s.results.filter((r) => r.method === method);
    const last = pages[pages.length - 1];
    return !last || typeof last.result.nextCursor === 'string';
  });
  return cut
    ? judged(id, COULDNT_CHECK, 'collection.unreadable', [cut.o], {
        details: { cause: cut.o.state },
      })
    : null;
}

export function tools(server: Server): Json[] {
  return server.results
    .filter((r) => r.method === 'tools/list')
    .flatMap((r): unknown[] =>
      Array.isArray(r.result.tools) ? r.result.tools : [],
    )
    .filter(object);
}

/**
 * A server that speaks only the 2026-07-28 revision: it answered
 * server/discover and names no earlier revision among its supported
 * versions. The method reads the legacy initialize handshake for the checks
 * that call such a server not applicable.
 */
export function speaksOnly2026(server: Server): boolean {
  const first = server.results[0];
  if (first?.method !== 'server/discover') return false;
  const versions = first.result.supportedVersions;
  return !Array.isArray(versions) || versions.every((v) => v === '2026-07-28');
}

/**
 * The method grades each MCP server on its own; the engine gives one outcome
 * per check, so the server that earned least decides it, as
 * mcp-instructions does.
 */
export function leastOf(outcomes: readonly CheckOutcome[]): CheckOutcome {
  const [first, ...rest] = outcomes;
  if (!first) throw new EngineInvariantError('no server outcome to compare');
  const rank = (o: CheckOutcome) =>
    o.status === 'couldnt_check'
      ? -1
      : o.status === 'not_applicable'
        ? 1e9
        : o.earned;
  return rest.reduce((a, b) => (rank(b) < rank(a) ? b : a), first);
}

/**
 * The method scores mcp-server out of 6 and publishes it rescaled to the
 * check's points (5 of 6 shows as 8.33 of 10): `n` sixths of its points.
 */
function sixths(n: number): number {
  const entry = catalogById.get('mcp-server');
  if (!entry) throw new EngineInvariantError('the catalogue has no mcp-server');
  return Math.round(((entry.points * n) / 6) * 100) / 100;
}

/** The registry entries mcp-registry-listed found, split by kind. */
function registryFallback(input: EngineInput): CheckOutcome | null {
  // Read-only reuse of mcp-registry-listed's lookups: an entry it found in
  // the official MCP Registry or on npm is a first-party package (5 of 6);
  // one found only through a link to a Smithery or mcp.so page is a registry
  // listing (4 of 6), as the method scores "a verified MCP server in
  // registry with usage". Usage counts are not looked up.
  const listed = mcpRegistryListed(input);
  if (listed.status !== 'passed') {
    // Not found where the registry and npm both answered: no fallback. A
    // source that could not be searched may hold one.
    const { sources } = input.lookups;
    for (const source of ['mcp-registry', 'npm'] as const) {
      const lookup = sources[source];
      if (lookup.status !== 'answered')
        return judged(
          'mcp-server',
          COULDNT_CHECK,
          lookup.status === 'not_asked' ? 'lookup.not_asked' : 'lookup.failed',
          [],
          {
            details: {
              source: LOOKUP_SOURCE_NAMES[source],
              cause: lookup.cause,
            },
          },
        );
    }
    return null;
  }
  const entries = String(listed.details.entries).split('; ');
  const firstParty = entries.some((e) => !e.includes(', linked from '));
  return judged(
    'mcp-server',
    warning(sixths(firstParty ? 5 : 4)),
    firstParty ? 'mcp.registry_package' : 'mcp.registry_listing',
    [],
    { details: { entries: String(listed.details.entries) } },
  );
}

export const mcpServer: Check = (input) => {
  const { bundle } = input;
  const all = servers(bundle);
  const connected = all.find((s) => s.connected);
  if (connected)
    return judged('mcp-server', PASSED, 'mcp.connected', [connected.o], {
      details: { url: connected.o.requestedUrl },
    });
  const signIn = all.find((s) => mcpAuthRequired(s.o));
  if (signIn)
    return judged(
      'mcp-server',
      warning(sixths(5)),
      'mcp.sign_in_found',
      [signIn.o],
      {
        details: { url: signIn.o.requestedUrl },
      },
    );
  // Every scan tries a handshake on its entry address: a capture without
  // one never asked.
  if (
    !bundle.observations.some((o) => metadata(o)?.operation === 'mcp.runtime')
  )
    return judged('mcp-server', COULDNT_CHECK, 'collection.not_observed', []);
  // No live server: the method falls back to registry checks.
  const fallback = registryFallback(input);
  if (fallback) return fallback;
  return judged(
    'mcp-server',
    FAILED,
    all.length ? 'mcp.not_connected' : 'mcp.none',
    all.map((s) => s.o),
  );
};

export const mcpTransportModern: Check = ({ bundle }) => {
  const read = connectedServers(bundle, 'mcp-transport-modern');
  if ('done' in read) return read.done;
  // The collector speaks only Streamable HTTP: a server it connected to
  // speaks it.
  return judged(
    'mcp-transport-modern',
    PASSED,
    'mcp.streamable_http',
    read.connected.map((s) => s.o),
  );
};

/** The server's name and version: initialize's serverInfo, or 2026's `_meta` copy. */
function serverInfo(server: Server): Json {
  const result = handshake(server);
  if (object(result?.serverInfo)) return result.serverInfo;
  const meta = object(result?._meta) ? result._meta : {};
  const info = meta['io.modelcontextprotocol/serverInfo'];
  return object(info) ? info : {};
}

export const mcpServerIdentity: Check = ({ bundle }) => {
  const id = 'mcp-server-identity';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  // Name and version only: the handshake's instructions are judged by
  // mcp-instructions, so a server without them loses those points once.
  return leastOf(
    read.connected.map((s) => {
      if (speaksOnly2026(s))
        return judged(id, NOT_APPLICABLE, 'mcp.only_2026', [s.o], {
          details: { url: s.o.requestedUrl },
        });
      const info = serverInfo(s);
      const missing = [
        typeof info.name === 'string' && info.name ? null : 'name',
        typeof info.version === 'string' && info.version ? null : 'version',
      ].filter((m): m is string => m !== null);
      return judged(
        id,
        missing.length ? FAILED : PASSED,
        missing.length ? 'mcp.identity_incomplete' : 'mcp.identity',
        [s.o],
        { details: { missing: missing.join(', ') } },
      );
    }),
  );
};

/**
 * The naming convention a tool name follows: snake_case and camelCase, the
 * two the method names, and kebab-case, which its published results pass as
 * consistent (context7.com's resolve-library-id and query-docs, 2026-11).
 * A one-word lower-case name fits any of them (null).
 */
function convention(name: string): 'snake' | 'camel' | 'kebab' | null {
  if (/^[a-z][a-z0-9]*$/u.test(name)) return null;
  if (/^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/u.test(name)) return 'snake';
  if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/u.test(name)) return 'kebab';
  if (/^[a-z][a-zA-Z0-9]*$/u.test(name)) return 'camel';
  return null;
}

/** A name in one of the conventions, long enough and not generic. */
function descriptive(name: string): boolean {
  return (
    name.length >= TOOL_NAME_MINIMUM &&
    !GENERIC_TOOL_NAMES.has(name.toLowerCase()) &&
    /^[a-z][a-zA-Z0-9]*(?:[_-][a-zA-Z0-9]+)*$/u.test(name)
  );
}

export const mcpToolNaming: Check = ({ bundle }) => {
  const id = 'mcp-tool-naming';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  const cut = unfinished(id, read.connected, 'tools/list');
  if (cut) return cut;
  // Docs servers must also name content (doc, article, page, kb, guide) in
  // one tool name: the method does not publish how it tells a docs server,
  // so that clause is not applied and every server is held to the product
  // bar.
  return leastOf(
    read.connected.map((s) => {
      const names = tools(s).flatMap((t) =>
        typeof t.name === 'string' ? [t.name] : [],
      );
      if (!names.length) return judged(id, FAILED, 'mcp.no_tools', [s.o]);
      const unclear = names.find((n) => !descriptive(n));
      // The method's results pass or fail this, never partly.
      if (unclear !== undefined)
        return judged(id, FAILED, 'mcp.names_unclear', [s.o], {
          details: {
            tools: names.length,
            named: names.filter(descriptive).length,
            name: unclear,
          },
        });
      const conventions = new Set(
        names.map(convention).filter((c) => c !== null),
      );
      return judged(
        id,
        conventions.size <= 1 ? PASSED : FAILED,
        conventions.size <= 1 ? 'mcp.names_clear' : 'mcp.names_mixed',
        [s.o],
        { details: { tools: names.length } },
      );
    }),
  );
};

/**
 * What a tool's name says it does, by its first word that says: reads,
 * writes or deletes. Names whose words read on some servers and write on
 * others (scan, generate, run, discover) say nothing and are not judged.
 * The method does not publish its word lists; these reproduce its published
 * grade for readiness.example.com's product server (2026-11-19: 14 tools judged, 93/100).
 */
const READ_WORDS = new Set([
  'get',
  'list',
  'search',
  'read',
  'fetch',
  'find',
  'query',
  'lookup',
  'view',
  'show',
  'describe',
  'retrieve',
]);
const WRITE_WORDS = new Set([
  'create',
  'update',
  'set',
  'add',
  'send',
  'submit',
  'post',
  'put',
  'patch',
  'edit',
  'write',
  'upload',
  'insert',
  'save',
  'book',
  'contact',
]);
const DELETE_WORDS = new Set([
  'delete',
  'remove',
  'destroy',
  'drop',
  'purge',
  'erase',
]);
function nameSays(name: string): 'read' | 'write' | 'delete' | null {
  const words = name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u);
  for (const w of words) {
    if (DELETE_WORDS.has(w)) return 'delete';
    if (WRITE_WORDS.has(w)) return 'write';
    if (READ_WORDS.has(w)) return 'read';
  }
  return null;
}

/** The credit a tool's declared hints earn for what its name says. */
function hintCredit(tool: Json, says: 'read' | 'write' | 'delete'): number {
  const a = object(tool.annotations) ? tool.annotations : {};
  const readOnly = a.readOnlyHint;
  if (says === 'read')
    return readOnly === true ? 1 : readOnly === false ? 0.5 : 0;
  if (readOnly !== false) return 0;
  // A delete tool keeps destructiveHint true (its default when not declared).
  return says === 'delete' && a.destructiveHint === false ? 0 : 1;
}

export const mcpToolAnnotations: Check = ({ bundle }) => {
  const id = 'mcp-tool-annotations';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  const cut = unfinished(id, read.connected, 'tools/list');
  if (cut) return cut;
  // Docs servers earn full credit for one accurate annotation: the method
  // does not publish how it tells a docs server, so every server is held to
  // the product bar.
  return leastOf(
    read.connected.map((s) => {
      const all = tools(s);
      if (!all.length) return judged(id, FAILED, 'mcp.no_tools', [s.o]);
      const credits = all.flatMap((t) => {
        const says = typeof t.name === 'string' ? nameSays(t.name) : null;
        return says ? [hintCredit(t, says)] : [];
      });
      // No tool's name says it reads, writes or deletes: the method
      // publishes no result for such a server.
      if (!credits.length)
        return judged(id, COULDNT_CHECK, 'method.unpublished', [s.o]);
      const grade = credits.reduce((a, b) => a + b, 0) / credits.length;
      const earned = Math.round(grade * 3 * 100) / 100;
      const details = {
        judged: credits.length,
        grade: Math.round(grade * 100),
      };
      // The method publishes a part grade as a pass with fewer points; the
      // engine's pass earns all of them, so a part is a warning.
      return judged(
        id,
        grade === 1 ? PASSED : earned > 0 ? warning(earned) : FAILED,
        'mcp.annotations_accuracy',
        [s.o],
        { details },
      );
    }),
  );
};

export const mcpResourceListing: Check = ({ bundle }) => {
  const id = 'mcp-resource-listing';
  const read = connectedServers(bundle, id);
  if ('done' in read) return read.done;
  return leastOf(
    read.connected.map((s) => {
      // The method's validator cannot read a 2026-07-28-only server yet.
      if (speaksOnly2026(s))
        return judged(id, NOT_APPLICABLE, 'mcp.only_2026', [s.o], {
          details: { url: s.o.requestedUrl },
        });
      // Only a server that says it offers resources is asked to list them.
      const caps = handshake(s)?.capabilities;
      if (!object(caps) || !Object.hasOwn(caps, 'resources'))
        return judged(id, NOT_APPLICABLE, 'mcp.no_resources_capability', [s.o]);
      const cut = unfinished(id, [s], 'resources/list');
      if (cut) return cut;
      const listed = s.results.some(
        (r) =>
          r.method === 'resources/list' &&
          Array.isArray(r.result.resources) &&
          r.result.resources.length > 0,
      );
      return judged(
        id,
        listed ? PASSED : FAILED,
        listed ? 'mcp.resources_listed' : 'mcp.resources_empty',
        [s.o],
        { details: { url: s.o.requestedUrl } },
      );
    }),
  );
};

export const mcpChecks: Partial<Record<CatalogId, Check>> = {
  'mcp-server': mcpServer,
  'mcp-transport-modern': mcpTransportModern,
  'mcp-server-identity': mcpServerIdentity,
  'mcp-tool-naming': mcpToolNaming,
  'mcp-tool-annotations': mcpToolAnnotations,
  'mcp-resource-listing': mcpResourceListing,
};
