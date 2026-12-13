import { type Observation, type Surface } from '@agentrail/readiness-contracts';
import { registrableDomain } from '@agentrail/readiness-contracts/registrable-domain';
import {
  ACP_PATHS,
  AUTH_HINT_PATHS,
  NLWEB_STREAM_ACCEPT,
  OAUTH_AUTHORIZE_PATHS,
  PROBE_ACCEPT,
  REGISTRATION_PATHS,
  VIEW_ACCEPT,
  agentAuthEndpoints,
  apiTargets,
  canonicalHttpUrl,
  externalViews,
  madeUpSegment,
  metadata,
  nlwebAskUrl,
  siteApiProbeUrl,
} from '@agentrail/agent-readiness';
import { collectProbe } from './http-client.js';
import { captured, type CollectionContext } from './types.js';

/** One read-only probe: what it asks, and of which address. */
export interface Probe {
  readonly url: string;
  readonly method: 'GET' | 'OPTIONS';
  readonly accept: string;
  readonly surfaceIds: readonly string[];
}

/**
 * The read-only probes for a scan, from what its essentials and metadata found
 * (stage 3, before the page crawl).
 * Each is a GET or an OPTIONS: nothing a site could take as a change.
 *
 * - API: the API description's base, a made-up path under it, and every GET
 *   it describes that needs no parameter; the root and a made-up path of the
 *   company's `api.` host; a made-up path under the site's own `/api/v1/`.
 * - Sign-in hints: the paths the method probes on the site and its `api.`
 *   and `mcp.` hosts (mcp.vercel.com/api/v1 answered the method's), and
 *   every MCP server address the scan found, with the company's `mcp.` host.
 * - OAuth: a plain GET of the authorization paths on the site, no parameters.
 * - NLWeb: one `/ask` question, for JSON and as a stream.
 * - ACP: OPTIONS of the checkout endpoint on the site
 *   and its `api.` host. No checkout is created.
 * - agent_auth: OPTIONS of each endpoint the sign-in metadata advertises.
 * - Sign-up: GET and OPTIONS of the self-serve sign-up paths.
 * - MCP App views that load from a web address: that page.
 */
export function probesFor(
  observations: readonly Observation[],
  surfaces: readonly Surface[],
  scanId: string,
): Probe[] {
  const probes = new Map<string, Probe>();
  const surfaceIds = surfaces.map((s) => s.id);
  const add = (
    url: string,
    method: Probe['method'] = 'GET',
    accept = PROBE_ACCEPT,
  ) => {
    if (!URL.canParse(url)) return;
    const href = new URL(url).href;
    const key = `${method} ${accept} ${href}`;
    if (!probes.has(key))
      probes.set(key, { url: href, method, accept, surfaceIds });
  };
  const madeUp = madeUpSegment(scanId);
  // The origins the entry pages landed on, and the company's api. and mcp.
  // hosts beside them.
  const origins = new Set<string>();
  const companies = new Set<string>();
  for (const surface of surfaces) {
    const address = canonicalHttpUrl(surface.url);
    const entry = observations.find(
      (o) => o.kind === 'http' && canonicalHttpUrl(o.requestedUrl) === address,
    );
    const origin = new URL(entry?.finalUrl ?? surface.url).origin;
    origins.add(origin);
    const domain = registrableDomain(origin, { privateSuffixes: true });
    if (domain) companies.add(domain);
  }
  const apiHosts = [...companies].map((d) => `https://api.${d}`);
  const mcpHosts = [...companies].map((d) => `https://mcp.${d}`);

  const { bases, calls } = apiTargets(observations);
  for (const base of [...bases, ...apiHosts]) {
    add(base);
    add(base.replace(/\/$/, '') + '/' + madeUp);
  }
  for (const call of calls) add(call);
  // A made-up path under each site's own /api/v1/, for its JSON error.
  for (const origin of origins) add(siteApiProbeUrl(origin, scanId));

  for (const host of [...origins, ...apiHosts, ...mcpHosts])
    for (const path of AUTH_HINT_PATHS) add(host + path);
  // The method's results show an api. host asked at /mcp too
  // (api.example.com/mcp).
  for (const host of apiHosts) add(host + '/mcp');
  // Not the handshake every entry address gets: only a server the scan found.
  for (const o of observations)
    if (
      metadata(o)?.operation === 'mcp.runtime' &&
      metadata(o)?.advertised === true
    )
      add(o.requestedUrl);
  for (const host of mcpHosts) {
    add(`${host}/`);
    add(`${host}/mcp`);
  }

  for (const origin of origins)
    for (const path of OAUTH_AUTHORIZE_PATHS) add(origin + path);

  for (const origin of origins) {
    add(nlwebAskUrl(origin, false));
    add(nlwebAskUrl(origin, true), 'GET', NLWEB_STREAM_ACCEPT);
  }

  for (const host of [...origins, ...apiHosts])
    for (const path of Object.values(ACP_PATHS)) add(host + path, 'OPTIONS');

  for (const { url } of agentAuthEndpoints(observations)) add(url, 'OPTIONS');

  for (const origin of origins)
    for (const path of REGISTRATION_PATHS) {
      add(origin + path);
      add(origin + path, 'OPTIONS');
    }

  for (const url of externalViews(observations)) add(url, 'GET', VIEW_ACCEPT);
  return [...probes.values()];
}

/**
 * Stage 3: sends the probes, `pageConcurrency` at a time, inside the scan's
 * budget. A probe the budget cuts off is recorded as cut off, like any read.
 * A probe already in `sent` is not sent again; each one sent is added to it.
 */
export async function collectProbes(
  observations: readonly Observation[],
  surfaces: readonly Surface[],
  context: CollectionContext,
  sent: Set<string>,
): Promise<Observation[]> {
  const pending = probesFor(observations, surfaces, context.scanId).filter(
    (p) => {
      const key = `${p.method} ${p.accept} ${p.url}`;
      if (sent.has(key)) return false;
      sent.add(key);
      return true;
    },
  );
  const collected: Observation[] = [];
  const worker = async () => {
    for (;;) {
      const next = pending.shift();
      if (!next) return;
      collected.push(captured(context, await collectProbe(next, context)));
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, context.pageConcurrency) }, worker),
  );
  return collected;
}
