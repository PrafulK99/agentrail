import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import {
  answeredDownload,
  body,
  failureReason,
  mediaType,
  pageFor,
  successful,
  unavailable,
} from '../foundations/http.js';
import {
  ROOT_MARKDOWN,
  servesMarkdown,
} from '../foundations/markdown-file-checks.js';
import { landedOrigin, rootFile } from '../foundations/site-file-checks.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
  readablePages,
  unanswered,
  warning,
} from '../outcomes.js';
import type { ReasonCode } from '../../remediation/details.js';
import {
  PERSON_AGENT,
  docsReadsAs,
  madeUpReads,
  markdownAsk,
  readAs,
  readAsPersonAgent,
  type AgentName,
} from '../site-reads.js';
import { scaledWarning } from './scaled.js';
import { pageFacts } from './page-facts.js';
import { readEntry } from './page-checks.js';
import { PRICING_PATH, pricingEvidence } from './pricing.js';

/** The text an about, contact or privacy page needs to be real, as the method asks. */
export const TRUST_PAGE_CHARACTERS = 500;
/** A Markdown 404 body explains itself in at least this much text. */
export const NOT_FOUND_MARKDOWN_CHARACTERS = 20;
const TRUST_PAGES = ['about', 'contact', 'privacy'] as const;

/**
 * The agents the method asks the homepage as to see whether agents get in
 * (bot-detection, agent-crawler-reachability).
 */
const REACH_AGENTS = [
  PERSON_AGENT,
  'OAI-SearchBot',
  'Claude-User',
  'PerplexityBot',
] as const;
/** The agents the method asks as to see whether one is served Markdown. */
const MARKDOWN_AGENTS = [
  PERSON_AGENT,
  'Claude-User',
  'Perplexity-User',
] as const;

function homepageAs(
  bundle: CaptureBundle,
  agent: AgentName | typeof PERSON_AGENT,
): Observation | undefined {
  return agent === PERSON_AGENT
    ? readAsPersonAgent(bundle)
    : readAs(bundle, agent);
}

/** The statuses the method counts as an agent refused. */
const REFUSED = [401, 402, 403, 451];

/**
 * How one agent fared on the homepage, as the method sorts it: refused (401,
 * 402, 403, 451; a challenge page is answered with one of these), in, or not
 * verifiable (a rate limit, a server error, a 404, a timeout, or no answer:
 * robots.txt kept the scan's ChatGPT-User out, or the scan predates asking
 * as that agent). An agent that could not be verified costs nothing.
 */
function agentFate(read: Observation | undefined) {
  if (!read) return 'unverified' as const;
  if (REFUSED.includes(read.response.status ?? 0)) return 'blocked' as const;
  return successful(read) ? ('reached' as const) : ('unverified' as const);
}

function agentFates(bundle: CaptureBundle) {
  return REACH_AGENTS.map((agent) => {
    const read = homepageAs(bundle, agent);
    return { agent, read, fate: agentFate(read) };
  });
}

function breakdown(
  fates: readonly { agent: string; fate: string }[],
): Record<string, string | number> {
  const named = (fate: string) =>
    fates
      .filter((f) => f.fate === fate)
      .map((f) => f.agent)
      .join(', ');
  return {
    agents: fates.filter((f) => f.fate !== 'unverified').length,
    refused: named('blocked'),
    unverified: named('unverified'),
    cause: '',
  };
}

/**
 * The method's bot-detection: an agent refused counts as blocked even when
 * the scan's normal request was refused too ("a refusal or bot challenge
 * still counts as blocked"). Some blocked is a warning worth 1 point, all a
 * failure.
 */
export const botDetection: Check = ({ bundle }) => {
  const fates = agentFates(bundle);
  const evidence = fates.flatMap(({ read }) => (read ? [read] : []));
  const verified = fates.filter((f) => f.fate !== 'unverified');
  const blocked = verified.filter((f) => f.fate === 'blocked');
  const details = breakdown(fates);
  if (!verified.length)
    return judged(
      'bot-detection',
      COULDNT_CHECK,
      'agents.unverified',
      evidence,
      { details },
    );
  return judged(
    'bot-detection',
    !blocked.length
      ? PASSED
      : blocked.length === verified.length
        ? FAILED
        : warning(1),
    blocked.length ? 'agents.refused' : 'agents.welcome',
    evidence,
    { details },
  );
};

/**
 * The method's agent-crawler-reachability: an agent refused counts as
 * blocked only while the scan's normal request (a browser's) got the page;
 * when that was refused too, the agent cannot be verified. Some blocked is a
 * warning worth nothing, all a failure, none verifiable not applicable.
 */
export const agentCrawlerReachability: Check = ({ bundle }) => {
  const entry = entryPage(bundle);
  const browserIn = entry !== undefined && successful(entry);
  const fates = agentFates(bundle).map((f) =>
    f.fate === 'blocked' && !browserIn
      ? { ...f, fate: 'unverified' as const }
      : f,
  );
  const evidence = [
    ...(entry ? [entry] : []),
    ...fates.flatMap(({ read }) => (read ? [read] : [])),
  ];
  const verified = fates.filter((f) => f.fate !== 'unverified');
  const blocked = verified.filter((f) => f.fate === 'blocked');
  const details = breakdown(fates);
  if (!verified.length)
    return judged(
      'agent-crawler-reachability',
      NOT_APPLICABLE,
      'agents.unverified',
      evidence,
      { details },
    );
  return judged(
    'agent-crawler-reachability',
    !blocked.length
      ? PASSED
      : blocked.length === verified.length
        ? FAILED
        : warning(0),
    blocked.length ? 'agents.refused' : 'agents.welcome',
    evidence,
    { details },
  );
};

/**
 * The homepage, and the docs host's root, asked as ChatGPT-User, Claude-User
 * and Perplexity-User with `Accept: text/html`: any answered with Markdown
 * passes. A homepage read the scan did not make (older scans asked as other
 * agents) may have been the one: couldn't-check, not a failure.
 */
export const agentUaMarkdown: Check = ({ bundle }) => {
  const homepage = MARKDOWN_AGENTS.map((agent) => homepageAs(bundle, agent));
  const docs = MARKDOWN_AGENTS.map((agent) => docsReadsAs(bundle, agent));
  const sent = [...homepage, ...docs].filter(
    (o): o is Observation => o !== undefined,
  );
  const markdown = sent.find(servesMarkdown);
  if (markdown)
    return judged(
      'agent-ua-markdown',
      PASSED,
      'agent_markdown.served',
      [markdown],
      { details: { url: markdown.requestedUrl } },
    );
  if (homepage.some((o) => o === undefined))
    return judged(
      'agent-ua-markdown',
      COULDNT_CHECK,
      'collection.not_observed',
      sent,
    );
  return judged('agent-ua-markdown', FAILED, 'agent_markdown.html', sent);
};

export const markdownNegotiation: Check = ({ bundle }) => {
  const ask = markdownAsk(bundle);
  if (ask && successful(ask) && mediaType(ask) === 'text/markdown')
    return judged('markdown-negotiation', PASSED, 'negotiation.served', [ask]);
  const origin = landedOrigin(bundle);
  // Markdown-shaped answers count, as the method's fallback counts them
  // ("Markdown-shaped docs found at path-suffix routes").
  const file = ROOT_MARKDOWN.map((path) =>
    bundle.observations.find(
      (o) => o.kind !== 'browser' && o.requestedUrl === origin + path,
    ),
  ).find((o) => o !== undefined && servesMarkdown(o));
  if (file)
    return judged(
      'markdown-negotiation',
      PASSED,
      'negotiation.root_file',
      [file],
      {
        details: { url: file.requestedUrl },
      },
    );
  if (!ask)
    return judged(
      'markdown-negotiation',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
    );
  return judged('markdown-negotiation', FAILED, 'negotiation.none', [ask], {
    details: { type: mediaType(ask) || 'none' },
  });
};

export const markdownNegotiationVary: Check = ({ bundle }) => {
  const ask = markdownAsk(bundle);
  const entry = entryPage(bundle);
  if (!ask || !entry)
    return judged(
      'markdown-negotiation-vary',
      COULDNT_CHECK,
      'collection.not_observed',
      [ask, entry].filter((o): o is Observation => o !== undefined),
    );
  // Markdown served as a download is answered, not read: whether it is
  // real Markdown is not in the evidence.
  if (servesMarkdown(ask) && answeredDownload(ask))
    return judged(
      'markdown-negotiation-vary',
      COULDNT_CHECK,
      'collection.unreadable',
      [ask],
      { details: { cause: failureReason(ask) } },
    );
  // Real Markdown, as the method counts it: readiness.example.com's text/plain Markdown
  // passes.
  const markdown = servesMarkdown(ask) && body(ask).trim();
  if (!markdown || mediaType(entry) !== 'text/html')
    return judged(
      'markdown-negotiation-vary',
      FAILED,
      'vary.no_negotiation',
      [ask, entry],
      {
        details: { type: mediaType(ask) || 'none' },
      },
    );
  const vary = ask.response.headers
    .filter((h) => h.name === 'vary')
    .flatMap((h) => h.value.split(','))
    .map((v) => v.trim().toLowerCase());
  return judged(
    'markdown-negotiation-vary',
    vary.includes('accept') ? PASSED : warning(0),
    vary.includes('accept') ? 'vary.accept' : 'vary.missing',
    [ask],
    { details: { vary: vary.join(', ') || 'none' } },
  );
};

export const markdownUrlFallback: Check = ({ bundle }) => {
  const index = rootFile(bundle, '/index.md');
  if (!index)
    return judged(
      'markdown-url-fallback',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
      unanswered(bundle, '/index.md'),
    );
  const cause = index.state === 'missing' ? null : unavailable(index);
  if (cause)
    return judged(
      'markdown-url-fallback',
      COULDNT_CHECK,
      'collection.unreadable',
      [index],
      {
        details: { cause },
      },
    );
  if (!servesMarkdown(index))
    return judged('markdown-url-fallback', FAILED, 'md_fallback.no_index', [
      index,
    ]);
  // The .md twin of each content page the scan read.
  const twins = readablePages(bundle).flatMap((page) => {
    const url = new URL(page.finalUrl);
    if (url.pathname === '/' || url.pathname.endsWith('.md')) return [];
    url.search = '';
    url.pathname += url.pathname.endsWith('/') ? 'index.md' : '.md';
    const twin = pageFor(bundle, url.href);
    return twin && twin.state !== 'truncated' ? [twin] : [];
  });
  const missing = twins.filter((o) => !servesMarkdown(o));
  const details = {
    twins: twins.length,
    missing: missing.length,
    url: missing[0]?.requestedUrl ?? '',
  };
  return judged(
    'markdown-url-fallback',
    twins.length && !missing.length ? PASSED : warning(1),
    twins.length && !missing.length
      ? 'md_fallback.everywhere'
      : 'md_fallback.homepage_only',
    [index, ...missing],
    { details },
  );
};

/** How one host answers its made-up address, on the method's 0-2 scale. */
type NotFound =
  | {
      readonly kind: 'judged';
      readonly score: 0 | 1 | 2;
      readonly reason: ReasonCode;
      readonly status: number;
      readonly evidence: readonly Observation[];
    }
  | {
      readonly kind: 'unread';
      readonly cause: string;
      readonly evidence: readonly Observation[];
    };

/**
 * A Markdown body that explains itself in at least 20 characters, whatever
 * the status it came with: typed text/markdown, or text that opens with a
 * heading or frontmatter and is not a web page.
 */
function markdownBody(o: Observation): boolean {
  const text = o.response.text ?? '';
  const type = mediaType(o);
  return (
    text.trim().length >= NOT_FOUND_MARKDOWN_CHARACTERS &&
    (type === 'text/markdown' ||
      (type === 'text/plain' && /^\s*(?:#\s|---\r?\n)/u.test(text)))
  );
}

/**
 * One host's made-up address, asked as a normal request and for Markdown:
 * 404/410 with a Markdown body in either answer is 2, a bare 404/410 is 1, a
 * 401 or 403 is 1 (a non-200 signal), 200 with a Markdown not-found body is 1
 * (a soft 404), 200 with a page is 0. The method calls a WAF challenge not
 * applicable; the scan has no way to tell a challenge page from any other
 * 403, so one ranks as a 403.
 */
function notFoundOn(reads: readonly Observation[]): NotFound {
  const [first] = reads;
  if (!first)
    return { kind: 'unread', cause: 'collection.not_observed', evidence: [] };
  const refused = reads.find((o) => o.reasonCode?.startsWith('destination.'));
  if (refused?.reasonCode)
    return { kind: 'unread', cause: refused.reasonCode, evidence: reads };
  const status = first.response.status ?? 0;
  const judgedAs = (score: 0 | 1 | 2, reason: ReasonCode): NotFound => ({
    kind: 'judged',
    score,
    reason,
    status,
    evidence: reads,
  });
  if (first.state === 'missing' || [404, 410].includes(status))
    return reads.some(markdownBody)
      ? judgedAs(2, 'not_found.markdown')
      : judgedAs(1, 'not_found.status_only');
  if ([401, 403].includes(status)) return judgedAs(1, 'not_found.refused');
  const cause = unavailable(first);
  if (cause) return { kind: 'unread', cause, evidence: reads };
  if (successful(first))
    return reads.some(markdownBody)
      ? judgedAs(1, 'not_found.soft_markdown')
      : judgedAs(0, 'not_found.soft');
  return {
    kind: 'unread',
    cause: `access.http_${String(status)}`,
    evidence: reads,
  };
}

export const agentFriendly404: Check = ({ bundle }) => {
  const reads = madeUpReads(bundle);
  const site = landedOrigin(bundle);
  const byHost = new Map<string, Observation[]>();
  for (const o of reads) {
    const origin = new URL(o.requestedUrl).origin;
    byHost.set(origin, [...(byHost.get(origin) ?? []), o]);
  }
  if (!byHost.size)
    return judged(
      'agent-friendly-404',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
    );
  // The site and, when the scan found one, its docs host: the lower counts.
  const hosts = [...byHost.entries()].map(([origin, own]) => ({
    origin,
    result: notFoundOn(own),
  }));
  const unread = hosts.find((h) => h.result.kind === 'unread');
  if (unread?.result.kind === 'unread')
    return judged(
      'agent-friendly-404',
      COULDNT_CHECK,
      'collection.unreadable',
      [...unread.result.evidence],
      { details: { cause: unread.result.cause } },
    );
  const scored = hosts.flatMap((h) =>
    h.result.kind === 'judged' ? [{ origin: h.origin, ...h.result }] : [],
  );
  const lowest = scored.reduce<(typeof scored)[number] | undefined>(
    (low, h) =>
      !low ||
      h.score < low.score ||
      (h.score === low.score && h.origin === site)
        ? h
        : low,
    undefined,
  );
  if (!lowest)
    return judged(
      'agent-friendly-404',
      COULDNT_CHECK,
      'collection.not_observed',
      [],
    );
  return judged(
    'agent-friendly-404',
    lowest.score === 2 ? PASSED : lowest.score === 1 ? warning(1) : FAILED,
    lowest.reason,
    [...lowest.evidence],
    {
      details: {
        status: lowest.status,
        url: lowest.evidence[0]?.requestedUrl ?? '',
      },
    },
  );
};

export const trustAnchors: Check = (input) => {
  const read = readEntry(input, 'trust-anchors');
  if ('blocked' in read) return read.blocked;
  const origin = landedOrigin(input.bundle);
  const found: string[] = [];
  const evidence: Observation[] = [];
  for (const page of TRUST_PAGES) {
    const o = pageFor(input.bundle, `${origin}/${page}`);
    if (!o) continue;
    evidence.push(o);
    // A page served to agents as text (readiness.example.com answers ChatGPT-User with
    // Markdown) counts by its text, as a web page counts by what it shows.
    const text = !successful(o)
      ? ''
      : mediaType(o) === 'text/html'
        ? pageFacts(body(o), o.finalUrl).text
        : ['text/plain', 'text/markdown'].includes(mediaType(o))
          ? body(o).trim()
          : '';
    if (text.length >= TRUST_PAGE_CHARACTERS) found.push(page);
  }
  if (!evidence.length)
    return judged('trust-anchors', COULDNT_CHECK, 'collection.not_observed', [
      read.entry,
    ]);
  const details = {
    found: found.join(', ') || 'none',
    missing: TRUST_PAGES.filter((p) => !found.includes(p)).join(', '),
  };
  return judged(
    'trust-anchors',
    found.length === TRUST_PAGES.length
      ? PASSED
      : found.length
        ? scaledWarning('trust-anchors', 1, 2)
        : FAILED,
    found.length === TRUST_PAGES.length
      ? 'trust.all'
      : found.length
        ? 'trust.some'
        : 'trust.none',
    evidence.length ? evidence : [read.entry],
    { details },
  );
};

export const pricingInfo: Check = (input) => {
  const read = readEntry(input, 'pricing-info');
  if ('blocked' in read) return read.blocked;
  const page = pageFor(input.bundle, `${landedOrigin(input.bundle)}/pricing`);
  const priced = pricingEvidence(input.bundle, landedOrigin(input.bundle));
  if (priced)
    return judged(
      'pricing-info',
      PASSED,
      priced.kind === 'page' ? 'pricing.page' : 'pricing.offer_data',
      [priced.page],
      { details: { url: priced.page.finalUrl } },
    );
  const link = read.facts.links.find(
    (l) =>
      URL.canParse(l.href) &&
      (/pricing/iu.test(new URL(l.href).pathname) ||
        /\bpricing\b/iu.test(l.text)),
  );
  if (!link)
    return judged('pricing-info', FAILED, 'pricing.none', [
      read.entry,
      ...(page ? [page] : []),
    ]);
  if (PRICING_PATH.test(new URL(link.href).pathname) && !page)
    return judged(
      'pricing-info',
      COULDNT_CHECK,
      'collection.not_observed',
      [read.entry],
      {
        details: { url: link.href },
      },
    );
  // "Offers without a price or a pricing link give 1 point."
  return judged('pricing-info', warning(1), 'pricing.link_only', [read.entry], {
    details: { url: link.href },
  });
};

export const agentReadChecks: Partial<Record<CatalogId, Check>> = {
  'bot-detection': botDetection,
  'agent-crawler-reachability': agentCrawlerReachability,
  'agent-ua-markdown': agentUaMarkdown,
  'markdown-negotiation': markdownNegotiation,
  'markdown-negotiation-vary': markdownNegotiationVary,
  'markdown-url-fallback': markdownUrlFallback,
  'agent-friendly-404': agentFriendly404,
  'trust-anchors': trustAnchors,
  'pricing-info': pricingInfo,
};
