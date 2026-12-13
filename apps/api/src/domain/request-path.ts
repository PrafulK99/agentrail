/**
 * How a workflow step's `request` alternative is matched against one HTTP
 * request: judging reads it against a simulation record, journey alerts
 * against a journey's live steps, so both read the same rule.
 */

/** A request match's path for any touch of the surface: it names no create. */
export const ANY_PATH: ReadonlySet<string> = new Set(['*', '/*']);

/** A request as both readers hold one. */
export interface MatchedRequest {
  readonly method: string;
  readonly host: string;
  readonly path: string;
}

/**
 * Normalizes a host header or hostname for matching and grouping: lowercases
 * and strips default HTTP/HTTPS ports (`:80`, `:443`) while keeping non-default
 * ports (e.g. `origin.example.com:10000`).
 */
export function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  if (lower.endsWith(':443')) return lower.slice(0, -4);
  if (lower.endsWith(':80')) return lower.slice(0, -3);
  return lower;
}

/** The method in any case, the host normalized, the path by `pathMatches`; `*` is any. */
export function requestMatches(
  step: MatchedRequest,
  method: string,
  host: string,
  path: string,
): boolean {
  return (
    (method === '*' || method.toUpperCase() === step.method.toUpperCase()) &&
    (host === '*' || normalizeHost(host) === normalizeHost(step.host)) &&
    pathMatches(path, step.path)
  );
}

/**
 * A page's address as every reader compares it: the path with no trailing
 * slash (the root stays `/`), then the query with its parameters in one
 * order and one encoding; the fragment is not part of it.
 * `/analytics/?b=2&view=agent%2Dtools#top` is `/analytics?b=2&view=agent-tools`.
 * Judging's page steps, the workflow writer and the attempts' page check
 * read pages through this, so `?view=agent-tools` and `?view=simulations`
 * are two pages to each of them.
 */
export function pagePath(url: URL): string {
  return withQuery(withoutTrailingSlash(url.pathname), url.search);
}

/**
 * A path template, `{id}` one segment and `*` or `/*` any path, against a
 * path. A template with no query matches the path whatever its query; one
 * with a query matches a path whose query holds each of its parameters with
 * the same value (`{value1}` for any value), whatever else it holds
 * (`?view=agent-tools` matches `?view=agent-tools&utm_source=x`, never
 * `?view=simulations`). A trailing slash is ignored on both.
 */
export function pathMatches(template: string, path: string): boolean {
  if (ANY_PATH.has(template)) return true;
  const [wantPath = '', wantQuery] = splitQuery(template);
  const [gotPath = '', gotQuery] = splitQuery(path);
  const want = withoutTrailingSlash(wantPath).split('/');
  const got = withoutTrailingSlash(gotPath).split('/');
  return (
    want.length === got.length &&
    want.every(
      (segment, index) => /^\{[^}]+\}$/.test(segment) || segment === got[index],
    ) &&
    (wantQuery === undefined || queryHolds(wantQuery, gotQuery ?? ''))
  );
}

/**
 * Whether one path could match two templates, by `pathMatches`' rule: the
 * same number of segments, and at each a `{name}` on either side or the same
 * text. A query never keeps two templates apart, since a path may carry every
 * value of a parameter, and a trailing slash is ignored. `/items/{id}` and
 * `/items/{slug}` overlap; so do `/items/{id}` and `/items/done`.
 * Wildcards (`*`, `/*`) are any path and overlap everything.
 */
export function pathTemplatesOverlap(a: string, b: string): boolean {
  if (ANY_PATH.has(a) || ANY_PATH.has(b)) return true;
  const left = withoutTrailingSlash(withoutQuery(a)).split('/');
  const right = withoutTrailingSlash(withoutQuery(b)).split('/');
  return (
    left.length === right.length &&
    left.every((segment, index) => {
      const other = right[index] ?? '';
      return isParameter(segment) || isParameter(other) || segment === other;
    })
  );
}

function isParameter(segment: string): boolean {
  return /^\{[^}]+\}$/.test(segment);
}

function queryHolds(want: string, got: string): boolean {
  const have = new URLSearchParams(got);
  return [...new URLSearchParams(want)].every(([name, value]) =>
    have
      .getAll(name)
      .some((each) => /^\{[^}]+\}$/.test(value) || each === value),
  );
}

/** A path without its query: `/analytics?view=agent-tools` is `/analytics`. */
export function withoutQuery(path: string): string {
  return splitQuery(path)[0];
}

function splitQuery(path: string): [string, string | undefined] {
  const at = path.indexOf('?');
  return at === -1
    ? [path, undefined]
    : [path.slice(0, at), path.slice(at + 1)];
}

function withoutTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function withQuery(path: string, search: string): string {
  const query = sortedQuery(search);
  return query.length === 0 ? path : `${path}?${query}`;
}

/** The query's parameters sorted by name, then value, in one encoding. */
function sortedQuery(query: string): string {
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return new URLSearchParams(
    [...new URLSearchParams(query)].sort(
      ([a, av], [b, bv]) => order(a, b) || order(av, bv),
    ),
  ).toString();
}
