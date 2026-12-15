import type {
  CaptureBundle,
  Observation,
  Assertion,
} from '@agentrail/readiness-contracts';
import {
  fileFor,
  fileReads,
  answeredDownload,
  pageFor,
  successful,
  unavailable,
  assertion,
  body,
} from './http.js';
import { parseDocument } from './document-structure.js';
import { parseRobots } from './robots.js';
import { inspectSitemap } from './sitemap.js';
import { hasAgentReadinessCredentialQuery } from '@agentrail/readiness-contracts';
export interface ParsedLink {
  url: string;
  context: string;
  relations: readonly string[];
  parameters: readonly { name: string; value: string }[];
}
/** A Link field that cannot be read further: the header's fault, never ours. */
class LinkFieldStop extends Error {}
class LinkCursor {
  private offset = 0;
  constructor(private readonly field: string) {}
  peek(): string | undefined {
    return this.field[this.offset];
  }
  isDone(): boolean {
    return this.offset >= this.field.length;
  }
  whitespace(): void {
    while (this.peek() === ' ' || this.peek() === '\t') this.offset++;
  }
  consume(character: string): void {
    if (this.peek() !== character) throw new LinkFieldStop('link.invalid');
    this.offset++;
  }
  token(): string {
    const start = this.offset;
    while (this.peek() && /[!#$%&'*+.^_`|~a-z0-9-]/iu.test(this.peek() ?? ''))
      this.offset++;
    return this.field.slice(start, this.offset);
  }
  quoted(): string {
    this.consume('"');
    let value = '';
    while (!this.isDone()) {
      const character = this.field[this.offset++];
      if (character === '"') return value;
      if (character === '\\') {
        if (this.isDone()) throw new LinkFieldStop('link.invalid');
        value += this.field[this.offset++];
      } else value += character;
    }
    throw new LinkFieldStop('link.invalid');
  }
  target(): string {
    this.whitespace();
    this.consume('<');
    const start = this.offset;
    while (!this.isDone() && this.peek() !== '>') this.offset++;
    const value = this.field.slice(start, this.offset);
    this.consume('>');
    return value;
  }
  parameters(): { name: string; value: string }[] {
    const parameters: { name: string; value: string }[] = [];
    this.whitespace();
    while (this.peek() === ';') {
      this.consume(';');
      this.whitespace();
      const name = this.token().toLowerCase();
      if (!name) throw new LinkFieldStop('link.invalid');
      this.whitespace();
      let value = '';
      if (this.peek() === '=') {
        this.consume('=');
        this.whitespace();
        // A quoted value may be empty (crossorigin=""); a bare one may not.
        if (this.peek() === '"') value = this.quoted();
        else {
          value = this.token();
          if (!value) throw new LinkFieldStop('link.invalid');
        }
      }
      if (/[\r\n\u0000]/u.test(value)) throw new LinkFieldStop('link.invalid');
      parameters.push({ name, value });
      this.whitespace();
    }
    return parameters;
  }
}
export function parseLinkFields(
  fields: readonly string[],
  responseUrl: string,
): { links: ParsedLink[]; complete: boolean } {
  const links: ParsedLink[] = [];
  let complete = true;
  for (const field of fields) {
    const cursor = new LinkCursor(field);
    try {
      while (!cursor.isDone()) {
        const target = cursor.target(),
          parameters = cursor.parameters();
        if (!cursor.isDone()) cursor.consume(',');
        const anchor = parameters.find((p) => p.name === 'anchor')?.value;
        if (
          !URL.canParse(target, responseUrl) ||
          !URL.canParse(anchor ?? responseUrl, responseUrl)
        ) {
          complete = false;
          continue;
        }
        const url = new URL(target, responseUrl),
          context = new URL(anchor ?? responseUrl, responseUrl);
        if (
          !['http:', 'https:'].includes(url.protocol) ||
          !['http:', 'https:'].includes(context.protocol)
        ) {
          complete = false;
          continue;
        }
        links.push({
          url: url.href,
          context: context.href,
          relations: (parameters.find((p) => p.name === 'rel')?.value ?? '')
            .split(/\s+/u)
            .filter(Boolean)
            .map((rel) => (rel.includes(':') ? rel : rel.toLowerCase())),
          parameters,
        });
      }
    } catch (error) {
      if (!(error instanceof LinkFieldStop)) throw error;
      complete = false;
    }
  }
  return { links, complete };
}
export function publicLinkUrl(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    hasAgentReadinessCredentialQuery(url) ||
    url.href.length > 2048
  )
    return null;
  url.hash = '';
  return url.href;
}

function targetAssertion(
  id: string,
  urls: readonly string[],
  bundle: CaptureBundle,
  entry: Observation,
  incomplete: boolean,
): Assertion {
  // Only targets the scan reached are judged; the rest count neither way. A
  // link that led to a download answered with a success: it works.
  const reached = urls
    .map((url) => pageFor(bundle, url))
    .filter(
      (o): o is Observation => !!o && (!unavailable(o) || answeredDownload(o)),
    );
  const failed = reached.some((o) => !successful(o) && !answeredDownload(o));
  return assertion(
    id,
    failed
      ? 'fail'
      : incomplete
        ? 'unverified'
        : reached.length
          ? 'pass'
          : 'not_applicable',
    'navigation.' +
      (failed
        ? 'broken_target'
        : incomplete
          ? 'unobserved_target'
          : reached.length
            ? 'working_targets'
            : 'no_reached_targets'),
    [entry, ...reached],
  );
}

export function evaluateNavigation(
  bundle: CaptureBundle,
  entry: Observation,
): Assertion[] {
  const a: Assertion[] = [];
  const doc = parseDocument(body(entry), entry.finalUrl);
  const headers = parseLinkFields(
    entry.response.headers
      .filter((h) => h.name.toLowerCase() === 'link')
      .map((h) => h.value),
    entry.finalUrl,
  );
  const links = [
    ...new Set(doc.links.filter((l) => l.navigation).map((l) => l.url)),
  ];
  a.push(targetAssertion('working-links', links, bundle, entry, !doc.complete));
  const { robots, sitemapUrls, discoveryIncomplete } = sitemapDiscovery(
    bundle,
    entry,
    doc,
    headers,
  );
  if (!sitemapUrls.length)
    a.push(
      assertion(
        'sitemap-locations',
        discoveryIncomplete ? 'unverified' : 'not_applicable',
        discoveryIncomplete
          ? 'sitemap.discovery_incomplete'
          : 'sitemap.not_advertised',
        [entry, ...(robots ? [robots] : [])],
      ),
    );
  else {
    const { maps, refs, invalid, incomplete } = collectedSitemapReferences(
      bundle,
      sitemapUrls,
      discoveryIncomplete,
    );
    const result = invalid
      ? assertion('sitemap-locations', 'fail', 'sitemap.invalid_document', maps)
      : targetAssertion(
          'sitemap-locations',
          [...new Set(refs)],
          bundle,
          entry,
          incomplete,
        );
    a.push({
      ...result,
      evidenceIds: [
        ...new Set([...result.evidenceIds, ...maps.map((o) => o.id)]),
      ],
    });
  }
  return a;
}

function collectedSitemapReferences(
  bundle: CaptureBundle,
  urls: readonly string[],
  initiallyIncomplete: boolean,
) {
  const maps: Observation[] = [],
    refs: string[] = [],
    seenMaps = new Set<string>();
  let invalid = false,
    incomplete = initiallyIncomplete;
  const pending = [...urls];
  while (pending.length) {
    const url = pending.shift();
    if (!url) break;
    if (seenMaps.has(url)) {
      incomplete = true;
      continue;
    }
    seenMaps.add(url);
    const o = fileFor(bundle, url);
    // A sitemap file the scan did not reach counts neither way, like a link.
    if (!o || unavailable(o)) continue;
    maps.push(o);
    const parsedMap = inspectSitemap(o, bundle);
    if (o.state === 'missing' || parsedMap.state === 'invalid') {
      invalid = true;
      continue;
    }
    if (parsedMap.state !== 'complete') {
      incomplete = true;
      continue;
    }
    if (parsedMap.kind === 'index') pending.push(...parsedMap.locations);
    else refs.push(...parsedMap.locations);
  }
  return { maps, refs, invalid, incomplete };
}

function sitemapDiscovery(
  bundle: CaptureBundle,
  entry: Observation,
  doc: ReturnType<typeof parseDocument>,
  headers: ReturnType<typeof parseLinkFields>,
) {
  // The robots.txt of the host the entry page landed on: after a redirect to
  // another host, that host's file is the one that advertises its sitemaps.
  const robots = fileReads(bundle).find(
    (o) =>
      new URL(o.requestedUrl).origin === new URL(entry.finalUrl).origin &&
      new URL(o.requestedUrl).pathname === '/robots.txt',
  );
  // RFC 9309, as the collector reads it: a missing robots.txt, and one that
  // answers any 4xx, state no rules; a fetched one is read as robots.txt (an
  // HTML page parses to no rules).
  const status = robots?.response.status ?? 0;
  const noRules =
    robots?.state === 'missing' ||
    (robots?.state === 'complete' && status >= 400 && status < 500);
  const policy =
    robots && successful(robots) ? parseRobots(body(robots)) : null;
  const robotsComplete = noRules || !!policy?.complete;
  const discoveryIncomplete =
    !successful(entry) ||
    !doc.complete ||
    !headers.complete ||
    !robotsComplete ||
    entry.response.headers.some(
      (h) => h.name.toLowerCase() === 'x-agentrail-link-coverage',
    );
  const sitemapUrls = [
    ...new Set([
      ...doc.links
        .filter((l) => l.relations.includes('sitemap'))
        .map((l) => l.url),
      ...headers.links
        .filter(
          (l) =>
            l.context === entry.finalUrl && l.relations.includes('sitemap'),
        )
        .map((l) => l.url),
      ...(policy?.sitemaps ?? []),
    ]),
  ];
  return { robots, sitemapUrls, discoveryIncomplete };
}
