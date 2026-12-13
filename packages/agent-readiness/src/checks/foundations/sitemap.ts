import { SaxesParser } from 'saxes';
import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';
import { parseRobots } from './robots.js';
import {
  readabilityHeuristic,
  body,
  observations,
  successful,
  unavailable,
} from './http.js';
/** How an XML read stopped early: the document's fault, never ours. */
class XmlStop extends Error {
  constructor(readonly state: 'invalid' | 'unsupported' | 'truncated') {
    super(state);
  }
}
// The whole file is read: a large real sitemap is still one sitemap.
export function parseSitemap(text: string): {
  state: 'complete' | 'invalid' | 'unsupported' | 'truncated';
  kind: 'urls' | 'index';
  locations: string[];
  /** Each entry's `<lastmod>` as written, in order; null when it has none. */
  lastmods: (string | null)[];
} {
  let state: 'complete' | 'invalid' | 'unsupported' | 'truncated' = 'complete';
  let kind: 'urls' | 'index' = 'urls';
  const locations: string[] = [],
    lastmods: (string | null)[] = [],
    stack: string[] = [];
  let value = '',
    recordLocations = 0,
    records = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => {
    throw new XmlStop('unsupported');
  });
  parser.on('error', () => {
    throw new XmlStop('invalid');
  });
  parser.on('opentag', (tag) => {
    if (stack.length >= readabilityHeuristic.parserDepth)
      throw new XmlStop('truncated');
    if (!stack.length) {
      if (['rss', 'feed'].includes(tag.local)) throw new XmlStop('unsupported');
      if (
        !['urlset', 'sitemapindex'].includes(tag.local) ||
        tag.uri !== 'http://www.sitemaps.org/schemas/sitemap/0.9'
      )
        throw new XmlStop('invalid');

      kind = tag.local === 'sitemapindex' ? 'index' : 'urls';
    }
    stack.push(
      tag.uri === 'http://www.sitemaps.org/schemas/sitemap/0.9'
        ? tag.local
        : 'extension',
    );
    if (
      stack.length === 2 &&
      stack[1] === (kind === 'index' ? 'sitemap' : 'url')
    ) {
      recordLocations = 0;
      records++;
      lastmods.push(null);
    }
    if (stack.at(-1) === 'loc' || stack.at(-1) === 'lastmod') value = '';
  });
  parser.on('text', (text) => {
    if (stack.at(-1) === 'loc' || stack.at(-1) === 'lastmod') value += text;
  });
  parser.on('cdata', (text) => {
    if (stack.at(-1) === 'loc' || stack.at(-1) === 'lastmod') value += text;
  });
  parser.on('closetag', () => {
    if (
      stack.length === 3 &&
      stack[2] === 'loc' &&
      stack[1] === (kind === 'index' ? 'sitemap' : 'url')
    ) {
      if (
        !URL.canParse(value.trim()) ||
        !['https:', 'http:'].includes(new URL(value.trim()).protocol)
      )
        throw new XmlStop('invalid');
      locations.push(new URL(value.trim()).href);
      recordLocations++;
    }
    if (stack.length === 3 && stack[2] === 'lastmod')
      lastmods[lastmods.length - 1] = value.trim();
    if (
      stack.length === 2 &&
      stack[1] === (kind === 'index' ? 'sitemap' : 'url') &&
      recordLocations !== 1
    )
      throw new XmlStop('invalid');
    stack.pop();
  });
  try {
    parser.write(text).close();
    if (!records) state = 'invalid';
  } catch (error) {
    if (!(error instanceof XmlStop)) throw error;
    state = error.state;
  }
  return { state, kind, locations, lastmods };
}

export function sitemapLocationAllowed(
  sitemap: string,
  location: string,
  authorizedOrigins: readonly string[] = [],
): boolean {
  const source = new URL(sitemap),
    target = new URL(location);
  if (authorizedOrigins.includes(target.origin)) return true;
  return (
    source.origin === target.origin &&
    target.pathname.startsWith(
      source.pathname.slice(0, source.pathname.lastIndexOf('/') + 1),
    )
  );
}

export function inspectSitemap(
  observation: Observation,
  bundle: CaptureBundle,
  /**
   * The sitemap protocol's rule that every location sits on the sitemap's
   * own host unless robots.txt names it. The scoring model does not
   * apply it: a sitemap listing the company's other hosts still counts.
   */
  { sameHostOnly = true }: { readonly sameHostOnly?: boolean } = {},
) {
  const text = body(observation);
  if (
    text.trim() &&
    text
      .trim()
      .split(/\r?\n/u)
      .every(
        (line) =>
          URL.canParse(line.trim()) &&
          ['http:', 'https:'].includes(new URL(line.trim()).protocol),
      )
  )
    return {
      state: 'unsupported' as const,
      kind: 'urls' as const,
      locations: [],
      lastmods: [],
    };
  const parsed = parseSitemap(text);
  const authorized = observations(bundle)
    .filter(
      (o) =>
        new URL(o.requestedUrl).pathname === '/robots.txt' &&
        successful(o) &&
        !unavailable(o) &&
        parseRobots(body(o)).sitemaps.includes(observation.requestedUrl),
    )
    .map((o) => new URL(o.requestedUrl).origin);
  if (
    sameHostOnly &&
    parsed.state === 'complete' &&
    parsed.locations.some(
      (url) => !sitemapLocationAllowed(observation.finalUrl, url, authorized),
    )
  )
    return { ...parsed, state: 'unsupported' as const };
  return parsed;
}

// Generic declared XML identity is separate from the sitemap vocabulary.
export function inspectXmlIdentity(
  text: string,
): 'complete' | 'invalid' | 'unsupported' | 'truncated' {
  if (text.length > readabilityHeuristic.parserCharacters) return 'truncated';
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0,
    nodes = 0;
  parser.on('doctype', () => {
    throw new XmlStop('unsupported');
  });
  parser.on('error', () => {
    throw new XmlStop('invalid');
  });
  parser.on('opentag', (tag) => {
    if (
      ++nodes > readabilityHeuristic.parserNodes ||
      ++depth > readabilityHeuristic.parserDepth
    )
      throw new XmlStop('truncated');
    if (depth === 1 && tag.local.toLowerCase() === 'html')
      throw new XmlStop('invalid');
  });
  parser.on('closetag', () => {
    depth--;
  });
  try {
    parser.write(text).close();
    return 'complete';
  } catch (error) {
    if (!(error instanceof XmlStop)) throw error;
    return error.state;
  }
}
export function sitemapObservationUrls(
  bundle: CaptureBundle,
): ReadonlySet<string> {
  const captured = observations(bundle);
  const urls = new Set(
    captured
      .filter((o) => new URL(o.requestedUrl).pathname.endsWith('/sitemap.xml'))
      .map((o) => o.requestedUrl),
  );
  for (const o of captured)
    if (
      new URL(o.requestedUrl).pathname === '/robots.txt' &&
      successful(o) &&
      !unavailable(o)
    )
      for (const url of parseRobots(body(o)).sitemaps) urls.add(url);
  const pending = [...urls];
  // Each sitemap is queued once, so the walk ends with the index tree.
  while (pending.length) {
    const url = pending.shift();
    const o = captured.find((item) => item.requestedUrl === url);
    if (!o || unavailable(o)) continue;
    const parsed = parseSitemap(body(o));
    if (parsed.kind === 'index' && parsed.state === 'complete')
      for (const child of parsed.locations)
        if (!urls.has(child)) {
          urls.add(child);
          pending.push(child);
        }
  }
  return urls;
}
