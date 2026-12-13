import { BRAND_SURFACE_KINDS } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import {
  hostOf,
  onSite,
  siteHost,
  withoutWww,
} from '@agentrail/contracts/site';

import { plainTextLines } from '../../../domain/plain-text.js';
import type {
  AlternativesProcessor,
  AlternativesQuestion,
  AlternativeValue,
  WordingQuestion,
} from '../../../ports/brand-research.js';
import type {
  Candidate,
  CompanyContext,
  EntityRef,
  Finding,
} from './candidate.js';
import { hostPathKey, MAX_WORDING_LENGTH } from './candidate.js';
import {
  readsProvider,
  readsProviderFor,
  researchCheckedFor,
} from './decider.js';
import { checkExcerpt } from './extraction.js';
import type { HeldKey } from './gaps.js';
import type { LineUnderstanding, ProfileProduct } from './lists.js';
import { namesCompany } from './lists.js';

/**
 * Outside research: code builds one alternatives
 * question per line and one wording question per situation from the
 * record, and checks every value a provider returns against the page we
 * captured. No model decides what is asked or what is kept. Pure.
 */

/** What an alternatives answer states, for the decider's keys. */
export const ALTERNATIVES_STATES: readonly HeldKey[] = [
  'competitor:name',
  'competitor:alias',
  'competitor:competes_with',
];

/** What a wording answer states. */
export const WORDING_STATES: readonly HeldKey[] = ['situation:wording'];

/** A top line and what the site reader said of it. */
export interface OutsideLine {
  readonly product: ProfileProduct;
  readonly understanding: LineUnderstanding;
}

export interface PlannedAlternatives {
  readonly stepId: string;
  readonly line: EntityRef;
  readonly question: AlternativesQuestion;
}

export interface PlannedWording {
  readonly stepId: string;
  readonly situation: EntityRef;
  readonly question: WordingQuestion;
}

export interface OutsideQuestions {
  readonly alternatives: readonly PlannedAlternatives[];
  /** The wording questions to send. */
  readonly wordings: readonly PlannedWording[];
  /**
   * Situations whose built query names the company: not sent, since a
   * query naming the product finds the product's own marketing. Counted.
   */
  readonly namingQueries: readonly EntityRef[];
}

/**
 * The wording query's fixed words with the situation's three values put in: it describes the pages wanted, says nothing negative, and
 * leaves the topic out when the line has no category.
 */
export function wordingQuery(input: {
  readonly situation: string;
  readonly wants: string;
  readonly category: string | null;
}): string {
  return [
    `Forum threads, community posts, issue reports and question-and-answer pages where someone describes this problem in their own words and asks what to use or do: ${input.situation.trim().replace(/[.\s]+$/, '')}.`,
    `They want ${input.wants.trim().replace(/[.\s]+$/, '')}.`,
    ...(input.category === null ? [] : [`Topic: ${input.category.trim()}.`]),
  ].join(' ');
}

/**
 * One alternatives question per line and one wording question per
 * situation of those lines. A line with no situation is asked
 * with its name, quoted line and category; a line with no category with
 * its name and quoted line.
 */
export function outsideQuestions(input: {
  readonly company: CompanyContext;
  readonly lines: readonly OutsideLine[];
  /** The company's names (`companyNames`). */
  readonly names: ReadonlySet<string>;
  /** The processor the alternatives question runs on (configuration). */
  readonly processor: AlternativesProcessor;
}): OutsideQuestions {
  const company = { name: input.company.name, domain: input.company.domain };
  const alternatives = input.lines.map(
    ({ product, understanding }): PlannedAlternatives => ({
      stepId: `alternatives:${product.key}`,
      line: { kind: 'product', key: product.key },
      question: {
        company,
        line: {
          key: product.key,
          name: product.name,
          description: product.line,
          category: understanding.category?.category ?? null,
          need: understanding.category?.need ?? null,
        },
        situations: understanding.situations.map(({ text }) => text),
        otherLines: input.lines
          .filter((other) => other.product.key !== product.key)
          .map((other) => other.product.name),
        namedProduct: null,
        lines: [],
        processor: input.processor,
      },
    }),
  );
  const wordings: PlannedWording[] = [];
  const namingQueries: EntityRef[] = [];
  for (const { understanding } of input.lines)
    for (const situation of understanding.situations) {
      const entity: EntityRef = { kind: 'situation', key: situation.key };
      const query = wordingQuery({
        situation: situation.text,
        wants: situation.wants,
        category: understanding.category?.category ?? null,
      });
      if (namesCompany(query, input.names)) {
        namingQueries.push(entity);
        continue;
      }
      wordings.push({
        stepId: `wording:${situation.key}`,
        situation: entity,
        question: {
          query,
          situation: situation.text,
          excludeDomain: input.company.domain,
        },
      });
    }
  return { alternatives, wordings, namingQueries };
}

/**
 * Run feedback's one name: the alternatives question once, with
 * the name given and every line listed, so the answer says which line it
 * is weighed against.
 */
const NON_COMPETITOR_FEEDBACK_DOMAINS = new Set([
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'npmjs.com',
  'npmjs.org',
  'pypi.org',
  'crates.io',
  'rubygems.org',
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'reddit.com',
  'stackoverflow.com',
  'stackexchange.com',
  'youtube.com',
  'medium.com',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'wikipedia.org',
  'docs.rs',
  'mozilla.org',
  'w3.org',
]);

/**
 * External registrable domains cited or visited by a simulation run that can
 * be verified directly as a candidate competitor homepage without requiring a
 * cold Parallel lookup.
 */
export function directRunFeedbackDomains(input: {
  readonly citedHosts: readonly string[];
  readonly company: CompanyContext;
  readonly ownDomains: ReadonlySet<string>;
}): string[] {
  const domains = new Set<string>();
  for (const host of input.citedHosts) {
    const domain = registrableDomain(host.trim(), { privateSuffixes: true });
    if (
      domain === null ||
      domain === input.company.domain ||
      input.ownDomains.has(domain) ||
      NON_COMPETITOR_FEEDBACK_DOMAINS.has(domain)
    )
      continue;
    domains.add(domain);
  }
  return [...domains];
}

export function runFeedbackQuestion(input: {
  readonly company: CompanyContext;
  readonly lines: readonly OutsideLine[];
  readonly name: string;
  readonly processor: AlternativesProcessor;
}): AlternativesQuestion {
  return {
    company: { name: input.company.name, domain: input.company.domain },
    line: null,
    situations: [],
    otherLines: [],
    namedProduct: input.name,
    lines: input.lines.map(({ product }) => product.name),
    processor: input.processor,
  };
}

/**
 * Which of the competitors research found under a run's chosen name the
 * run is a source for. Several products can share a name across different domains.
 * Crediting each made one run a source for three competitors (2026-11-21). A lone
 * competitor under the name is credited, as before, whatever the cited line
 * names: a `github.com/...` link or a file name (`README.md`) does not say
 * the agent meant another product. When several share the name, the run
 * credits the one whose registrable domain is a site the cited line names,
 * and none when that line names no site, or none or several of them match
 * (decided 2026-11-23). Pure.
 */
export function runCredit(input: {
  /** The competitor keys whose name is the chosen name. */
  readonly domains: readonly string[];
  /** The sites the final answer's cited line names. */
  readonly citedHosts: readonly string[];
}):
  | { readonly kind: 'credited'; readonly domain: string }
  | {
      readonly kind: 'none';
      readonly reason:
        | 'no_competitor'
        | 'no_cited_match'
        | 'several_cited_match'
        | 'several_uncited';
    } {
  const { domains, citedHosts } = input;
  const [first] = domains;
  if (first === undefined) return { kind: 'none', reason: 'no_competitor' };
  if (domains.length === 1) return { kind: 'credited', domain: first };
  if (citedHosts.length === 0)
    return { kind: 'none', reason: 'several_uncited' };
  const cited = new Set(
    citedHosts.flatMap((host) => {
      const domain = registrableDomain(host, { privateSuffixes: true });
      return domain === null ? [] : [domain];
    }),
  );
  const matched = domains.filter((key) => {
    const domain = registrableDomain(key, { privateSuffixes: true });
    return domain !== null && cited.has(domain);
  });
  const [one] = matched;
  if (one === undefined) return { kind: 'none', reason: 'no_cited_match' };
  return matched.length === 1
    ? { kind: 'credited', domain: one }
    : { kind: 'none', reason: 'several_cited_match' };
}

/**
 * A full run's `reads` keys for the questions it put, answered or not. A question with no key configured, one that failed and a
 * wording query left unsent all count as put: each line's and situation's
 * stored values stand until a question about them answers.
 */
export function outsideReads(questions: OutsideQuestions): string[] {
  return [
    ...questions.alternatives.flatMap(({ line }) =>
      ALTERNATIVES_STATES.map((held) =>
        readsProviderFor('parallel', held, line),
      ),
    ),
    ...[
      ...questions.wordings.map(({ situation }) => situation),
      ...questions.namingQueries,
    ].flatMap((situation) =>
      WORDING_STATES.map((held) => readsProviderFor('exa', held, situation)),
    ),
  ];
}

/**
 * A full run that could not tell which lines it has (the profile was not
 * reached or its answer was lost): no question was built, and none of the
 * stored alternatives or wordings is retired.
 */
export function outsideUnreached(): string[] {
  return [
    ...ALTERNATIVES_STATES.map((held) => readsProvider('parallel', held)),
    ...WORDING_STATES.map((held) => readsProvider('exa', held)),
  ];
}

/**
 * A full run whose site reader's answer was lost: each line is still asked
 * for its alternatives (by its name and quoted line), but its situations
 * are not known this run, so no stored wording is retired.
 */
export function wordingsUnreached(): string[] {
  return WORDING_STATES.map((held) => readsProvider('exa', held));
}

/** Why the checker dropped a value. */
export type OutsideDropReason =
  | 'page_not_read'
  | 'no_excerpt'
  | 'excerpt_not_found'
  | 'not_about_company'
  | 'homepage_not_verified'
  | 'own_page'
  | 'names_company'
  | 'same_name_other_domain'
  | 'not_a_sentence'
  | 'wording_too_long';

export interface OutsideDrop {
  readonly provider: 'parallel' | 'exa';
  readonly reason: OutsideDropReason;
}

/** A page the run captured and read, as the checker reads it. */
export interface ReadPage {
  readonly url: string;
  readonly finalUrl: string;
  readonly captureId: string;
  /** The stored bytes as text, before any Markdown or HTML is removed. */
  readonly raw: string;
  /**
   * The text the quote check reads: the page without edge markers, an HTML
   * page as Markdown (`pageTextOf`), as an own-site quote is checked.
   */
  readonly text: string;
  /**
   * The same text without the page's `<title>` line: what the page itself
   * says, which a title must be found in to be a person's words.
   */
  readonly body: string;
}

/**
 * The website's own host with a leading `www.` taken off: `build.example.com`
 * for `https://www.build.example.com/`, `kitchen.example.org` for Larder
 * Kitchen.
 */
export function websiteHost(websiteUrl: string): string {
  // The stored website's own host, as `normalizeWebsite` accepted it, even
  // where `hostOf` finds no DNS name in it.
  return withoutWww(new URL(websiteUrl).hostname.toLowerCase());
}

/**
 * Whether a page's text holds the website's host as a host of its own, or
 * as the end of one of its sub-domains: `app.build.example.com` holds
 * `build.example.com`; `mybuild.example.com` does not, nor does `gigs.example.com`
 * hold `gigs.example.org`.
 */
export function holdsHost(raw: string, host: string): boolean {
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9-])${escaped}(?![a-z0-9-]|\\.[a-z0-9-])`).test(
    raw.toLowerCase(),
  );
}

/** The page is the company's own: on its website's host or under it. */
function ownPage(page: ReadPage, host: string): boolean {
  return onSite(page.url, host) || onSite(page.finalUrl, host);
}

/**
 * An alternative's maker page, when the answer gives one on its maker's own
 * domain with a path: its key from the start (the page's host and path),
 * so it is verified and named on its own, never merged with another
 * product of the same maker (GitHub-hosted runners beside a GitHub Actions
 * the company's own pages name). A page on another site, on the company's
 * own, or at a site's root is no maker page.
 */
export function makerPage(
  value: Pick<AlternativeValue, 'domain' | 'page'>,
  company: CompanyContext,
): { key: string; domain: string; page: string } | null {
  const domain = registrableDomain(value.domain.trim(), {
    privateSuffixes: true,
  });
  const { page } = value;
  if (
    domain === null ||
    domain === company.domain ||
    page === null ||
    !URL.canParse(page) ||
    registrableDomain(page, { privateSuffixes: true }) !== domain
  )
    return null;
  const key = hostPathKey(page);
  return key === null || !key.includes('/') ? null : { key, domain, page };
}

/**
 * The host an alternative was given on when it is a sub-domain of a bigger
 * company's site (firebase.google.com, aws.amazon.com): a product of that
 * company, which its own homepage may name where the bigger company's does
 * not. Null for a site of its own (dockyard.example.org, www.dockyard.example.org).
 */
export function subdomainHost(
  value: Pick<AlternativeValue, 'domain'>,
): string | null {
  const host = siteHost(value.domain);
  if (host === null) return null;
  const domain = registrableDomain(host, { privateSuffixes: true });
  return domain === null || host === domain ? null : host;
}

/**
 * Where an alternative given with more than its maker's domain is checked,
 * and the key its candidates carry until it is: its maker page's, else its
 * sub-domain host. Null for an alternative given only by a domain of its
 * own, which stays in its domain's group.
 */
export function alternativeSite(
  value: Pick<AlternativeValue, 'name' | 'domain' | 'page'>,
  company: CompanyContext,
): {
  key: string;
  domain: string;
  host: string | null;
  page: string | null;
} | null {
  const domain = registrableDomain(value.domain.trim(), {
    privateSuffixes: true,
  });
  if (domain === null || domain === company.domain) return null;
  const maker = makerPage(value, company);
  // A sub-domain of the alternative's own company (app.posthog.com for
  // PostHog) is that company's site, keyed by its domain as before; only a
  // product named apart from its maker (Firebase on google.com) is keyed by
  // its host.
  const label = (domain.split('.')[0] ?? '').replace(/[^\p{L}\p{N}]+/gu, '');
  const ownCompany =
    value.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') === label;
  const host = ownCompany ? null : subdomainHost(value);
  if (maker === null && host === null) return null;
  return {
    key: maker?.key ?? host ?? domain,
    domain,
    host,
    page: maker?.page ?? null,
  };
}

/** An alternatives answer as asked: its line, or null for run feedback. */
export interface AlternativesAnswer {
  readonly line: EntityRef | null;
  readonly values: readonly AlternativeValue[];
}

/** The order in which a source got furthest, for the reason it is dropped. */
const PROGRESS: readonly OutsideDropReason[] = [
  'page_not_read',
  'excerpt_not_found',
  'not_about_company',
  'same_name_other_domain',
];

/**
 * The hosts a page links or writes an address at: after `//` in a URL or
 * after `@` in an email address (`https://www.gigs.example.net/`,
 * `team@gigs.example.net`). A bare dotted word is not one: `buildrunner.png`, an
 * image's file name, is not a company's site.
 */
const HOST = /(?:\/\/|@)((?:[a-z0-9-]+\.)+[a-z]{2,})(?![a-z0-9-])/g;

/** The hosts a page links or writes an address at, lowercased. */
export function linkedHosts(raw: string): string[] {
  return [
    ...new Set(
      [...raw.toLowerCase().matchAll(HOST)].flatMap(([, host]) =>
        host === undefined ? [] : [host],
      ),
    ),
  ];
}

/**
 * Whether a page links or names a host of another company that goes by one
 * of this company's names (gigs.example.net for JobBoard at gigs.example.org): a
 * page that only names the company is then about the other one.
 */
function namesOtherCompany(
  raw: string,
  names: ReadonlySet<string>,
  company: CompanyContext,
  ownDomains: ReadonlySet<string>,
  /** Where the page was asked for and where it ended. */
  servedFrom: readonly string[],
): boolean {
  const served = servedFrom.flatMap((url) => {
    const host = hostOf(url);
    return host === null ? [] : [host];
  });
  for (const host of [...served, ...linkedHosts(raw)]) {
    const site = registrableDomain(host, { privateSuffixes: true });
    const owner = registrableDomain(host, { privateSuffixes: false });
    if (site === null || owner === null) continue;
    // The company's own other domains (mail.example.net for Mailer, its projects'
    // project.example.com for Dbcloud) are never a different company
    // of the same name. A host on a shared platform domain is named by who
    // registered that domain (dbcloud.example.net), not by the site on it.
    if (
      [site, owner].some(
        (domain) => domain === company.domain || ownDomains.has(domain),
      )
    )
      continue;
    const label = (owner.split('.')[0] ?? '').replace(/[^\p{L}\p{N}]+/gu, '');
    if (names.has(label)) return true;
  }
  return false;
}

/**
 * The first source whose page was read, holds one of its excerpts, and is
 * the company's own, holds its website's host, or names the company and
 * no same-named company's domain;
 * else why the furthest source failed.
 */
function keptSource(
  /** The alternative's name: a found excerpt naming it is the sentence kept. */
  name: string,
  sources: AlternativeValue['sources'],
  pages: ReadonlyMap<string, ReadPage>,
  about: {
    readonly host: string;
    readonly names: ReadonlySet<string>;
    readonly company: CompanyContext;
    readonly ownDomains: ReadonlySet<string>;
    /** Full discovery requires the page to name the company; run_feedback does not. */
    readonly requireCompanyMention: boolean;
  },
):
  | { readonly kind: 'kept'; readonly page: ReadPage; readonly excerpt: string }
  | { readonly kind: 'dropped'; readonly reason: OutsideDropReason } {
  let furthest = 0;
  for (const source of sources) {
    const page = pages.get(source.url);
    if (page === undefined) continue;
    const found = source.excerpts.filter(
      (text) => checkExcerpt(page.text, text).located,
    );
    // The sentence that names the alternative says why it is weighed; the
    // first found may be a heading ("## The 10 Buildrunner alternatives").
    const naming = new Set(
      [name, name.split(/\s+/)[0] ?? ''].map((part) =>
        part.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''),
      ),
    );
    naming.delete('');
    const names = found.filter((text) => namesCompany(text, naming));
    const excerpt =
      names.find(
        (text) => wholeSentences(text) && !text.trimStart().startsWith('#'),
      ) ??
      names.find((text) => !text.trimStart().startsWith('#')) ??
      found[0];
    if (excerpt === undefined) {
      furthest = Math.max(furthest, 1);
      continue;
    }
    if (!about.requireCompanyMention) return { kind: 'kept', page, excerpt };
    if (ownPage(page, about.host) || holdsHost(page.raw, about.host))
      return { kind: 'kept', page, excerpt };
    // A page that names the company though it never holds its host
    // (RapidCI's comparison names "Buildrunner", never buildrunner.example):
    // kept, as decided (2026-11-20), unless it names a same-named
    // company's domain. A page about another company of the same name that
    // names no domain passes: the accepted price of keeping these.
    if (!namesCompany(page.text, about.names)) {
      furthest = Math.max(furthest, 2);
      continue;
    }
    if (
      namesOtherCompany(
        page.raw,
        about.names,
        about.company,
        about.ownDomains,
        [page.url, page.finalUrl],
      )
    ) {
      furthest = Math.max(furthest, 3);
      continue;
    }
    return { kind: 'kept', page, excerpt };
  }
  return { kind: 'dropped', reason: PROGRESS[furthest] ?? 'page_not_read' };
}

/**
 * The alternatives a run keeps. A value is kept when one of its
 * sources' pages was read, one of that source's excerpts is found in the
 * page, and the page is the company's own, holds its website's host as
 * text, or names the company and no same-named company's domain; and its
 * domain is not the company's. Its homepage naming it is
 * checked after the homepage is captured (`verifyCompetitors`). Each kept
 * value is a competitor named by its domain, linked to the line it was
 * asked about, with the excerpt found as its sentence.
 */
export function checkAlternatives(input: {
  readonly company: CompanyContext;
  readonly host: string;
  /** The company's names (`companyNames`). */
  readonly names: ReadonlySet<string>;
  /** The company's other domains its own surfaces are on (`ownDomains`). */
  readonly ownDomains: ReadonlySet<string>;
  readonly answers: readonly AlternativesAnswer[];
  /** Run feedback: each line's name to its entity. */
  readonly lineNames: ReadonlyMap<string, EntityRef>;
  readonly pages: ReadonlyMap<string, ReadPage>;
}): { candidates: Candidate[]; dropped: OutsideDrop[] } {
  const candidates: Candidate[] = [];
  const dropped: OutsideDrop[] = [];
  const drop = (reason: OutsideDropReason) =>
    dropped.push({ provider: 'parallel', reason });
  for (const answer of input.answers)
    for (const value of answer.values) {
      const line =
        answer.line ??
        (value.line === null ? undefined : input.lineNames.get(value.line));
      const domain = registrableDomain(value.domain.trim(), {
        privateSuffixes: true,
      });
      if (line === undefined || domain === null) {
        drop('not_about_company');
        continue;
      }
      if (domain === input.company.domain) {
        drop('own_page');
        continue;
      }
      if (!value.sources.some(({ excerpts }) => excerpts.length > 0)) {
        drop('no_excerpt');
        continue;
      }
      const kept = keptSource(value.name, value.sources, input.pages, {
        host: input.host,
        names: input.names,
        company: input.company,
        ownDomains: input.ownDomains,
        requireCompanyMention: answer.line !== null,
      });
      if (kept.kind === 'dropped') {
        drop(kept.reason);
        continue;
      }
      const source = {
        kind: 'research',
        captureId: kept.page.captureId,
        url: kept.page.url,
        provider: 'parallel',
        confidence: value.confidence,
        excerpt: { text: kept.excerpt, located: true },
      } as const;
      const entity: EntityRef = {
        kind: 'competitor',
        key: alternativeSite(value, input.company)?.key ?? domain,
      };
      candidates.push(
        {
          entity,
          attribute: 'name',
          value: { text: value.name.trim() },
          link: null,
          source,
        },
        {
          entity,
          attribute: 'competes_with',
          value: { why: value.why.trim() },
          link: line,
          source,
        },
      );
    }
  return { candidates, dropped };
}

/** A wording search's answer for one situation. */
export interface WordingAnswer {
  readonly situation: EntityRef;
  readonly results: readonly {
    readonly url: string;
    /** The page's title as the search gave it; null when it gave none. */
    readonly title: string | null;
    readonly passages: readonly string[];
  }[];
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** A highlight starts at a sentence and contains no unfinished segment. */
export function wholeSentences(passage: string): boolean {
  const text = sentenceText(passage);
  if (
    !/^[\p{Open_Punctuation}\p{Initial_Punctuation}"'`]?[\p{Lu}\p{Lt}\p{Lo}\p{N}]/u.test(
      text,
    )
  )
    return false;
  for (const { segment } of sentences.segment(text)) {
    const ending = segment
      .trimEnd()
      .replace(/[\p{Close_Punctuation}\p{Final_Punctuation}"'`]+$/u, '');
    if (!/\p{Sentence_Terminal}$/u.test(ending) || ending.endsWith('...'))
      return false;
  }
  return true;
}

/** The visible wording, without Markdown formatting, a speaker label or a trailing emoji. */
export function sentenceText(passage: string): string {
  const quote = passage.trim().replace(/^(?:>\s*)?\*\*[^*\s]+\*\*\s+/u, '');
  return plainTextLines(quote)
    .join('\n')
    .replace(/\s*\p{Extended_Pictographic}+$/u, '')
    .trim();
}

/**
 * A search result's title and each shorter version of it cut at a " · " or
 * " | " from the right, longest first: the first one the page's own text
 * holds is the person's words. "Seeking advice for shortening job queue
 * times · actions/actions-runner-controller · Discussion #2651 · GitHub"
 * comes down to "Seeking advice for shortening job queue times"; "Is grep |
 * sort faster than sort | uniq?" stays whole where the page says it whole.
 */
export function titleWords(title: string): string[] {
  const parts = title.trim().split(/(\s+[·|]\s+)/u);
  const versions: string[] = [];
  for (let end = parts.length; end > 0; end -= 2)
    versions.push(parts.slice(0, end).join('').trim());
  return versions.filter((version) => version !== '');
}

/** A title that is a repository's path ("roybotbot/automated-slack-faq"). */
const REPOSITORY_PATH = /^[\w.-]+\/[\w.-]+$/u;

function checkWordingTitle(
  title: string,
  reads: readonly ReadPage[],
): { readonly words: string; readonly page: ReadPage } | OutsideDropReason {
  const text = title.trim();
  if (text.length > MAX_WORDING_LENGTH) return 'wording_too_long';
  if (REPOSITORY_PATH.test(text)) return 'not_a_sentence';
  for (const words of titleWords(text)) {
    const page = reads.find((read) => checkExcerpt(read.body, words).located);
    if (page !== undefined) return { words, page };
  }
  return 'excerpt_not_found';
}

/**
 * The wording pages whose title and highlights are none of them found in our
 * read of the page (a page built in the browser, a page refused): read again
 * as the search provider's own copy before the check.
 */
export function wordingPagesToCopy(
  answers: readonly WordingAnswer[],
  pages: ReadonlyMap<string, ReadPage>,
): string[] {
  const urls = new Set<string>();
  for (const { results } of answers)
    for (const { url, title, passages } of results) {
      if (title === null && passages.length === 0) continue;
      const page = pages.get(url);
      const found =
        page !== undefined &&
        ((title !== null &&
          titleWords(title).some(
            (words) => checkExcerpt(page.body, words).located,
          )) ||
          passages.some((text) => checkExcerpt(page.text, text).located));
      if (!found) urls.add(url);
    }
  return [...urls];
}

/**
 * The wordings a run keeps: a result's
 * title when it is found in the page (an issue or thread title is how a
 * person worded it), and each highlight that is whole sentences and found
 * in the page; the page is our read of it, else the search provider's own
 * copy. Never on the company's own page, never naming the company.
 */
export function checkWordings(input: {
  readonly company: CompanyContext;
  readonly names: ReadonlySet<string>;
  readonly answers: readonly WordingAnswer[];
  readonly pages: ReadonlyMap<string, ReadPage>;
  /** The search provider's own copies of pages, by address. */
  readonly copies: ReadonlyMap<string, ReadPage>;
}): { candidates: Candidate[]; dropped: OutsideDrop[] } {
  const candidates: Candidate[] = [];
  const dropped: OutsideDrop[] = [];
  const drop = (reason: OutsideDropReason) =>
    dropped.push({ provider: 'exa', reason });
  for (const answer of input.answers)
    for (const result of answer.results) {
      const reads = [
        input.pages.get(result.url),
        input.copies.get(result.url),
      ].filter((page): page is ReadPage => page !== undefined);
      if (result.title === null && result.passages.length === 0) continue;
      const [first] = reads;
      if (first === undefined) {
        drop('page_not_read');
        continue;
      }
      if (
        registrableDomain(first.url, { privateSuffixes: true }) ===
          input.company.domain ||
        registrableDomain(first.finalUrl, { privateSuffixes: true }) ===
          input.company.domain
      ) {
        drop('own_page');
        continue;
      }
      const keep = (text: string, page: ReadPage, excerpt: string) => {
        if (namesCompany(text, input.names)) {
          drop('names_company');
          return;
        }
        candidates.push({
          entity: answer.situation,
          attribute: 'wording',
          value: { text },
          link: null,
          source: {
            kind: 'research',
            captureId: page.captureId,
            url: page.url,
            provider: 'exa',
            confidence: null,
            excerpt: { text: excerpt, located: true },
          },
        });
      };
      // The title, or the longest version of it the page's own text holds.
      // A code host's "owner/repo" title is a project's name, not words.
      if (result.title !== null) {
        const title = checkWordingTitle(result.title, reads);
        if (typeof title === 'string') drop(title);
        else keep(title.words, title.page, title.words);
      }
      for (const passage of result.passages) {
        if (passage.length > MAX_WORDING_LENGTH) {
          drop('wording_too_long');
          continue;
        }
        if (!wholeSentences(passage)) {
          drop('not_a_sentence');
          continue;
        }
        const page = reads.find(
          (read) => checkExcerpt(read.text, passage).located,
        );
        if (page === undefined) {
          drop('excerpt_not_found');
          continue;
        }
        keep(sentenceText(passage), page, passage);
      }
    }
  return { candidates, dropped };
}

/**
 * The scoped `researchCheckedFor` keys of the questions that answered, once
 * each value with a page had one of its pages read and each result with a
 * passage had its page read: a source that could not be read
 * retires nothing. Run feedback checks nothing: its
 * question is about one name, not a line's list.
 */
export function outsideChecked(input: {
  readonly alternatives: readonly AlternativesAnswer[];
  readonly wordings: readonly WordingAnswer[];
  readonly pages: ReadonlyMap<string, ReadPage>;
  /** The search provider's own copies of pages, read as ours were. */
  readonly copies: ReadonlyMap<string, ReadPage>;
}): string[] {
  const read = (url: string) => input.pages.has(url);
  const readOrCopied = (url: string) => read(url) || input.copies.has(url);
  return [
    ...input.alternatives.flatMap(({ line, values }) =>
      line !== null &&
      values.every(
        ({ sources }) =>
          sources.length === 0 || sources.some(({ url }) => read(url)),
      )
        ? ALTERNATIVES_STATES.map((held) =>
            researchCheckedFor('parallel', held, line),
          )
        : [],
    ),
    ...input.wordings.flatMap(({ situation, results }) =>
      results.every(
        ({ url, title, passages }) =>
          (title === null && passages.length === 0) || readOrCopied(url),
      )
        ? WORDING_STATES.map((held) =>
            researchCheckedFor('exa', held, situation),
          )
        : [],
    ),
  ];
}

/** The drops counted by provider and reason, for the run's one report. */
export function dropCounts(
  dropped: readonly OutsideDrop[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { provider, reason } of dropped) {
    const key = `${provider}:${reason}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** What a run's outside questions answered, before the checker. */
export interface OutsideAsked {
  readonly alternatives: readonly AlternativesAnswer[];
  readonly wordings: readonly WordingAnswer[];
  /** Wording questions left unsent because their query named the company. */
  readonly namingQueries: number;
}

/**
 * The values outside research dropped in one run, by provider and reason,
 * with no content: reported once so the share each rule drops is seen. Nothing is asked again: asking cannot make a page say it.
 */
export class OutsideResearchDroppedError extends Error {
  override readonly name = 'OutsideResearchDroppedError';

  constructor(readonly counts: Readonly<Record<string, number>>) {
    super(
      `Outside research dropped values: ${Object.entries(counts)
        .map(([key, count]) => `${key} ${String(count)}`)
        .join(', ')}`,
    );
  }
}

/**
 * Each alternative's own sub-domain host and maker page, by the key its
 * candidates carry (see `alternativeSite`): captured with the homepages,
 * and checked in that order before and after its maker's homepage.
 */
export function alternativeSites(
  outside: Pick<OutsideAsked, 'alternatives'>,
  company: CompanyContext,
): {
  key: string;
  domain: string;
  host: string | null;
  page: string | null;
}[] {
  const sites = new Map<
    string,
    NonNullable<ReturnType<typeof alternativeSite>>
  >();
  for (const { values } of outside.alternatives)
    for (const value of values) {
      const site = alternativeSite(value, company);
      if (site !== null && !sites.has(site.key)) sites.set(site.key, site);
    }
  return [...sites.values()];
}

/**
 * The candidates with each competitor's key replaced as verification
 * decided it: back to its maker's domain when the maker's homepage names it,
 * or to the page its maker page ended on after a redirect.
 */
export function rekeyCompetitors<T extends Candidate>(
  candidates: readonly T[],
  rekeyed: readonly (readonly [string, string])[],
): T[] {
  const keys = new Map(rekeyed);
  return candidates.map((candidate) => {
    const key =
      candidate.entity.kind === 'competitor'
        ? keys.get(candidate.entity.key)
        : undefined;
    return key === undefined
      ? candidate
      : { ...candidate, entity: { kind: 'competitor', key } };
  });
}

/**
 * The registrable domains of the company's own surfaces other than its
 * website's (mail.example.net, dbcloud.example.net): each surface that belongs to the
 * company or one of its products, as the record and this run hold them.
 */
export function ownDomains(
  facts: readonly Pick<Finding, 'entity' | 'attribute' | 'link'>[],
  company: CompanyContext,
): Set<string> {
  const domains = new Set<string>();
  for (const { entity, attribute, link } of facts) {
    if (
      attribute !== 'belongs_to' ||
      (link?.kind !== 'product' && link?.kind !== 'company') ||
      !BRAND_SURFACE_KINDS.some((kind) => kind === entity.kind)
    )
      continue;
    const domain = registrableDomain(entity.key, { privateSuffixes: true });
    if (domain !== null && domain !== company.domain) domains.add(domain);
  }
  return domains;
}
