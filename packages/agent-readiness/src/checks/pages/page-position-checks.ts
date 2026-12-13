import { type Observation } from '@agentrail/readiness-contracts';
import { siteHost } from '@agentrail/readiness-contracts/site';
import { parse, type DefaultTreeAdapterMap } from 'parse5';

import type { CatalogId } from '../../catalog.js';
import { parsedOnce } from '../../domain/parse-once.js';
import type { Check } from '../../domain/outcome.js';
import { body, mediaType, readabilityHeuristic } from '../foundations/http.js';
import { robotsAllows } from '../foundations/robots.js';
import { robotsOf } from '../foundations/site-file-checks.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryCause,
  entryPage,
  judged,
  readablePages,
  warning,
} from '../outcomes.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** The smallest first read of the agents the method knows: content past it is a warning. */
export const CONTENT_START_WARNING_CHARACTERS = 5_000;
/** Where agents cut a page: content past it fails. */
export const CONTENT_START_FAIL_CHARACTERS = 100_000;
/** The AI search crawlers whose robots.txt block makes the homepage's tags moot. */
const SEARCH_CRAWLERS = ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'];
/** The meta tags whose noindex hides a page from search, as the method reads them. */
const ROBOTS_METAS = new Set(['robots', 'googlebot', 'bingbot']);
/** Text an agent does not read. */
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg']);

interface PositionFacts {
  /** The content of each robots, googlebot or bingbot meta tag, as `name: content`. */
  readonly robotsMetas: readonly string[];
  /**
   * The characters of text before the main landmark (`<main>` or
   * `role="main"`, else the first `<article>`); null without one.
   */
  readonly contentStart: number | null;
  readonly complete: boolean;
}

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}
function attr(node: Element, name: string): string {
  return node.attrs.find((a) => a.name === name)?.value ?? '';
}
function childrenOf(node: Node): readonly Node[] {
  return 'childNodes' in node ? node.childNodes : [];
}

/**
 * One walk of the page in document order: the robots meta tags, and the
 * text (navigation included, scripts and styles not) that comes before the
 * main landmark and before the first article.
 */
function readPositions(html: string): PositionFacts {
  if (html.length > readabilityHeuristic.parserCharacters)
    return { robotsMetas: [], contentStart: null, complete: false };
  const robotsMetas: string[] = [];
  // Set inside the walk; an object so the type checker sees it change.
  const at: { main: number | null; article: number | null } = {
    main: null,
    article: null,
  };
  let characters = 0,
    elements = 0,
    complete = true;
  const element = (node: Element) => {
    const tag = node.tagName;
    if (tag === 'meta') {
      const name = attr(node, 'name').trim().toLowerCase();
      if (ROBOTS_METAS.has(name))
        robotsMetas.push(`${name}: ${attr(node, 'content')}`);
    }
    if (tag === 'main' || attr(node, 'role') === 'main') at.main ??= characters;
    if (tag === 'article') at.article ??= characters;
  };
  const walk = (node: Node, depth: number, inBody: boolean) => {
    if (
      depth > readabilityHeuristic.parserDepth ||
      ++elements > readabilityHeuristic.parserNodes
    ) {
      complete = false;
      return;
    }
    if (node.nodeName === '#text' && 'value' in node) {
      const text = node.value.replace(/\s+/gu, ' ').trim();
      if (text && inBody) characters += text.length + 1;
      return;
    }
    if (isElement(node)) {
      element(node);
      if (SKIP.has(node.tagName)) return;
    }
    const body = inBody && node.nodeName !== 'head';
    for (const child of childrenOf(node)) walk(child, depth + 1, body);
  };
  walk(parse(html), 0, true);
  return { robotsMetas, contentStart: at.main ?? at.article, complete };
}

const positionFacts = parsedOnce(readPositions);

/** Whether a robots directive list hides the page: noindex, or none (noindex, nofollow). */
function hides(directives: string): boolean {
  return directives
    .split(',')
    .some((d) => ['noindex', 'none'].includes(d.trim().toLowerCase()));
}

/**
 * The X-Robots-Tag directives that hide the page from search: unscoped, or
 * scoped to googlebot or bingbot (`googlebot: noindex`). A scope runs until
 * the next one, as Google reads the header. The directives that themselves
 * take a value (`max-snippet: 20`, `unavailable_after: …`) are not scopes.
 */
function headerHides(value: string): boolean {
  let scope: string | null = null;
  const valued =
    /^(?:max-snippet|max-image-preview|max-video-preview|unavailable_after)$/iu;
  for (const piece of value.split(',')) {
    const scoped = /^\s*([a-z0-9_-]+)\s*:\s*(.*)$/iu.exec(piece);
    let directive = piece;
    if (scoped?.[1] && !valued.test(scoped[1])) {
      scope = scoped[1].toLowerCase();
      directive = scoped[2] ?? '';
    }
    if (
      (scope === null || scope === 'googlebot' || scope === 'bingbot') &&
      hides(directive)
    )
      return true;
  }
  return false;
}

/** What hides the page from search, as the result names it; null when nothing does. */
function noindexSource(o: Observation): string | null {
  const header = o.response.headers.find(
    (h) => h.name.toLowerCase() === 'x-robots-tag' && headerHides(h.value),
  );
  if (header) return `X-Robots-Tag: ${header.value}`;
  if (mediaType(o) !== 'text/html' || o.response.text === null) return null;
  const meta = positionFacts(body(o)).robotsMetas.find((m) =>
    hides(m.slice(m.indexOf(':') + 1)),
  );
  return meta ? `meta ${meta}` : null;
}

export const noindexDirectives: Check = ({ bundle }) => {
  const id = 'noindex-directives';
  const entry = entryPage(bundle);
  if (!entry) return judged(id, COULDNT_CHECK, 'collection.not_observed', []);
  // A homepage not read -- a refusal, which is how the scan records a WAF
  // challenge (403, 429), robots.txt, a timeout -- says nothing about its
  // tags; a challenge page carries its own noindex.
  const cause = entryCause(entry);
  if (cause)
    return judged(id, NOT_APPLICABLE, 'noindex.homepage_unread', [entry], {
      details: { cause },
    });
  // AI search crawlers robots.txt keeps off the homepage never read its
  // tags; the robots.txt checks score that block.
  const robots = robotsOf(bundle);
  if (robots.kind === 'rules') {
    const path = new URL(entry.finalUrl).pathname;
    if (
      SEARCH_CRAWLERS.every(
        (token) => robotsAllows(robots.policy, token, path) === false,
      )
    )
      return judged(id, NOT_APPLICABLE, 'noindex.search_bots_blocked', [
        robots.file,
      ]);
  }
  const source = noindexSource(entry);
  if (!source) return judged(id, PASSED, 'noindex.none', [entry]);
  // A homepage that landed on another host (not its www. twin) may not be
  // the real homepage (gymshark.com to us.checkout.gymshark.com).
  if (siteHost(entry.finalUrl) !== siteHost(entry.requestedUrl))
    return judged(id, NOT_APPLICABLE, 'noindex.other_host', [entry], {
      details: { host: new URL(entry.finalUrl).hostname, source },
    });
  return judged(id, FAILED, 'noindex.found', [entry], { details: { source } });
};

export const contentStartPosition: Check = ({ bundle }) => {
  const id = 'content-start-position';
  const pages = readablePages(bundle);
  if (!pages.length) return judged(id, NOT_APPLICABLE, 'pages.none_read', []);
  const read = pages.map((page) => ({
    page,
    facts: positionFacts(body(page)),
  }));
  const measured = read.flatMap(({ page, facts }) =>
    facts.complete && facts.contentStart !== null
      ? [{ page, characters: facts.contentStart }]
      : [],
  );
  const unparsed = read.find(({ facts }) => !facts.complete);
  const late = measured.filter(
    (m) => m.characters > CONTENT_START_WARNING_CHARACTERS,
  );
  // A page read only in part may start late: without a late page measured,
  // nothing is known.
  if (unparsed && !late.length)
    return judged(id, COULDNT_CHECK, 'page.unparsed', [unparsed.page], {
      details: { url: unparsed.page.finalUrl },
    });
  if (!measured.length)
    return judged(id, NOT_APPLICABLE, 'content_start.no_main', pages);
  // The worst page decides.
  const worst = measured.reduce((a, b) =>
    b.characters > a.characters ? b : a,
  );
  const details = {
    pages: measured.length,
    late: late.length,
    url: worst.page.finalUrl,
    characters: worst.characters,
  };
  if (!late.length)
    return judged(
      id,
      PASSED,
      'content_start.near_top',
      measured.map((m) => m.page),
      { details },
    );
  // Emerging: the method shows a late start as a warning that earns
  // nothing (shopify.com, 2026-11).
  return judged(
    id,
    worst.characters > CONTENT_START_FAIL_CHARACTERS ? FAILED : warning(0),
    'content_start.late',
    late.map((m) => m.page),
    { details },
  );
};

export const pagePositionChecks: Partial<Record<CatalogId, Check>> = {
  'noindex-directives': noindexDirectives,
  'content-start-position': contentStartPosition,
};
