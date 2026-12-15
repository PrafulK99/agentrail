import { createHash } from 'node:crypto';
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import { EngineInvariantError } from '../domain/engine-error.js';
import { canonicalHttpUrl } from '../domain/identity.js';
import { probe } from './probes.js';

/**
 * The reads a scan makes to test how a site answers, as the collector records
 * them: each is an ordinary observation told apart by its request. The entry
 * address is asked again as each AI agent, for Markdown and in agent mode, and
 * a made-up address is asked for; none of these is a page the scan found.
 */

/**
 * The AI agents the scan also asks as, beside ChatGPT-User, by the name in
 * their User-Agent: the method's bot-detection and reachability agents
 * (OAI-SearchBot, Claude-User, PerplexityBot) and its agent-ua-markdown
 * agents (Claude-User, Perplexity-User).
 */
export const AGENT_NAMES = [
  'OAI-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
/**
 * The agents scans asked as before 2026-11-19 (GPTBot, ClaudeBot), whose
 * reads stored scans still hold: they are reads that tested the site, never
 * its pages.
 */
const EARLIER_AGENT_NAMES = ['GPTBot', 'ClaudeBot'] as const;

export function requestHeader(o: Observation, name: string): string | null {
  return o.request.headers.find((h) => h.name === name)?.value ?? null;
}

/**
 * The agent a person's question sends, which the scan also asks as. Its read
 * pins `Accept: text/html`, as the method's Bot-UA check does, and that is
 * what tells it apart from a page: older scans read every page as
 * ChatGPT-User with the page Accept.
 */
export const PERSON_AGENT = 'ChatGPT-User';
export const AGENT_READ_ACCEPT = 'text/html';
/**
 * What a page request asks for: what a browser, and a ChatGPT-User fetch,
 * sends. The collector asks it for every page the crawl reads, and the
 * engine tells those reads apart by it (`crawledAsPage`), so both read this
 * one value.
 */
export const PAGE_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

/** Which crawler a request asked as, or null for any other read. */
export function askedAs(o: Observation): AgentName | null {
  const userAgent = requestHeader(o, 'user-agent');
  return (
    AGENT_NAMES.find((agent) => userAgent?.includes(agent) === true) ?? null
  );
}

/** The made-up address of a scan: the collector names it from the scan's id. */
export function madeUpSegment(scanId: string): string {
  return createHash('sha256').update(scanId).digest('hex').slice(0, 24);
}

function lastSegment(url: string): string {
  return new URL(url).pathname.split('/').at(-1) ?? '';
}

/** Where the method finds a sandbox: these addresses at the site's root. */
export const SANDBOX_PATHS = ['/sandbox', '/docs/sandbox', '/docs/testing'];

/**
 * A read made to test the site, not a page it serves: the entry address as
 * an AI agent, asked for Markdown or in agent mode, the made-up address, and
 * the sandbox addresses (a single-page app can answer /sandbox with its app
 * shell), and
 * the read-only probes (`./probes.ts`).
 */
/** The entry address asked as ChatGPT-User, beside the scan's own read of it. */
function personAgentRead(o: Observation): boolean {
  return (
    requestHeader(o, 'user-agent')?.includes(PERSON_AGENT) === true &&
    requestHeader(o, 'accept') === AGENT_READ_ACCEPT
  );
}

export function probeRead(o: Observation, bundle: CaptureBundle): boolean {
  const userAgent = requestHeader(o, 'user-agent');
  return (
    probe(o) ||
    askedAs(o) !== null ||
    EARLIER_AGENT_NAMES.some((agent) => userAgent?.includes(agent) === true) ||
    docsAgentRead(o, bundle) ||
    personAgentRead(o) ||
    SANDBOX_PATHS.includes(new URL(o.requestedUrl).pathname) ||
    new URL(o.requestedUrl).searchParams.get('mode') === 'agent' ||
    lastSegment(o.requestedUrl) === madeUpSegment(o.attemptId) ||
    (requestHeader(o, 'accept') === 'text/markdown' &&
      bundle.surfaces.some(
        (s) => canonicalHttpUrl(s.url) === canonicalHttpUrl(o.requestedUrl),
      ))
  );
}

/** The scan's website address: the address it was given first. */
export function websiteOf(bundle: CaptureBundle) {
  const website =
    bundle.surfaces.find((s) => s.kind === 'website') ?? bundle.surfaces[0];
  if (!website)
    throw new EngineInvariantError('a scan has at least one address');
  return website;
}

function entryReads(bundle: CaptureBundle): Observation[] {
  const site = websiteOf(bundle);
  const address = canonicalHttpUrl(site.url);
  return bundle.observations.filter(
    (o) => o.kind === 'http' && canonicalHttpUrl(o.requestedUrl) === address,
  );
}

/** The entry address as an AI agent asked for it. */
export function readAs(
  bundle: CaptureBundle,
  agent: AgentName,
): Observation | undefined {
  return entryReads(bundle).find((o) => askedAs(o) === agent);
}

/**
 * The entry address as ChatGPT-User asked for it: its own read, or, in a scan
 * that read its pages as ChatGPT-User, the entry page itself.
 */
export function readAsPersonAgent(
  bundle: CaptureBundle,
): Observation | undefined {
  const reads = entryReads(bundle);
  return (
    reads.find(personAgentRead) ??
    reads.find(
      (o) =>
        requestHeader(o, 'user-agent')?.includes(PERSON_AGENT) === true &&
        !probeRead(o, bundle),
    )
  );
}

/**
 * A read of the docs host's root as an AI agent (`Accept: text/html`): the
 * collector asks only the entry address and the docs root that way, so an
 * agent read anywhere but the entry address is the docs root's.
 */
function docsAgentRead(o: Observation, bundle: CaptureBundle): boolean {
  return (
    o.kind === 'http' &&
    requestHeader(o, 'accept') === AGENT_READ_ACCEPT &&
    (askedAs(o) !== null ||
      requestHeader(o, 'user-agent')?.includes(PERSON_AGENT) === true) &&
    canonicalHttpUrl(o.requestedUrl) !== canonicalHttpUrl(websiteOf(bundle).url)
  );
}

/**
 * The docs host's root as each agent asked for it (ChatGPT-User's read under
 * PERSON_AGENT), when the scan found a docs host on the same site.
 */
export function docsReadsAs(
  bundle: CaptureBundle,
  agent: AgentName | typeof PERSON_AGENT,
): Observation | undefined {
  return bundle.observations.find(
    (o) =>
      docsAgentRead(o, bundle) &&
      (agent === PERSON_AGENT ? askedAs(o) === null : askedAs(o) === agent),
  );
}

/** The entry address asked for Markdown (`Accept: text/markdown`). */
export function markdownAsk(bundle: CaptureBundle): Observation | undefined {
  return entryReads(bundle).find(
    (o) => requestHeader(o, 'accept') === 'text/markdown',
  );
}

/**
 * The made-up address the scan asked for, to see how the site answers; not
 * the made-up path it asks an API host for.
 */
export function madeUpRead(bundle: CaptureBundle): Observation | undefined {
  return madeUpReads(bundle)[0];
}

/**
 * Every read of the made-up address: the method asks it twice on each host
 * (as a normal request, then for Markdown), on the site and on its docs host.
 */
export function madeUpReads(bundle: CaptureBundle): Observation[] {
  return bundle.observations.filter(
    (o) =>
      o.kind === 'http' &&
      !probe(o) &&
      lastSegment(o.requestedUrl) === madeUpSegment(o.attemptId),
  );
}

/**
 * A plain file the scan read at a path of the website's origin or of the
 * origin its entry page landed on (a site read where it sent agents).
 */
export function siteFile(
  bundle: CaptureBundle,
  path: string,
  origins: ReadonlySet<string>,
): Observation | undefined {
  return bundle.observations.find((o) => {
    if (o.kind !== 'http') return false;
    const url = new URL(o.requestedUrl);
    return url.pathname === path && origins.has(url.origin);
  });
}
