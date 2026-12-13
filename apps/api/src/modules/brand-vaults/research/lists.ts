import {
  BRAND_SURFACE_KINDS,
  type BrandSurfaceKind,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { hostOf } from '@agentrail/contracts/site';

import { markdownLinks } from '../../../domain/plain-text.js';
import { quotedDocument } from '../../../prompts/brand-vaults/list-prompts.js';
import type { JobListerAnswer } from '../../../prompts/brand-vaults/job-lister.js';
import type { ProfileAnswer } from '../../../prompts/brand-vaults/profile.js';
import type { SiteReaderAnswer } from '../../../prompts/brand-vaults/site-reader.js';
import type { StepsAnswer } from '../../../prompts/brand-vaults/steps.js';
import {
  carriesCompanyName,
  hostPathKey,
  ownDocsName,
  slugKey,
  sourceUrl,
  type Candidate,
  type CandidateSource,
  entityIdentity,
  type CompanyContext,
  type CurrentFact,
  type EntityRef,
  type Finding,
} from './candidate.js';
import { keptCheck } from './documented-steps.js';
import {
  accessPathRef,
  aliasScope,
  checkExcerpt,
  companyRef,
} from './extraction.js';
import type { HeldKey } from './gaps.js';

/**
 * The research list questions' inputs and answers:
 * the company's own lists -- homepage, pricing page, documentation index,
 * sitemap titles -- read once, one model call per list, and each answer's
 * items turned into candidates that cite the document they came from with
 * an excerpt code looks for. Pure: the research service reads the texts and
 * the research function asks the model.
 */

/** One document a list question reads, with its text. */
export interface ListSource {
  /** The address the question quotes and the answer cites. */
  readonly url: string;
  /** Where the capture ended; an answer citing it is the same document. */
  readonly finalUrl: string;
  /** What the question is told it is: `homepage`, `pricing`, `docs_index`. */
  readonly label: string;
  readonly text: string;
  /** The candidate source a quote from it becomes, its excerpt unset. */
  readonly source: CandidateSource;
}

/** The documents as the list questions quote them, one after another. */
export function quoteSources(sources: readonly ListSource[]): string {
  return sources
    .map((source) =>
      quotedDocument({
        source: source.url,
        kind: source.label,
        text: source.text,
      }),
    )
    .join('\n\n');
}

function sameAddress(a: string, b: string): boolean {
  const strip = (url: string) => url.trim().replace(/\/+$/, '');
  return strip(a) === strip(b);
}

/**
 * The source an item citing `url` with `excerpt` becomes: the document it
 * names, with the excerpt as code found it or not (the verifier rejects one
 * it did not find). Undefined for an address none of the documents has: the
 * answer may only cite what it was given.
 */
export function citedSource(
  sources: readonly ListSource[],
  url: string,
  excerpt: string,
): CandidateSource | undefined {
  const cited = sources.find(
    (source) =>
      sameAddress(source.url, url) || sameAddress(source.finalUrl, url),
  );
  if (cited === undefined) return undefined;
  const checked = checkExcerpt(cited.text, excerpt);
  const { source } = cited;
  return source.kind === 'capture' || source.kind === 'private'
    ? { ...source, excerpt: checked }
    : source;
}

/**
 * A legal entity's name: a name that ends in a company form such as
 * "Software Inc", "Labs, Inc." or "Parcelbox AB". The site's own name is the
 * name and a legal name is always an alias, never the name.
 */
const LEGAL_FORM =
  /[\s,]+(inc|incorporated|llc|l\.l\.c|ltd|limited|gmbh|corp|corporation|plc|ab|oy|as|aps|sa|sas|sarl|srl|bv|nv|ag|kk|pty|pte|co)\.?$/iu;

export function isLegalName(text: string): boolean {
  return LEGAL_FORM.test(text.trim());
}

/** A name with case, spacing and punctuation gone: "Buildrunner." → "buildrunner". */
export function normalisedName(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Whether a sentence names the company: some run of its whole words, joined
 * as `normalisedName` joins them, is one of the company's names. So "Teams
 * moving to Mailer" names Mailer and "Buildrunner Software's runners" names
 * Buildrunner Software, but "emailers retried webhooks" does not name Mailer
 * and "teams that deploy daily" does not name Tailspin.
 */
export function namesCompany(
  sentence: string,
  names: ReadonlySet<string>,
): boolean {
  const words = sentence
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
  // No run of words longer than the longest name can be one: a page of
  // thousands of words is read in one pass, not one per start.
  const longest = Math.max(0, ...[...names].map((name) => name.length));
  return words.some((_, start) => {
    let joined = '';
    for (const word of words.slice(start, start + longest)) {
      joined += word;
      if (joined.length > longest) return false;
      if (names.has(joined)) return true;
    }
    return false;
  });
}

/**
 * The names the company goes by, normalised: the workspace's name, its
 * domain's label (`buildrunner` of buildrunner.example) and every name or alias
 * research gave the company.
 */
export function companyNames(
  company: CompanyContext,
  facts: readonly Pick<Finding, 'entity' | 'attribute' | 'value'>[],
): Set<string> {
  const names = new Set([
    normalisedName(company.name),
    normalisedName(company.domain.split('.')[0] ?? ''),
  ]);
  for (const fact of facts)
    if (
      fact.entity.kind === 'company' &&
      (fact.attribute === 'name' || fact.attribute === 'alias') &&
      typeof fact.value.text === 'string'
    ) {
      names.add(normalisedName(fact.value.text));
      // "Buildrunner Software Inc" names the company as "Buildrunner" too.
      names.add(normalisedName(fact.value.text.replace(LEGAL_FORM, '')));
    }
  names.delete('');
  return names;
}

/**
 * The key of the only product the facts name, or null when they name none
 * or several. A company that sells one line keeps that line as a product
 * under its own name: ParcelBox at parcelbox-sh.example.
 */
export function soleProductKey(
  facts: readonly Pick<Finding, 'entity' | 'attribute'>[],
): string | null {
  const keys = new Set(
    facts
      .filter(
        ({ entity, attribute }) =>
          entity.kind === 'product' && attribute === 'name',
      )
      .map(({ entity }) => entity.key),
  );
  const [only] = keys;
  return keys.size === 1 && only !== undefined ? only : null;
}

/** The company is never a product: a product named only as the company is not one. */
export function namedAsCompany(
  productName: string,
  names: ReadonlySet<string>,
): boolean {
  return names.has(normalisedName(productName));
}

const SURFACE_KINDS: ReadonlySet<string> = new Set(BRAND_SURFACE_KINDS);

/** The surfaces a step happens on, whose address a docs page never is. */
const STEP_SURFACES: ReadonlySet<string> = new Set([
  'api',
  'web_app',
  'mcp_server',
  'cli',
  'sdk',
]);

/**
 * A documentation page: on a `docs.` host, or a Markdown or text file. The
 * profile gave parcelbox-sh.example's CLI the address of its CLI reference
 * (`parcelbox-sh.example/docs/cli.md`, 2026-11-09); a step is never taken there.
 */
function isDocsPage(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { hostname, pathname } = new URL(url);
  return hostname.startsWith('docs.') || /\.(?:md|txt)$/iu.test(pathname);
}

function isSurfaceKind(kind: string): kind is BrandSurfaceKind {
  return SURFACE_KINDS.has(kind);
}

/** A product the profile listed, in the order the profile listed it. */
export interface ProfileProduct {
  readonly key: string;
  readonly name: string;
  /**
   * The line the profile quoted for it from the company's pages, which the
   * jobs question lists it with; null where none was quoted.
   */
  readonly line: string | null;
  /** The product's surfaces with an address, as the profile gave them. */
  readonly surfaces: readonly {
    readonly kind: BrandSurfaceKind;
    readonly url: string;
  }[];
}

/**
 * A surface by the key research stores it under (`api.mailer.example`,
 * `npm:mailer`, `https://mcp.mailer.example.com/mcp`), listed to the job lister as it
 * is, so a job's `done_on` links to the entity a reader or the record holds.
 */
export interface KeyedSurface {
  readonly kind: BrandSurfaceKind;
  readonly key: string;
}

/**
 * The four executable product surfaces a job can be done on: web app, API,
 * CLI, and MCP server. Documentation, sign-up pages, marketing websites,
 * SDKs, extensions, platform apps, and agent skill files (`SKILL.md`) are
 * never workflow surfaces — research reads them as sources to find the real
 * surfaces instead.
 */
export const JOB_SURFACE_KINDS = [
  'web_app',
  'api',
  'cli',
  'mcp_server',
] as const satisfies readonly BrandSurfaceKind[];

const JOB_SURFACES: ReadonlySet<BrandSurfaceKind> = new Set(JOB_SURFACE_KINDS);

/**
 * Whether a job can be done on a surface of this kind: only the four real
 * product surfaces (`web_app`, `api`, `cli`, `mcp_server`).
 */
export function isJobSurface(kind: BrandSurfaceKind): boolean {
  return JOB_SURFACES.has(kind);
}

/**
 * The company's own surfaces a job can be done on, each once: they serve
 * every line, so both job listers list them beside the line's own.
 * JobBoard's API was read from its openapi.json under the company, and with
 * only the line's surfaces listed no job could be done on it.
 */
export function companyJobSurfaces(
  surfaces: readonly KeyedSurface[],
): KeyedSurface[] {
  const seen = new Set<string>();
  return surfaces.filter(({ kind, key }) => {
    const id = `${kind} ${key}`;
    if (!isJobSurface(kind) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The surfaces this run's reads put under the company itself. */
export function companySurfacesRead(
  candidates: readonly Candidate[],
  company: CompanyContext,
): KeyedSurface[] {
  return companyJobSurfaces(
    candidates.flatMap(({ entity, attribute, link }) =>
      attribute === 'belongs_to' &&
      link?.kind === 'company' &&
      link.key === company.domain &&
      isSurfaceKind(entity.kind)
        ? [{ kind: entity.kind, key: entity.key }]
        : [],
    ),
  );
}

/**
 * The documents this run's company surfaces were read from (its
 * openapi.json, a manifest, an MCP card): the job lister's answer is
 * recorded with them, so a changed or newly read one asks the lister again.
 */
export function companySurfaceUrls(
  candidates: readonly Candidate[],
  company: CompanyContext,
): Set<string> {
  const kept = new Set(
    companySurfacesRead(candidates, company).map(
      ({ kind, key }) => `${kind} ${key}`,
    ),
  );
  return new Set(
    candidates.flatMap(({ entity, attribute, link, source }) => {
      const url = sourceUrl(source);
      return attribute === 'belongs_to' &&
        link?.kind === 'company' &&
        kept.has(`${entity.kind} ${entity.key}`) &&
        url !== null
        ? [url]
        : [];
    }),
  );
}

/** What a profile answer's items state, as the decider weighs a model source. */
export const PROFILE_STATES: readonly HeldKey[] = [
  'company:name',
  'company:alias',
  'product:name',
  // A product's or competitor's other names, which one name per thing makes
  // aliases (names.ts).
  'product:alias',
  'competitor:alias',
  'plan:name',
  'plan:belongs_to',
  'plan:plan_terms',
  'plan:plan_limit',
  'claim:claim_text',
  'claim:belongs_to',
  'competitor:name',
  'competitor:competes_with',
  ...BRAND_SURFACE_KINDS.flatMap(
    (kind) => [`${kind}:belongs_to`, `${kind}:host`] as const,
  ),
];

/** The line a source quotes, as a stored product reads it back; null for none. */
function quotedLine(source: CandidateSource): string | null {
  const quoted =
    source.kind === 'capture' || source.kind === 'private'
      ? (source.excerpt?.text.trim() ?? '')
      : '';
  return quoted === '' ? null : quoted;
}

function candidate(
  entity: EntityRef,
  attribute: Candidate['attribute'],
  value: Candidate['value'],
  link: EntityRef | null,
  source: CandidateSource,
): Candidate {
  return { entity, attribute, value, link, source };
}

/**
 * A profile answer's candidates, and its products in the profile's order
 * (the order the company's own menu lists them, which picks the top ones a
 * jobs question is asked about). An item citing a document the question was
 * not given is left out. A product named only as the company is left out
 * here and rejected by the verifier too, unless no other product is
 * left: a company that sells one line gets one product under the site's own
 * name, with the surfaces the profile gave that line.
 */
export function profileCandidates(input: {
  readonly answer: ProfileAnswer;
  readonly sources: readonly ListSource[];
  readonly company: CompanyContext;
}): { candidates: Candidate[]; products: ProfileProduct[] } {
  const { answer, sources, company } = input;
  const out: Candidate[] = [];
  const companyEntity = companyRef(company);
  let siteName: string | undefined;
  const companySource = citedSource(
    sources,
    answer.company.source_url,
    answer.company.excerpt,
  );
  if (companySource !== undefined) {
    const names = [answer.company.name, ...answer.company.aliases]
      .map((text) => text.trim())
      .filter((text) => text !== '');
    // The site's name is the name; a legal name the answer gave as the name
    // is an alias like any other.
    const [name] = [
      ...names.filter((text) => !isLegalName(text)),
      ...names.filter(isLegalName),
    ];
    siteName = name;
    for (const text of names)
      out.push(
        text === name
          ? candidate(companyEntity, 'name', { text }, null, companySource)
          : candidate(
              companyEntity,
              'alias',
              { text, scope: aliasScope(text) },
              null,
              companySource,
            ),
      );
  }
  const names = companyNames(company, out);
  const products: ProfileProduct[] = [];
  const addProduct = (
    product: ProfileAnswer['products'][number],
    name: string,
    source: CandidateSource,
  ) => {
    const key = slugKey(name);
    if (key === '') return;
    const entity: EntityRef = { kind: 'product', key };
    out.push(candidate(entity, 'name', { text: name }, null, source));
    const surfaces: { kind: BrandSurfaceKind; url: string }[] = [];
    for (const surface of product.surfaces) {
      if (surface.url === null || !isSurfaceKind(surface.kind)) continue;
      if (STEP_SURFACES.has(surface.kind) && isDocsPage(surface.url)) continue;
      const surfaceKey = hostPathKey(surface.url);
      const cited = citedSource(sources, surface.source_url, surface.excerpt);
      if (surfaceKey === null || cited === undefined) continue;
      const { hostname, pathname } = new URL(surface.url);
      const path = pathname.replace(/\/+$/, '');
      const surfaceEntity: EntityRef = { kind: surface.kind, key: surfaceKey };
      out.push(
        candidate(surfaceEntity, 'belongs_to', {}, entity, cited),
        candidate(
          surfaceEntity,
          'host',
          { host: hostname.toLowerCase(), ...(path === '' ? {} : { path }) },
          null,
          cited,
        ),
      );
      surfaces.push({ kind: surface.kind, url: surface.url });
    }
    const line = quotedLine(source);
    if (!products.some((known) => known.key === key))
      products.push({ key, name, line, surfaces });
  };
  const namedAsTheCompany: ProfileAnswer['products'][number][] = [];
  for (const product of answer.products) {
    if (slugKey(product.name) === '') continue;
    if (namedAsCompany(product.name, names)) {
      namedAsTheCompany.push(product);
      continue;
    }
    const source = citedSource(sources, product.source_url, product.excerpt);
    if (source !== undefined) addProduct(product, product.name.trim(), source);
  }
  // One line, sold under the company's own name: one product, named as the
  // site names the company.
  if (products.length === 0 && siteName !== undefined && companySource) {
    const [line] = namedAsTheCompany;
    const lineSource =
      line === undefined
        ? undefined
        : citedSource(sources, line.source_url, line.excerpt);
    addProduct(
      line ?? { name: siteName, source_url: '', excerpt: '', surfaces: [] },
      siteName,
      lineSource ?? companySource,
    );
  }
  for (const plan of answer.plans) {
    const key = slugKey(plan.name);
    const source = citedSource(sources, plan.source_url, plan.excerpt);
    if (key === '' || source === undefined) continue;
    const entity: EntityRef = { kind: 'plan', key };
    out.push(
      candidate(entity, 'name', { text: plan.name.trim() }, null, source),
      candidate(entity, 'belongs_to', {}, companyEntity, source),
      candidate(entity, 'plan_terms', { free: plan.free }, null, source),
    );
    for (const limit of plan.limits) {
      const limitSource = citedSource(sources, plan.source_url, limit.excerpt);
      if (limitSource !== undefined && limit.text.trim() !== '')
        out.push(
          candidate(
            entity,
            'plan_limit',
            { text: limit.text.trim() },
            null,
            limitSource,
          ),
        );
    }
  }
  for (const claim of answer.claims) {
    const key = slugKey(claim.text);
    const source = citedSource(sources, claim.source_url, claim.excerpt);
    if (key === '' || source === undefined) continue;
    const entity: EntityRef = { kind: 'claim', key };
    out.push(
      candidate(
        entity,
        'claim_text',
        { text: claim.text.trim(), url: claim.source_url },
        null,
        source,
      ),
      candidate(entity, 'belongs_to', {}, companyEntity, source),
    );
  }
  for (const competitor of answer.competitors) {
    // A competitor is keyed by its own domain: one the pages give
    // no domain for has no key, and a provider's answer may still name it.
    const key =
      competitor.domain === null
        ? null
        : registrableDomain(competitor.domain, { privateSuffixes: true });
    const source = citedSource(
      sources,
      competitor.source_url,
      competitor.excerpt,
    );
    if (key === null || key === company.domain || source === undefined)
      continue;
    const entity: EntityRef = { kind: 'competitor', key };
    out.push(
      candidate(entity, 'name', { text: competitor.name.trim() }, null, source),
      candidate(
        entity,
        'competes_with',
        { why: competitor.excerpt },
        companyEntity,
        source,
      ),
    );
  }
  return { candidates: out, products };
}

/**
 * The lines of the documentation indexes that are about one product: those
 * under a heading naming it, or whose title or address names it. A company
 * with one product, or a product no line names, gets the whole index. Read
 * only to find the product's own page (`sectionFile`); the jobs question
 * reads the whole indexes and files each job itself.
 */
export function productSection(input: {
  readonly product: ProfileProduct;
  readonly products: readonly ProfileProduct[];
  readonly company: CompanyContext;
  readonly index: string;
}): string {
  const lines = input.index.split('\n');
  if (input.products.length <= 1) return input.index;
  const companyWords = new Set(
    input.company.name.toLowerCase().split(/[^\p{L}\p{N}]+/u),
  );
  const words = input.product.name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2 && !companyWords.has(word));
  if (words.length === 0) return input.index;
  // Whole words: "Auth" is not in "OAuth-protected".
  const names = (text: string) => {
    const spoken = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u));
    return words.some((word) => spoken.has(word));
  };
  const kept: string[] = [];
  let underHeading = false;
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.*)$/u.exec(line.trim());
    if (heading !== null) {
      underHeading = names(heading[1] ?? '');
      if (underHeading) kept.push(line);
      continue;
    }
    if (underHeading || (line.trim().startsWith('- [') && names(line)))
      kept.push(line);
  }
  return kept.length === 0 ? input.index : kept.join('\n');
}

/**
 * A section that is one page of its own: the index lists the product, under
 * its own name, as a link to a Markdown or text file (Dbcloud's llms.txt
 * lists "Dbcloud - Auth" as https://dbcloud.example/docs/guides/auth.md, whose
 * own links are the product's pages, beside the marketing page /auth.md).
 * That file is captured and the jobs question reads it as well as the
 * indexes, never instead: a file found for the wrong product only adds
 * pages the answer still files by product.
 */
export function sectionFile(input: {
  readonly section: string;
  readonly product: ProfileProduct;
  readonly company: CompanyContext;
}): string | null {
  const bare = (text: string) =>
    normalisedName(text).replace(normalisedName(input.company.name), '');
  const wanted = bare(input.product.name);
  const links = [
    ...input.section.matchAll(/^\s*- \[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gmu),
  ];
  // A section of many lines is the product's own list of pages, read as it is.
  if (wanted === '' || links.length === 0 || links.length > 2) return null;
  const file = links.find(
    ([, title = '', url = '']) =>
      bare(title) === wanted && /\.(?:md|txt)$/u.test(url),
  );
  return file?.[2] ?? null;
}

/** A list source with the id an answer cites it by (`d1`, `d2`, …). */
export interface NumberedSource extends ListSource {
  readonly id: string;
}

/**
 * The sources a site reader or job lister is given, numbered in order:
 * a page whose text is empty says nothing and is left out.
 */
export function numberedSources(
  sources: readonly ListSource[],
): NumberedSource[] {
  return sources
    .filter(({ text }) => text.trim() !== '')
    .map((source, index) => ({ ...source, id: `d${String(index + 1)}` }));
}

export function quoteNumberedSources(
  sources: readonly NumberedSource[],
): string {
  return sources
    .map((source) =>
      quotedDocument({
        id: source.id,
        source: source.url,
        kind: source.label,
        text: source.text,
      }),
    )
    .join('\n\n');
}

/**
 * An answer's ids as the question gave them: a model may write `` for
 * `d2`, `S1` for `s1`, `U3` for `u3`, which name the same thing, so the
 * cited ids are lower-cased before the answer is read with its schema.
 */
export function lowerCaseIds(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(lowerCaseIds);
  if (typeof json !== 'object' || json === null) return json;
  return Object.fromEntries(
    Object.entries(json).map(([key, value]) => {
      if ((key === 'document' || key === 'serves') && typeof value === 'string')
        return [key, value.toLowerCase()];
      if (key === 'surfaces' && Array.isArray(value))
        return [
          key,
          value.map((id: unknown) =>
            typeof id === 'string' ? id.toLowerCase() : id,
          ),
        ];
      return [key, lowerCaseIds(value)];
    }),
  );
}

/**
 * Why rows of an answer were thrown away: a quote not in the document it
 * names, or a docs page no document links. Counted, never asked again.
 */
export interface DroppedRows {
  quote_not_found: number;
  page_not_listed: number;
}

function noDrops(): DroppedRows {
  return { quote_not_found: 0, page_not_listed: 0 };
}

/**
 * The cited document's source with the quote as its excerpt, when the quote
 * is in that document's plain text; undefined when it is not, and the row is
 * dropped.
 */
function quotedSource(
  sources: readonly NumberedSource[],
  id: string,
  quote: string,
): CandidateSource | undefined {
  const cited = sources.find((source) => source.id === id);
  if (cited === undefined) return undefined;
  const excerpt = checkExcerpt(cited.text, quote);
  if (!excerpt.located) return undefined;
  const { source } = cited;
  // An inside document's line is the attempt's excerpt, as a page's quote
  // is its capture's.
  return source.kind === 'capture' ||
    source.kind === 'private' ||
    source.kind === 'attempt'
    ? { ...source, excerpt }
    : source;
}

/** What a site reader's answer states. */
export const SITE_READER_STATES: readonly HeldKey[] = [
  'product:category',
  'product:audience',
  'situation:situation',
  'situation:belongs_to',
];

/** A situation of a line, as the job lister is told it. */
export interface LineSituation {
  readonly key: string;
  readonly text: string;
  readonly wants: string;
}

/** What the site reader said of one line, which its job lister works from. */
export interface LineUnderstanding {
  readonly category: {
    readonly category: string;
    readonly need: string;
  } | null;
  readonly audiences: readonly string[];
  readonly situations: readonly LineSituation[];
}

/**
 * A site reader's answer as candidates, and what it said of each line. A row
 * whose quote is not in the document it names is dropped and counted. A
 * situation that uses the company's name is left out and is a reason to ask
 * again, since its sentence is later written as a question by someone who
 * has never heard of the company; the rows that pass are kept. Rows with the same key are one; a line keeps the first
 * category whose quote is found.
 */
export function siteReaderCandidates(input: {
  readonly answer: SiteReaderAnswer;
  readonly sources: readonly NumberedSource[];
  readonly products: readonly ProfileProduct[];
  /** The company's names (`companyNames`). */
  readonly names: ReadonlySet<string>;
}): {
  candidates: Candidate[];
  understanding: Map<string, LineUnderstanding>;
  dropped: DroppedRows;
  reasons: string[];
} {
  const naming = new Set(
    input.answer.situations
      .map(({ situation }) => situation)
      .filter((situation) => namesCompany(situation, input.names)),
  );
  const reasons = [...naming].map(
    (situation) =>
      `situations: "${situation}" uses the company's name; say the situation without it.`,
  );
  const candidates: Candidate[] = [];
  const dropped = noDrops();
  const understanding = new Map<string, LineUnderstanding>(
    input.products.map(({ key }) => [
      key,
      { category: null, audiences: [], situations: [] },
    ]),
  );
  const productOf = (line: string) =>
    input.products.find(({ name }) => name === line);
  const sourceOf = (row: { document: string; quote: string }) => {
    const source = quotedSource(input.sources, row.document, row.quote);
    if (source === undefined) dropped.quote_not_found += 1;
    return source;
  };
  for (const row of input.answer.categories) {
    const owner = productOf(row.line);
    const known =
      owner === undefined ? undefined : understanding.get(owner.key);
    if (owner === undefined || known === undefined || known.category !== null)
      continue;
    const source = sourceOf(row);
    if (source === undefined) continue;
    const category = { category: row.category.trim(), need: row.need.trim() };
    understanding.set(owner.key, { ...known, category });
    candidates.push(
      candidate(
        { kind: 'product', key: owner.key },
        'category',
        category,
        null,
        source,
      ),
    );
  }
  for (const row of input.answer.audiences) {
    const owner = productOf(row.line);
    const known =
      owner === undefined ? undefined : understanding.get(owner.key);
    const text = row.audience.trim();
    if (
      owner === undefined ||
      known === undefined ||
      known.audiences.includes(text)
    )
      continue;
    const source = sourceOf(row);
    if (source === undefined) continue;
    understanding.set(owner.key, {
      ...known,
      audiences: [...known.audiences, text],
    });
    candidates.push(
      candidate(
        { kind: 'product', key: owner.key },
        'audience',
        { text },
        null,
        source,
      ),
    );
  }
  for (const row of input.answer.situations) {
    const owner = productOf(row.line);
    const known =
      owner === undefined ? undefined : understanding.get(owner.key);
    const slug = slugKey(row.situation);
    const key = `${owner?.key ?? ''}/${slug}`;
    if (
      owner === undefined ||
      known === undefined ||
      slug === '' ||
      naming.has(row.situation) ||
      known.situations.some((situation) => situation.key === key)
    )
      continue;
    const source = sourceOf(row);
    if (source === undefined) continue;
    const situation = {
      key,
      text: row.situation.trim(),
      wants: row.wants.trim(),
    };
    understanding.set(owner.key, {
      ...known,
      situations: [...known.situations, situation],
    });
    const entity: EntityRef = { kind: 'situation', key };
    candidates.push(
      candidate(
        entity,
        'situation',
        { text: situation.text, wants: situation.wants },
        null,
        source,
      ),
      candidate(
        entity,
        'belongs_to',
        {},
        { kind: 'product', key: owner.key },
        source,
      ),
    );
  }
  return { candidates, understanding, dropped, reasons };
}

/** A job found for a line, for the steps question and generation's top jobs. */
export interface FoundJob {
  readonly key: string;
  readonly name: string;
  readonly importance: number;
  readonly productKey: string;
  /** The docs pages that teach it, as a document links them. */
  readonly pages: readonly string[];
}

/** What a job lister's answer states. */
export const JOB_LISTER_STATES: readonly HeldKey[] = [
  'capability:job',
  'capability:belongs_to',
  'capability:importance',
  'capability:done_on',
  'capability:serves',
  'capability:needs_first',
  'product:importance',
];

/**
 * An address as an absolute http(s) URL, resolved against the page it was
 * found on (an HTML page links `/docs/auth`), without its fragment or a
 * trailing slash; undefined when it is no such URL.
 */
function absolutePage(href: string, base: string): string | undefined {
  if (!URL.canParse(href.trim(), base)) return undefined;
  const url = new URL(href.trim(), base);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}

/**
 * Each document's links, as absolute pages: the docs pages a job may name
 * are the ones a document it was given links.
 */
function linkedPages(sources: readonly ListSource[]) {
  return sources.map((source) => ({
    base: source.finalUrl,
    pages: new Set(
      markdownLinks(source.text).flatMap((href) => {
        const page = absolutePage(href, source.finalUrl);
        return page === undefined ? [] : [page];
      }),
    ),
  }));
}

/** The absolute page a document links for this address; undefined when none does. */
function listedPage(
  linked: ReturnType<typeof linkedPages>,
  url: string,
): string | undefined {
  for (const { base, pages } of linked) {
    const page = absolutePage(url, base);
    if (page !== undefined && pages.has(page)) return page;
  }
  return undefined;
}

/**
 * One line's job-lister answer as candidates. Each job is keyed
 * `<line>/<slug of its name>`, so the same name on two lines is two jobs; a
 * job whose quote is not in the document it names is dropped and counted; a
 * page no document links is dropped from its job and counted, and the job
 * stays. Rows with the same key are one. The line's importance is its most
 * important job's.
 */
export function jobListerCandidates(input: {
  readonly answer: JobListerAnswer;
  readonly sources: readonly NumberedSource[];
  readonly product: ProfileProduct;
  /** The surfaces the question listed, by the id it gave each. */
  readonly surfaces: readonly {
    readonly id: string;
    readonly entity: EntityRef;
  }[];
  /** The situations the question listed, by the id it gave each. */
  readonly situations: readonly { readonly id: string; readonly key: string }[];
}): { candidates: Candidate[]; jobs: FoundJob[]; dropped: DroppedRows } {
  const product: EntityRef = { kind: 'product', key: input.product.key };
  const candidates: Candidate[] = [];
  const jobs: FoundJob[] = [];
  const dropped = noDrops();
  let firstSource: CandidateSource | undefined;
  const linked = linkedPages(input.sources);
  for (const job of input.answer.jobs) {
    const slug = slugKey(job.name);
    const key = `${input.product.key}/${slug}`;
    if (slug === '' || jobs.some((known) => known.key === key)) continue;
    const source = quotedSource(input.sources, job.document, job.quote);
    if (source === undefined) {
      dropped.quote_not_found += 1;
      continue;
    }
    firstSource ??= source;
    const pages = [
      ...new Set(
        job.pages.flatMap((url) => {
          const page = listedPage(linked, url);
          return page === undefined ? [] : [page];
        }),
      ),
    ];
    dropped.page_not_listed += job.pages.filter(
      (url) => listedPage(linked, url) === undefined,
    ).length;
    const entity: EntityRef = { kind: 'capability', key };
    const name = job.name.trim();
    candidates.push(
      candidate(entity, 'job', { text: name }, null, source),
      candidate(entity, 'belongs_to', {}, product, source),
      candidate(entity, 'importance', { level: job.importance }, null, source),
      ...(job.surfaces ?? []).flatMap((id) => {
        const surface = input.surfaces.find((known) => known.id === id);
        return surface === undefined
          ? []
          : [candidate(entity, 'done_on', {}, surface.entity, source)];
      }),
      ...input.situations.flatMap((situation) =>
        situation.id === job.serves
          ? [
              candidate(
                entity,
                'serves',
                {},
                { kind: 'situation', key: situation.key },
                source,
              ),
            ]
          : [],
      ),
      ...(job.needs_first === null || job.needs_first.trim() === ''
        ? []
        : [
            candidate(
              entity,
              'needs_first',
              { text: job.needs_first.trim() },
              null,
              source,
            ),
          ]),
    );
    jobs.push({
      key,
      name,
      importance: job.importance,
      productKey: input.product.key,
      pages,
    });
  }
  const top = Math.max(0, ...jobs.map(({ importance }) => importance));
  if (top > 0 && firstSource !== undefined)
    candidates.push(
      candidate(product, 'importance', { level: top }, null, firstSource),
    );
  return { candidates, jobs, dropped };
}

/** A product's most important jobs first; jobs of equal importance in the answer's order. */
export function topJobs(jobs: readonly FoundJob[], k: number): FoundJob[] {
  return jobs
    .map((job, index) => ({ job, index }))
    .sort((a, b) => b.job.importance - a.job.importance || a.index - b.index)
    .slice(0, k)
    .map(({ job }) => job);
}

/** What a steps answer's items state. */
export const STEPS_STATES: readonly HeldKey[] = [
  'capability:documented_step',
  'api:key_variable',
  'access_path:access_step',
  'access_path:key_location',
  'access_path:belongs_to',
];

/**
 * A steps answer's candidates: each step a `documented_step` of the job's
 * capability, its action the excerpt; a check only when the docs state it as
 * one (`keptCheck`: its expected output in code formatting on the page it
 * came from, and its sentence on that page), so a marketing sentence, a page
 * blurb or a promise is never a check (decision F test, section 6); the key
 * variable on the API its requests go to; the access steps and key location
 * on the company's one access path.
 */
export function stepsCandidates(input: {
  readonly answer: StepsAnswer;
  readonly job: FoundJob;
  readonly product: ProfileProduct;
  readonly sources: readonly ListSource[];
  readonly company: CompanyContext;
}): Candidate[] {
  const { answer, sources } = input;
  const capability: EntityRef = { kind: 'capability', key: input.job.key };
  const out: Candidate[] = [];
  for (const step of answer.steps) {
    const source = citedSource(sources, step.source_url, step.action);
    const page = sources.find(
      (entry) =>
        sameAddress(entry.url, step.source_url) ||
        sameAddress(entry.finalUrl, step.source_url),
    );
    if (source === undefined || page === undefined) continue;
    const check = keptCheck(page.text, step.check);
    out.push(
      candidate(
        capability,
        'documented_step',
        {
          order: step.order,
          kind: step.kind,
          action: step.action.trim(),
          surface: step.surface,
          needs_person: step.needs_person,
          ...(check === undefined ? {} : { check }),
        },
        null,
        source,
      ),
    );
  }
  const variable = answer.key_variable;
  if (variable !== null && variable.name.trim() !== '') {
    const apiUrl =
      variable.api_url ??
      input.product.surfaces.find(({ kind }) => kind === 'api')?.url ??
      null;
    const key = apiUrl === null ? null : hostPathKey(apiUrl);
    const source = citedSource(sources, variable.source_url, variable.excerpt);
    if (key !== null && source !== undefined) {
      const api: EntityRef = { kind: 'api', key };
      // On the API itself, so no link: a fact never links its own entity
      // (`brand_facts_value_entity_self_check`).
      out.push(
        candidate(
          api,
          'key_variable',
          { name: variable.name.trim() },
          null,
          source,
        ),
      );
    }
  }
  const access = accessPathRef(input.company);
  const owner = companyRef(input.company);
  const location = answer.key_location;
  if (location !== null) {
    const source = citedSource(sources, location.source_url, location.excerpt);
    if (source !== undefined)
      out.push(
        candidate(
          access,
          'key_location',
          { url: location.url, text: location.text },
          null,
          source,
        ),
        candidate(access, 'belongs_to', {}, owner, source),
      );
  }
  for (const accessStep of answer.access_steps) {
    const source = citedSource(
      sources,
      accessStep.source_url,
      accessStep.excerpt,
    );
    if (source === undefined) continue;
    out.push(
      candidate(
        access,
        'access_step',
        {
          order: accessStep.order,
          text: accessStep.text,
          needs_person: accessStep.needs_person,
        },
        null,
        source,
      ),
      candidate(access, 'belongs_to', {}, owner, source),
    );
  }
  return out;
}

const STEP_SURFACES_LINKED = ['web_app', 'api', 'mcp_server'] as const;
const STEP_SURFACE_KINDS: ReadonlySet<string> = new Set(STEP_SURFACES_LINKED);

/**
 * The links `withStepSurfaces` adds, cited to a job's pages: what a steps
 * question reads on them besides `STEPS_STATES`. Not checked as stated by
 * an answer, since a link already live is not added again.
 */
export const STEP_SURFACE_LINKS: readonly HeldKey[] = STEP_SURFACES_LINKED.map(
  (kind) => `${kind}:belongs_to` as const,
);

/**
 * The company's own app, API or MCP server listed under every product whose
 * documented steps happen on it (a surface several products are used
 * through is listed under each). The profile reads only the company's
 * lists, so it gives Buildrunner's app.build.example.com to its runners alone;
 * [code]forge's docs start a session at app.build.example.com/sessions/new and
 * Proof's are set at app.build.example.com/settings/proof. Each new link cites
 * the page its step came from.
 */
export function withStepSurfaces(
  candidates: readonly Candidate[],
  current: readonly CurrentFact[],
): Candidate[] {
  const live = current.filter(({ status }) => status === 'live');
  const facts = [...live, ...candidates];
  const productOf = new Map<string, EntityRef>();
  const surfaceAt = new Map<string, EntityRef>();
  const linked = new Set<string>();
  for (const fact of facts) {
    if (
      fact.attribute === 'belongs_to' &&
      fact.entity.kind === 'capability' &&
      fact.link?.kind === 'product'
    )
      productOf.set(fact.entity.key, fact.link);
    if (
      fact.attribute === 'host' &&
      STEP_SURFACE_KINDS.has(fact.entity.kind) &&
      typeof fact.value.host === 'string'
    )
      surfaceAt.set(fact.value.host.toLowerCase(), fact.entity);
    if (fact.attribute === 'belongs_to' && fact.link !== null)
      linked.add(`${entityIdentity(fact.entity)} ${entityIdentity(fact.link)}`);
  }
  const added: Candidate[] = [];
  for (const step of candidates) {
    if (step.attribute !== 'documented_step') continue;
    const { action, surface } = step.value;
    const url = [action, surface]
      .flatMap((text) =>
        typeof text === 'string'
          ? [/https?:\/\/[^\s"'`<>()\\]+/u.exec(text)?.[0]]
          : [],
      )
      .find((found) => found !== undefined && URL.canParse(found));
    if (url === undefined) continue;
    const host = hostOf(url);
    const at = host === null ? undefined : surfaceAt.get(host);
    const product = productOf.get(step.entity.key);
    if (at === undefined || product === undefined) continue;
    const key = `${entityIdentity(at)} ${entityIdentity(product)}`;
    if (linked.has(key)) continue;
    linked.add(key);
    added.push({
      entity: at,
      attribute: 'belongs_to',
      value: {},
      link: product,
      source: step.source,
    });
  }
  return [...candidates, ...added];
}

/**
 * A package the company's own pages install, named for the company
 * (`carriesCompanyName`), belongs to the company when nothing else gives it
 * an owner: Buildrunner's guide installing Nx makes Nx no Buildrunner CLI. The registry reader states what a package
 * is, not whose; parcelbox-sh.example's CLI `npm:parcelbox` (homepage: `npm install -g
 * parcelbox`) kept its binary, install command and version with no link to
 * the company, so no workflow could find it under the company's surfaces.
 * The link cites the package's registry document.
 */
export function withOwnPackageOwners(
  candidates: readonly Candidate[],
  current: readonly CurrentFact[],
  namedInOwnDocs: readonly string[],
  company: CompanyContext,
): Candidate[] {
  const named = new Set(namedInOwnDocs);
  const ownedByCompany = entityIdentity(companyRef(company));
  // A stored link to the company is this rule's own statement, not another
  // owner: it is stated again, or the decider deletes it as no longer stated
  // by the registry document it cites, which this run read (Agentrail's
  // `sdk npm:agentrail-browser` and `sdk npm:agentrail-edge`, deleted by
  // the run after the one that wrote them, 2026-11-23).
  const owned = new Set(
    [
      ...current.filter(
        ({ status, link }) =>
          status === 'live' &&
          (link === null || entityIdentity(link) !== ownedByCompany),
      ),
      ...candidates,
    ]
      .filter(({ attribute }) => attribute === 'belongs_to')
      .map(({ entity }) => entityIdentity(entity)),
  );
  const added: Candidate[] = [];
  for (const candidate of candidates) {
    const { registry, package: name } = candidate.value;
    if (
      candidate.attribute !== 'registry_package' ||
      (candidate.entity.kind !== 'cli' && candidate.entity.kind !== 'sdk') ||
      (registry !== 'npm' && registry !== 'pypi') ||
      typeof name !== 'string' ||
      !named.has(ownDocsName(registry, name)) ||
      !carriesCompanyName(name, company) ||
      owned.has(entityIdentity(candidate.entity))
    )
      continue;
    owned.add(entityIdentity(candidate.entity));
    added.push({
      entity: candidate.entity,
      attribute: 'belongs_to',
      value: {},
      link: companyRef(company),
      source: candidate.source,
    });
  }
  return [...candidates, ...added];
}
