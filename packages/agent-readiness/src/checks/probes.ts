import type { Observation } from '@agentrail/readiness-contracts';

import { apiDescription, resolve } from './api-auth/api-description-checks.js';
import { authMdEndpoints } from './api-auth/auth-md.js';
import { metadata, object } from './api-auth/metadata.js';
import { parseDocument } from './foundations/document-structure.js';
import { body, readJson, successful } from './foundations/http.js';
import { madeUpSegment, requestHeader } from './site-reads.js';

/**
 * The read-only probes a scan sends once its reads are done: calls an agent
 * makes to see whether a site answers, never to change anything. Each is a
 * GET or an OPTIONS (MCP's read methods go through the MCP exchange instead),
 * sent without credentials. The collector sends them and the checks find
 * them by their request, so both read the addresses from here.
 */

/**
 * What an API probe asks for: JSON, and JSON problem details, as an agent
 * calling an API does. No page or file read asks for this, so a probe's
 * answer is never taken for one of the site's pages.
 */
export const PROBE_ACCEPT = 'application/json, application/problem+json';

/**
 * Where an agent knocks for an API's sign-in hint. The scan probes these
 * paths on the site and on its `api.` host.
 */
export const AUTH_HINT_PATHS = [
  '/api',
  '/api/v1',
  '/v1',
  '/v2',
  '/agent/identity',
  '/agent/auth',
] as const;

/**
 * A made-up path under the site's own `/api/v1/`, asked for a JSON error
 * (`example.com/api/v1/probe-test` answering 400 with JSON passes).
 */
export function siteApiProbeUrl(origin: string, scanId: string): string {
  return `${origin}/api/v1/${madeUpSegment(scanId)}`;
}

/** The self-serve sign-up paths the scan asks for. */
export const REGISTRATION_PATHS = [
  '/register',
  '/signup',
  '/api/agents/register',
  '/api/v1/agents/register',
] as const;

/**
 * The OAuth authorization paths the scoring model counts as an OAuth
 * endpoint (`/oauth/authorize` and `/oauth2/authorize`), asked with a
 * plain GET and no parameters: nothing is authorized.
 */
export const OAUTH_AUTHORIZE_PATHS = [
  '/oauth/authorize',
  '/oauth2/authorize',
] as const;

/** ACP's checkout endpoint, asked with OPTIONS only. */
export const ACP_PATHS = {
  checkout: '/checkout_sessions',
} as const;

/** The one question the scan asks an NLWeb `/ask` endpoint. */
export const NLWEB_QUESTION = 'What does this company offer?';
/** What the streaming ask asks for: Server-Sent Events. */
export const NLWEB_STREAM_ACCEPT = 'text/event-stream';

/**
 * The NLWeb ask at an origin: once for one JSON answer (`streaming=false`,
 * NLWeb's own switch) and once as a stream.
 */
export function nlwebAskUrl(origin: string, streaming: boolean): string {
  const url = new URL('/ask', origin);
  url.searchParams.set('query', NLWEB_QUESTION);
  if (!streaming) url.searchParams.set('streaming', 'false');
  return url.href;
}

/** What the scan asks an MCP App view's web page for: the HTML the view is. */
export const VIEW_ACCEPT = 'text/html, application/xhtml+xml';

/**
 * The agent_auth fields that name an endpoint, as auth.md publishes them, and
 * the pre-rename keys the method reads as the same endpoints.
 */
const AGENT_AUTH_FIELDS: readonly [string, readonly string[]][] = [
  ['identity_endpoint', ['identity_endpoint', 'register_uri']],
  ['claim_endpoint', ['claim_endpoint', 'claim_uri']],
  ['events_endpoint', ['events_endpoint', 'revocation_uri']],
];

/** A probe the scan sent: a plain HTTP read it made to test the site. */
export function probe(o: Observation): boolean {
  if (o.kind !== 'http' || metadata(o) !== null) return false;
  const accept = requestHeader(o, 'accept');
  return (
    o.request.method === 'OPTIONS' ||
    accept === PROBE_ACCEPT ||
    accept === NLWEB_STREAM_ACCEPT ||
    accept === VIEW_ACCEPT
  );
}

/** The probe the scan sent to a URL with a method, if it sent one. */
export function probeAt(
  observations: readonly Observation[],
  url: string,
  method: 'GET' | 'OPTIONS',
  accept = PROBE_ACCEPT,
): Observation | undefined {
  return observations.find(
    (o) =>
      probe(o) &&
      o.requestedUrl === url &&
      o.request.method === method &&
      (method === 'OPTIONS' || requestHeader(o, 'accept') === accept),
  );
}

/**
 * The server URL an operation is called at, as the OpenAPI specification
 * defines it: the first of the operation's, the path's or the document's
 * `servers`, its variables at their defaults, relative to where the
 * description was served; `/` when none is given. Swagger 2.0: its scheme,
 * host and basePath, each defaulting to the description's own. Null when a
 * variable has no default.
 */
function serverUrl(
  doc: Record<string, unknown>,
  file: Observation,
  ...levels: unknown[]
): string | null {
  if ('swagger' in doc) {
    const served = new URL(file.finalUrl);
    const scheme =
      Array.isArray(doc.schemes) && typeof doc.schemes[0] === 'string'
        ? doc.schemes[0]
        : served.protocol.slice(0, -1);
    const host = typeof doc.host === 'string' ? doc.host : served.host;
    const base = typeof doc.basePath === 'string' ? doc.basePath : '/';
    const url = `${scheme}://${host}${base}`;
    return URL.canParse(url) ? new URL(url).href : null;
  }
  const servers = levels.find((l) => Array.isArray(l) && l.length > 0);
  const first: unknown = Array.isArray(servers) ? servers[0] : { url: '/' };
  if (!object(first) || typeof first.url !== 'string') return null;
  const variables = object(first.variables) ? first.variables : {};
  const value = (name: string) => {
    const variable = variables[name];
    return object(variable) && typeof variable.default === 'string'
      ? variable.default
      : null;
  };
  const names = [...first.url.matchAll(/\{([^}]*)\}/g)].map((m) => m[1] ?? '');
  if (names.some((name) => value(name) === null)) return null;
  const url = first.url.replace(
    /\{([^}]*)\}/g,
    (_match, name: string) => value(name) ?? '',
  );
  if (!URL.canParse(url, file.finalUrl)) return null;
  return new URL(url, file.finalUrl).href;
}

function join(base: string, path: string): string | null {
  const url = base.replace(/\/$/, '') + path;
  return URL.canParse(url) ? new URL(url).href : null;
}

/** What the API description gives an agent to call without credentials. */
export interface ApiTargets {
  /** The API's base URL, from the description's own servers. */
  readonly bases: readonly string[];
  /** Every GET operation that needs no parameter, at its server. */
  readonly calls: readonly string[];
}

/**
 * The API description's base URL and every GET it describes that needs no
 * parameter: no path template and no required parameter. All of them, as
 * many as the description has.
 */
export function apiTargets(observations: readonly Observation[]): ApiTargets {
  const found = apiDescription({ observations });
  if (found.kind !== 'found') return { bases: [], calls: [] };
  const { doc, file } = found;
  const base = serverUrl(doc, file, doc.servers);
  const calls = new Set<string>();
  const paths = object(doc.paths) ? doc.paths : {};
  for (const [path, raw] of Object.entries(paths)) {
    if (!path.startsWith('/') || path.includes('{')) continue;
    const item = resolve(doc, raw);
    if (!object(item)) continue;
    const op = item.get;
    if (!object(op)) continue;
    const listed = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    const parameters = [
      ...listed(item.parameters),
      ...listed(op.parameters),
    ].map((p) => resolve(doc, p));
    if (
      parameters.some(
        (p) => object(p) && (p.required === true || p.in === 'path'),
      )
    )
      continue;
    const server = serverUrl(doc, file, op.servers, item.servers, doc.servers);
    const url = server ? join(server, path) : null;
    if (url) calls.add(url);
  }
  return { bases: base ? [base] : [], calls: [...calls] };
}

/**
 * The agent_auth endpoints the site advertises, each once: those its
 * authorization server metadata names, then those /auth.md's prose names
 * (inline literals and fenced HTTP examples), as the method mines both.
 */
export function agentAuthEndpoints(
  observations: readonly Observation[],
): { readonly field: string; readonly url: string }[] {
  const found = new Map<string, string>();
  for (const o of observations) {
    if (
      metadata(o)?.operation !== 'oauth.authorization-server' ||
      !successful(o)
    )
      continue;
    // Read as JSON whatever type it was served as, as agents do.
    const json = readJson(body(o));
    if (!json || !object(json.value) || !object(json.value.agent_auth))
      continue;
    const block = json.value.agent_auth;
    for (const [field, keys] of AGENT_AUTH_FIELDS) {
      for (const key of keys) {
        const url = block[key];
        if (
          typeof url === 'string' &&
          URL.canParse(url) &&
          ['https:', 'http:'].includes(new URL(url).protocol) &&
          !found.has(url)
        )
          found.set(url, field);
      }
    }
  }
  for (const { field, url } of authMdAdvertised(observations))
    if (!found.has(url)) found.set(url, field);
  return [...found].map(([url, field]) => ({ field, url }));
}

/** The agent_auth endpoints the site's /auth.md names in its prose. */
function authMdAdvertised(observations: readonly Observation[]) {
  return observations.flatMap((o) => {
    if (
      metadata(o)?.operation !== 'auth.instructions' ||
      new URL(o.requestedUrl).pathname !== '/auth.md' ||
      !successful(o)
    )
      return [];
    const text = body(o);
    // A site's fallback web page answering /auth.md is not auth.md.
    return parseDocument(text, o.finalUrl).htmlDocument
      ? []
      : authMdEndpoints(text);
  });
}
