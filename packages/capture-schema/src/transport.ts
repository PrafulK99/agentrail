import { ACTOR_LIMITS } from './event.js';

/**
 * Which of a request's header names are the caller's own. What a client's
 * HTTP library writes says which library it is; what a proxy on the way to
 * us added says nothing of the caller, and Agentrail's own first-party mark
 * is ours. Besides the forwarding headers, `CDN-Loop` is what a CDN adds to
 * see its own loops (RFC 8586, section 2), and `True-Client-IP` what
 * Cloudflare's and Akamai's edges add to carry the client's address
 * (developers.cloudflare.com/fundamentals/reference/http-headers/).
 * `Logs-Url` and `X-Invocation-Id` are what Vercel adds to a request on its
 * way to a function: all 630 of the requests www.agentrail.co's edge recorded
 * in its first hour on Vercel (2026-11-17) carried both, browsers and curl
 * alike. `X-Agentrail-Trace-Handoff` is what Agentrail's own edge adds to the
 * request it forwards to the origin behind it, beside its own `traceparent`
 * (agentrail-edge's `requestForOrigin`; it adds no other name), and
 * `Render-Proxy-Ttl`, `Rndr-Id` and `X-Request-Start` are what Render's proxy
 * adds on the way to a service: all 37 MCP steps the server SDKs recorded
 * behind agentrail-edge 0.3.1 on Render, in production's three test-product
 * workspaces (read 2026-11-19), carried all four. A CDN in front of a
 * customer's server writes its own names under its own prefix: Fastly's
 * `Fastly-Client-IP`, `Fastly-FF`, `Fastly-SSL` and `Fastly-Orig-Accept-Encoding`
 * (fastly.com/documentation/reference/http/http-headers/), CloudFront's
 * `X-Amz-Cf-Id` on every request it sends an origin and the
 * `CloudFront-Viewer-*` and `CloudFront-Is-*-Viewer` names a cache policy
 * adds (docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/
 * adding-cloudfront-headers.html), and Akamai's `Akamai-Origin-Hop`,
 * `Akamai-GRN` and `X-Akamai-*` (techdocs.akamai.com). No client's HTTP
 * library writes a name under those prefixes. Shared by whoever records a
 * request and whoever reads one, so a name left out of the event and one
 * ignored in it stay the same names.
 */
export const ADDED_ON_THE_WAY =
  /^(?:x-forwarded-.*|x-amzn-.*|x-amz-cf-.*|x-vercel-.*|cf-.*|cloudfront-.*|fastly-.*|akamai-.*|x-akamai-.*|forwarded|via|x-real-ip|cdn-loop|true-client-ip|logs-url|x-invocation-id|render-proxy-ttl|rndr-id|x-request-start|x-agentrail-trace-handoff|agentrail-first-party)$/iu;

export function isCallersHeader(name: string): boolean {
  return !ADDED_ON_THE_WAY.test(name);
}

/**
 * Header names in the order given, the caller's own only, comma-joined and
 * within the event's limits, the names past them left out whole. Null when
 * none is the caller's. Whoever records a request, the API's recorder or a
 * server SDK, keeps the same names.
 */
export function callersHeaderNames(names: Iterable<string>): string | null {
  const kept: string[] = [];
  let length = 0;
  for (const name of names) {
    if (!isCallersHeader(name)) continue;
    const grown = length + name.length + (kept.length === 0 ? 0 : 1);
    if (
      kept.length === ACTOR_LIMITS.headerCount ||
      grown > ACTOR_LIMITS.headerNames
    )
      break;
    kept.push(name);
    length = grown;
  }
  return kept.length === 0 ? null : kept.join(',');
}

/**
 * The names of a request's headers from Node's `rawHeaders` (name, value,
 * name, value), in the order and the case they arrived. Names only: nothing
 * here reads a value.
 */
export function headerNamesOf(rawHeaders: readonly string[]): string | null {
  return callersHeaderNames(rawHeaders.filter((_, index) => index % 2 === 0));
}
