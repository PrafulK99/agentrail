import type { Observation } from '@agentrail/readiness-contracts';

import { canonicalHttpUrl } from '../../domain/identity.js';
import type { Check, EngineInput } from '../../domain/outcome.js';
import { parseDocument } from '../foundations/document-structure.js';
import {
  answeredDownload,
  body,
  isDigestOnly,
  mediaType,
  successful,
} from '../foundations/http.js';
import { parseLinkFields } from '../foundations/links.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryCause,
  entryPage,
  judged,
  readablePage,
  readablePages,
  warning,
} from '../outcomes.js';
import type { ReasonCode } from '../../remediation/details.js';
import { pageFacts, type PageFacts } from './page-facts.js';
import { scaledWarning } from './scaled.js';

/** Raw-HTML text an agent needs to understand the page, as the method asks. */
export const MINIMUM_TEXT_CHARACTERS = 500;
/** Text as a share of the page's HTML, below which the page is mostly markup. */
export const CONTENT_RATIO_TARGET = 0.05;
/** About 25,000 tokens of extracted text, the method's per-page budget. */
export const PAGE_TEXT_BUDGET_CHARACTERS = 100_000;
/** A homepage with more extracted text than this fails the budget outright. */
export const HOMEPAGE_TEXT_CEILING_CHARACTERS = 300_000;
/** The share of controls that must have a computable name. */
export const NAMED_CONTROLS_TARGET = 0.8;

/** The Link relations that point an agent somewhere useful. */
const AGENT_RELATIONS = new Set([
  'sitemap',
  'describedby',
  'alternate',
  'service-desc',
  'service-doc',
  'service-meta',
  'api-catalog',
]);

/** The entry page, read, or the outcome when agents could not read it. */
export function readEntry(
  input: EngineInput,
  id: Parameters<typeof judged>[0],
) {
  const entry = entryPage(input.bundle);
  const cause = entryCause(entry);
  if (cause || !entry)
    return {
      blocked: judged(id, FAILED, 'access.cant_get_in', entry ? [entry] : [], {
        details: { cause: cause ?? 'collection.not_observed' },
      }),
    } as const;
  if (!readablePage(entry))
    return {
      blocked: judged(id, FAILED, 'page.not_html', [entry], {
        details: { type: mediaType(entry) || 'none' },
      }),
    } as const;
  const facts = pageFacts(body(entry), entry.finalUrl);
  if (!facts.complete)
    return {
      blocked: judged(id, COULDNT_CHECK, 'page.unparsed', [entry], {
        details: { url: entry.finalUrl },
      }),
    } as const;
  return { entry, facts } as const;
}

/** The largest step down between consecutive headings: h1 then h3 is 2. */
function largestHeadingSkip(levels: readonly number[]): number {
  let skip = 0;
  for (const [index, level] of levels.entries())
    if (index > 0) skip = Math.max(skip, level - (levels[index - 1] ?? level));
  return skip;
}

/** Text at or under this many characters is "almost none", as the method counts it. */
export const THIN_TEXT_CHARACTERS = 200;
/** A page whose inline script is more than this share of its HTML is mostly script. */
const MOSTLY_SCRIPT = 0.5;

/**
 * Whether a thin page's own markup shows it needs JavaScript to render, by
 * the method's three signs: an empty app mount node beside scripts, a
 * noscript note asking for JavaScript, or a page that is mostly script.
 */
function needsJavaScript(html: string, facts: PageFacts): boolean {
  return (
    facts.emptyMountNode ||
    /javascript/iu.test(facts.noscriptText) ||
    facts.scriptCharacters / html.length > MOSTLY_SCRIPT
  );
}

/** A login or form page: the method judges such a page differently. */
function formPage(facts: PageFacts): boolean {
  return facts.hasForm || facts.hasPassword;
}

/**
 * The method's content-no-js, on its 3-point scale rescaled to the check's
 * points. The homepage: over 500 characters, an H1, no skipped levels and
 * over 5% text is full credit; with an H1 otherwise 2; without one 1; 200
 * characters or fewer fails only when its markup shows it needs JavaScript,
 * else 1. The other pages the scan read (the method samples site and docs
 * pages): one with 200 characters or fewer, not a form page, caps the check
 * at 1. A login or form homepage that would fail earns 1 when every sampled
 * page has text. No homepage read: not applicable.
 */
export const contentNoJs: Check = ({ bundle }) => {
  const entry = entryPage(bundle);
  if (!entry || entryCause(entry) || !readablePage(entry))
    return judged(
      'content-no-js',
      NOT_APPLICABLE,
      'content.no_homepage',
      entry ? [entry] : [],
      {
        details: {
          cause:
            (entryCause(entry) ?? (entry ? mediaType(entry) : '')) || 'none',
        },
      },
    );
  const facts = pageFacts(body(entry), entry.finalUrl);
  if (!facts.complete)
    return judged('content-no-js', COULDNT_CHECK, 'page.unparsed', [entry], {
      details: { url: entry.finalUrl },
    });
  const characters = facts.text.length;
  const markup = body(entry).length;
  // An empty answer has no text in it, not a ratio.
  const ratio = markup ? characters / markup : 0;
  const sampled = readablePages(bundle)
    .filter((o) => o.id !== entry.id)
    .map((o) => ({ o, facts: pageFacts(body(o), o.finalUrl) }))
    .filter(({ facts: f }) => f.complete && !formPage(f));
  const thin = sampled.filter(
    ({ facts: f }) => f.text.length <= THIN_TEXT_CHARACTERS,
  );
  const details = {
    characters,
    ratioPercent: Math.round(ratio * 1000) / 10,
    sampled: sampled.length,
    thin: thin.length,
  };
  const evidence = [entry, ...thin.map(({ o }) => o)];
  const capped = (score: number, reason: ReasonCode, extra = {}) => {
    const earned = thin.length ? Math.min(score, 1) : score;
    return judged(
      'content-no-js',
      earned === 3 ? PASSED : scaledWarning('content-no-js', earned, 3),
      thin.length && score > 1 ? 'content.thin_pages' : reason,
      evidence,
      {
        details: {
          ...details,
          ...extra,
          url: thin[0]?.o.finalUrl ?? '',
        },
      },
    );
  };
  if (characters <= THIN_TEXT_CHARACTERS) {
    if (formPage(facts) && sampled.length && !thin.length)
      return capped(1, 'content.form_homepage');
    if (needsJavaScript(body(entry), facts))
      return judged('content-no-js', FAILED, 'content.little_text', evidence, {
        details,
      });
    return capped(1, 'content.little_text_static');
  }
  if (!facts.headings.includes(1)) return capped(1, 'content.no_h1');
  const skip = largestHeadingSkip(facts.contentHeadings);
  const firstHeading = facts.contentHeadings[0] ?? 1;
  if (
    characters > MINIMUM_TEXT_CHARACTERS &&
    skip <= 1 &&
    firstHeading === 1 &&
    ratio > CONTENT_RATIO_TARGET
  )
    return capped(3, 'content.readable');
  return capped(2, 'content.structure_gaps', { firstHeading, skip });
};

/**
 * The page's canonical address when it counts, as the method counts one: the
 * `<link rel="canonical">` and any `Link: rel="canonical"` header name one
 * address, on the host the page landed on (not another host, which a hosting
 * platform's address is); '' otherwise.
 */
function ownCanonical(entry: Observation, tag: string): string {
  const header = parseLinkFields(
    entry.response.headers.filter((h) => h.name === 'link').map((h) => h.value),
    entry.finalUrl,
  ).links.filter((l) => l.relations.includes('canonical'));
  const named = [
    ...(tag && URL.canParse(tag, entry.finalUrl)
      ? [new URL(tag, entry.finalUrl).href]
      : []),
    ...header.map((l) => l.url),
  ].map((url) => canonicalHttpUrl(url));
  const [first] = named;
  if (!first || named.some((url) => url !== first)) return '';
  return new URL(first).host === new URL(entry.finalUrl).host ? first : '';
}

export const metadataCompleteness: Check = (input) => {
  const read = readEntry(input, 'metadata-completeness');
  if ('blocked' in read) return read.blocked;
  const { entry, facts } = read;
  const signals = {
    canonical: ownCanonical(entry, facts.canonical),
    lang: facts.lang,
    'og:image': facts.ogImage,
    'og:type': facts.ogType,
  };
  const missing = Object.entries(signals)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  const details = { present: 4 - missing.length, missing: missing.join(', ') };
  if (!missing.length)
    return judged(
      'metadata-completeness',
      PASSED,
      'metadata.complete',
      [entry],
      {
        details,
      },
    );
  return judged(
    'metadata-completeness',
    missing.length === 4
      ? FAILED
      : scaledWarning('metadata-completeness', 1, 2),
    missing.length === 4 ? 'metadata.none' : 'metadata.partial',
    [entry],
    { details },
  );
};

/** A client-side redirect stub has less extracted text than this. */
const STUB_TEXT_CHARACTERS = 200;

/**
 * The client-side redirect stub a page is, or null: under 200 characters of
 * extracted text (the page chrome left out, as the method extracts it) and a
 * meta refresh naming another address, or a script redirect. A real HTTP
 * redirect never counts, as the method's rule says.
 */
function redirectProblem(
  o: Observation,
): 'meta_refresh' | 'script_redirect' | null {
  const facts = pageFacts(body(o), o.finalUrl);
  if (facts.contentText.length >= STUB_TEXT_CHARACTERS) return null;
  if (
    facts.refreshTo !== null &&
    canonicalHttpUrl(facts.refreshTo) !== canonicalHttpUrl(o.finalUrl)
  )
    return 'meta_refresh';
  if (facts.scriptRedirect) return 'script_redirect';
  return null;
}

/**
 * The method's redirect-hygiene: a homepage that is a meta-refresh stub
 * fails; a stub elsewhere, or a script-redirect homepage, is a warning worth
 * nothing; none passes.
 */
export const redirectHygiene: Check = ({ bundle }) => {
  const pages = readablePages(bundle);
  if (!pages.length)
    return judged('redirect-hygiene', NOT_APPLICABLE, 'pages.none_read', []);
  const entry = entryPage(bundle);
  const problems = pages
    .map((page) => ({ page, problem: redirectProblem(page) }))
    .filter(
      (
        p,
      ): p is {
        page: Observation;
        problem: 'meta_refresh' | 'script_redirect';
      } => !!p.problem,
    );
  const first = problems[0];
  if (!first)
    return judged('redirect-hygiene', PASSED, 'redirect.clean', pages, {
      details: { pages: pages.length },
    });
  const atEntry = problems.find((p) => p.page.id === entry?.id);
  if (atEntry?.problem === 'meta_refresh')
    return judged(
      'redirect-hygiene',
      FAILED,
      'redirect.entry_stub',
      [atEntry.page],
      {
        details: { problem: atEntry.problem, url: atEntry.page.requestedUrl },
      },
    );
  const shown = atEntry ?? first;
  return judged(
    'redirect-hygiene',
    warning(0),
    atEntry ? 'redirect.entry_stub' : 'redirect.pages',
    problems.map((p) => p.page),
    {
      details: {
        count: problems.length,
        pages: pages.length,
        url: shown.page.requestedUrl,
        problem: shown.problem,
      },
    },
  );
};

/**
 * The method's page-token-budget: each page's extracted text, the page
 * chrome left out (allbirds.com's footer alone holds about 89,000
 * characters on every page), against about 25,000 tokens.
 */
export const pageTokenBudget: Check = ({ bundle }) => {
  const pages = readablePages(bundle);
  if (!pages.length)
    return judged('page-token-budget', NOT_APPLICABLE, 'pages.none_read', []);
  const measured = pages.map((page) => {
    const facts = pageFacts(body(page), page.finalUrl);
    return {
      page,
      complete: facts.complete,
      characters: facts.contentText.length,
    };
  });
  const over = measured.filter(
    (m) => m.characters > PAGE_TEXT_BUDGET_CHARACTERS,
  );
  // A page read only in part may be over the budget: without another page
  // over it, nothing is known.
  const unparsed = measured.find((m) => !m.complete);
  if (!over.length && unparsed)
    return judged(
      'page-token-budget',
      COULDNT_CHECK,
      'page.unparsed',
      [unparsed.page],
      { details: { url: unparsed.page.finalUrl } },
    );
  const largest = Math.max(...measured.map((m) => m.characters));
  const details = {
    pages: pages.length,
    largestTokens: Math.round(largest / 4),
  };
  const first = over[0];
  if (!first)
    return judged('page-token-budget', PASSED, 'token_budget.fits', pages, {
      details,
    });
  // A majority over, or a homepage past 300,000 characters, fails.
  const homepage = measured.find((m) => m.page.id === entryPage(bundle)?.id);
  const failing =
    over.length * 2 > measured.length ||
    (homepage?.characters ?? 0) > HOMEPAGE_TEXT_CEILING_CHARACTERS;
  return judged(
    'page-token-budget',
    failing ? FAILED : warning(0),
    'token_budget.over',
    over.map((m) => m.page),
    {
      details: {
        ...details,
        over: over.length,
        url: first.page.requestedUrl,
        tokens: Math.round(first.characters / 4),
      },
    },
  );
};

export const axDocumentStructure: Check = (input) => {
  const entry = entryPage(input.bundle);
  if (!entry || entryCause(entry) || !readablePage(entry))
    return judged(
      'ax-document-structure',
      NOT_APPLICABLE,
      'ax.no_server_html',
      entry ? [entry] : [],
    );
  const facts = pageFacts(body(entry), entry.finalUrl);
  if (!facts.complete)
    return judged(
      'ax-document-structure',
      COULDNT_CHECK,
      'page.unparsed',
      [entry],
      { details: { url: entry.finalUrl } },
    );
  const h1 = facts.headings.filter((level) => level === 1).length;
  const skip = largestHeadingSkip(facts.contentHeadings);
  const details = {
    main: facts.hasMain ? 'yes' : 'no',
    landmarks: facts.landmarks,
    h1,
    skip,
  };
  const structured = facts.hasMain && h1 >= 1 && h1 <= 2 && skip <= 2;
  // A bonus: below its bar the method calls it not applicable, never failed.
  return judged(
    'ax-document-structure',
    structured ? PASSED : NOT_APPLICABLE,
    structured ? 'ax.structured' : 'ax.structure_incomplete',
    [entry],
    { details },
  );
};

export const axAccessibleNames: Check = (input) => {
  const entry = entryPage(input.bundle);
  if (!entry || entryCause(entry) || !readablePage(entry))
    return judged(
      'ax-accessible-names',
      NOT_APPLICABLE,
      'ax.no_server_html',
      entry ? [entry] : [],
    );
  const { controls } = parseDocument(body(entry), entry.finalUrl);
  if (!controls.length)
    return judged('ax-accessible-names', NOT_APPLICABLE, 'ax.no_controls', [
      entry,
    ]);
  const named = controls.filter((name) => name.trim()).length;
  const details = {
    named,
    controls: controls.length,
    percent: Math.round((named / controls.length) * 100),
  };
  // A bonus: below its bar the method calls it not applicable, never failed.
  return judged(
    'ax-accessible-names',
    named / controls.length >= NAMED_CONTROLS_TARGET ? PASSED : NOT_APPLICABLE,
    named / controls.length >= NAMED_CONTROLS_TARGET
      ? 'ax.names_present'
      : 'ax.names_missing',
    [entry],
    { details },
  );
};

function linkHeaders(o: Observation) {
  return parseLinkFields(
    o.response.headers
      .filter((h) => h.name.toLowerCase() === 'link')
      .map((h) => h.value),
    o.finalUrl,
  ).links;
}

export const linkHeadersDiscovery: Check = (input) => {
  const entry = entryPage(input.bundle);
  const cause = entryCause(entry);
  if (cause || !entry)
    return judged(
      'link-headers-discovery',
      FAILED,
      'access.cant_get_in',
      entry ? [entry] : [],
      {
        details: { cause: cause ?? 'collection.not_observed' },
      },
    );
  const links = linkHeaders(entry);
  if (!links.length)
    return judged('link-headers-discovery', FAILED, 'link_headers.none', [
      entry,
    ]);
  const relations = [
    ...new Set(links.flatMap((link) => link.relations)),
  ].filter((relation) => AGENT_RELATIONS.has(relation));
  // A link to the site's own UCP profile counts whatever its relation, as
  // the method's rule says (allbirds.com sends rel="ucp").
  const ucpProfile = links.some((link) => {
    const target = new URL(link.url);
    return (
      target.origin === new URL(entry.finalUrl).origin &&
      target.pathname === '/.well-known/ucp'
    );
  });
  if (ucpProfile) relations.push('UCP profile (/.well-known/ucp)');
  if (!relations.length)
    return judged(
      'link-headers-discovery',
      FAILED,
      'link_headers.no_agent_relation',
      [entry],
    );
  return judged(
    'link-headers-discovery',
    PASSED,
    'link_headers.present',
    [entry],
    {
      details: { relations: relations.join(', ') },
    },
  );
};

export const markdownLinkAlternate: Check = ({ bundle }) => {
  const pages = readablePages(bundle);
  if (!pages.length)
    return judged(
      'markdown-link-alternate',
      NOT_APPLICABLE,
      'pages.none_read',
      [],
    );
  const advertised = pages.flatMap((page) => {
    const fromHtml = parseDocument(body(page), page.finalUrl).links;
    const fromHeaders = linkHeaders(page).map((link) => ({
      url: link.url,
      relations: link.relations,
      type:
        link.parameters.find((p) => p.name.toLowerCase() === 'type')?.value ??
        '',
    }));
    return [...fromHtml, ...fromHeaders]
      .filter(
        (link) =>
          link.relations.includes('alternate') &&
          link.type.toLowerCase() === 'text/markdown',
      )
      .map((link) => ({ page, url: link.url }));
  });
  const first = advertised[0];
  if (!first)
    return judged(
      'markdown-link-alternate',
      FAILED,
      'markdown_alternate.none',
      pages,
      {
        details: { pages: pages.length },
      },
    );
  // The alternate's page read; a download answered with a success, and its
  // type is the fact this judges, though its body was not read.
  const target = bundle.observations.find(
    (o) =>
      o.kind === 'http' &&
      !isDigestOnly(o) &&
      canonicalHttpUrl(o.requestedUrl) === canonicalHttpUrl(first.url),
  );
  if (!target || (target.state !== 'complete' && !answeredDownload(target)))
    return judged(
      'markdown-link-alternate',
      COULDNT_CHECK,
      'collection.not_observed',
      [first.page],
      {
        details: { url: first.url },
      },
    );
  if (!successful(target) && !answeredDownload(target))
    return judged(
      'markdown-link-alternate',
      FAILED,
      'markdown_alternate.broken',
      [first.page, target],
      {
        details: {
          url: first.url,
          status: String(target.response.status ?? ''),
        },
      },
    );
  const servesMarkdown =
    ['text/markdown', 'text/plain'].includes(mediaType(target)) &&
    (answeredDownload(target) || !body(target).trimStart().startsWith('<'));
  return judged(
    'markdown-link-alternate',
    servesMarkdown ? PASSED : FAILED,
    servesMarkdown
      ? 'markdown_alternate.serves_markdown'
      : 'markdown_alternate.serves_html',
    [first.page, target],
    { details: { url: first.url } },
  );
};
