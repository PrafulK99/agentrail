import type { CaptureRequestUrl } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { hostOf } from '@agentrail/contracts/site';

import type { CurrentFact, ReadDocument, ReaderOutput } from './candidate.js';

/**
 * Which public documents a run captures, round by round. Pure: the research service reads
 * the database and the captured bytes and hands them here.
 */

/** Paths under `/.well-known/` the seed round asks for. */
const WELL_KNOWN_PATHS = [
  '/.well-known/mcp/server-card.json',
  '/.well-known/mcp.json',
  '/.well-known/ai-catalog.json',
  '/.well-known/api-catalog',
  '/.well-known/oauth-authorization-server',
] as const;

/**
 * The well-known files that name a company's MCP servers, asked for as MCP
 * cards. `ai-catalog.json` is one: a homepage can link its catalog there
 * (`rel="ai-catalog"`).
 */
const MCP_CARD_PATHS: ReadonlySet<string> = new Set([
  '/.well-known/mcp/server-card.json',
  '/.well-known/mcp.json',
  '/.well-known/ai-catalog.json',
]);

/**
 * The seed round of a run that reads the whole site (`first_fill`,
 * `weekly`, `admin`): the website and its root files. The hosts the company
 * owns come from the sitemap, the links and OpenAPI servers, and from a
 * DNS lookup of `status.`, `app.` and `api.` only for a surface they name no
 * host for.
 */
export function siteSeedUrls(input: {
  readonly websiteUrl: string;
}): CaptureRequestUrl[] {
  const origin = new URL(input.websiteUrl).origin;
  return [
    { url: input.websiteUrl, kind: 'homepage' },
    { url: `${origin}/robots.txt`, kind: 'robots' },
    { url: `${origin}/sitemap.xml`, kind: 'sitemap' },
    { url: `${origin}/llms.txt`, kind: 'llms_txt' },
    { url: `${origin}/SKILL.md`, kind: 'llms_txt' },
    ...WELL_KNOWN_PATHS.map((path) => ({
      url: `${origin}${path}`,
      kind: MCP_CARD_PATHS.has(path) ? 'mcp_card' : 'well_known',
    })),
  ];
}

/**
 * A change file: the documents whose hash says whether anything changed. Recognised by what they are, from the URLs the
 * newest full run read, plus each `description_file` fact's URL.
 */
export function isChangeFile(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  const path = parsed.pathname;
  return (
    /\/llms(-full)?\.txt$/.test(path) ||
    /\/skill\.md$/i.test(path) ||
    /sitemap[^/]*\.xml$/.test(path) ||
    /^\/\.well-known\/mcp(\/server-card)?\.json$/.test(path) ||
    /changelog[^/]*\.(xml|rss|atom)$|changelog\/(feed|rss)/i.test(path) ||
    parsed.hostname === 'registry.npmjs.org' ||
    (parsed.hostname === 'pypi.org' && /\/json\/?$/.test(path)) ||
    /^\/repos\/[^/]+\/[^/]+\/releases/.test(path)
  );
}

export function changeSeedUrls(input: {
  readonly newestFullRunReadUrls: readonly string[];
  readonly facts: readonly CurrentFact[];
}): CaptureRequestUrl[] {
  const urls = new Set(input.newestFullRunReadUrls.filter(isChangeFile));
  for (const fact of input.facts) {
    if (fact.status !== 'live') continue;
    if (
      fact.attribute === 'description_file' &&
      typeof fact.value.url === 'string'
    )
      urls.add(fact.value.url);
  }
  return [...urls].sort().map((url) => ({ url, kind: 'change_file' }));
}

/**
 * The URLs a capability's own sources were read from (trigger
 * `known_good_failed`): the evidence of its `operation` and
 * `documented_step` facts and of every fact on the surfaces those operations
 * name, with the surface's description file and MCP card. The steps' pages
 * are the ones the run's steps question is asked over (`storedJobsOf`): a
 * job drafted from docs alone has no operation, so without them the run
 * read nothing and asked nothing (Agentrail's "check agent readiness of a
 * site", prod 2026-11-10).
 */
export function capabilitySourceUrls(input: {
  readonly capabilityKey: string;
  readonly facts: readonly CurrentFact[];
}): CaptureRequestUrl[] {
  const live = input.facts.filter(({ status }) => status === 'live');
  const own = live.filter(
    (fact) =>
      fact.entity.kind === 'capability' &&
      fact.entity.key === input.capabilityKey,
  );
  const operations = own.filter((fact) => fact.attribute === 'operation');
  const steps = own.filter((fact) => fact.attribute === 'documented_step');
  const surfaces = new Set(
    operations.flatMap((fact) =>
      fact.link ? [`${fact.link.kind}:${fact.link.key}`] : [],
    ),
  );
  const urls = new Set<string>();
  for (const fact of [
    ...operations,
    ...steps,
    ...live.filter((fact) =>
      surfaces.has(`${fact.entity.kind}:${fact.entity.key}`),
    ),
  ]) {
    for (const evidence of fact.evidence) {
      if (evidence.url !== null) urls.add(evidence.url);
    }
    if (
      fact.attribute === 'description_file' &&
      typeof fact.value.url === 'string'
    )
      urls.add(fact.value.url);
    if (fact.entity.kind === 'mcp_server' && URL.canParse(fact.entity.key))
      urls.add(
        `${new URL(fact.entity.key).origin}/.well-known/mcp/server-card.json`,
      );
  }
  return [...urls].sort().map((url) => ({ url, kind: 'capability_source' }));
}

/** A link's path that names a sign-up page, so the sign-up reader reads it. */
const SIGN_UP_PATH = /\/(sign-?up|register|join)(\/|$)/i;

/** A path with a docs or pricing segment: `/docs/…`, `/documentation`, `/pricing`. */
const DOCS_OR_PRICING_PATH = /\/(docs|documentation|pricing)(\/|$)/i;

/** An HTML page's `<nav>` and `<footer>` elements, with what is inside them. */
const NAVIGATION_BLOCK = /<(nav|footer)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;

/**
 * The URLs the hrefs point at on the company's registrable domain: anchors in
 * HTML and links in Markdown, resolved against where the page ended, without
 * their fragment.
 */
function sameDomainLinks(
  text: string,
  finalUrl: string,
  domain: string,
): string[] {
  const found = new Set<string>();
  const hrefs = [
    ...text.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi),
    ...text.matchAll(/\]\((\S+?)\)/g),
  ];
  for (const match of hrefs) {
    const href = match[1];
    if (href === undefined || !URL.canParse(href, finalUrl)) continue;
    const url = new URL(href, finalUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
    if (registrableDomain(url.hostname, { privateSuffixes: true }) !== domain)
      continue;
    url.hash = '';
    found.add(url.toString());
  }
  return [...found];
}

/**
 * The links of a page that round 1 follows: every link to a file
 * (a sitemap, an `llms.txt`, an OpenAPI document), wherever it sits, and the
 * links inside the page's `<nav>` and `<footer>` elements. A Markdown
 * document has no navigation or footer, so only its file links count.
 */
export function pageLinks(document: ReadDocument, domain: string): string[] {
  const navigation = [...document.text.matchAll(NAVIGATION_BLOCK)].flatMap(
    (match) => sameDomainLinks(match[2] ?? '', document.finalUrl, domain),
  );
  const files = sameDomainLinks(
    document.text,
    document.finalUrl,
    domain,
  ).filter((url) => isFileLink(url));
  return [...new Set([...navigation, ...files])];
}

/**
 * The links inside a page's `<nav>` elements only, which the site reader
 * reads as the company's menu pages. A footer's links are left out: they are
 * legal pages, careers and blog posts more often than product pages.
 */
export function navLinks(document: ReadDocument, domain: string): string[] {
  return [
    ...new Set(
      [...document.text.matchAll(NAVIGATION_BLOCK)].flatMap((match) =>
        match[1]?.toLowerCase() === 'nav'
          ? sameDomainLinks(match[2] ?? '', document.finalUrl, domain)
          : [],
      ),
    ),
  ];
}

/** The `Sitemap:` lines of robots.txt: sitemap files the seed links to. */
export function robotsSitemaps(document: ReadDocument): string[] {
  if (document.kind !== 'robots') return [];
  return [...document.text.matchAll(/^sitemap:\s*(\S+)/gim)].flatMap((match) =>
    match[1] !== undefined && URL.canParse(match[1]) ? [match[1]] : [],
  );
}

/**
 * A sitemap's `<loc>` entries that round 1 reads: only docs,
 * pricing and sign-up pages. An entry is one when a segment of its path is
 * `docs`, `documentation` or `pricing`, or names a sign-up page
 * (`sign-up`, `signup`, `register`, `join`), or its host is a `docs.` host.
 */
function sitemapUrls(document: ReadDocument): CaptureRequestUrl[] {
  // A sitemap index lists sitemaps, not pages: each is asked for as a
  // sitemap, wherever it sits (Parcelbox's are at /sitemap.xml/se and its
  // siblings, 2026-11-08), and its own entries are filtered when it is read.
  const index = /<sitemapindex/i.test(document.text);
  if (!index && !/<urlset/i.test(document.text)) return [];
  return [...document.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].flatMap(
    (match): CaptureRequestUrl[] => {
      const entry = match[1];
      if (entry === undefined || !URL.canParse(entry)) return [];
      if (index) return [{ url: entry, kind: 'sitemap' }];
      const url = new URL(entry);
      const wanted =
        DOCS_OR_PRICING_PATH.test(url.pathname) ||
        SIGN_UP_PATH.test(url.pathname) ||
        url.hostname.startsWith('docs.');
      return wanted ? [{ url: entry, kind: linkKind(entry) }] : [];
    },
  );
}

/**
 * The kind a link is asked for by: a sign-up page, a sitemap, an `llms.txt`
 * or an OpenAPI document is read by its exact reader; anything else is a
 * page. A path below a sitemap file is a sitemap too: Parcelbox serves its
 * Swedish one at /sitemap.xml/se (2026-11-08).
 */
export function linkKind(url: string): string {
  const path = new URL(url).pathname;
  if (SIGN_UP_PATH.test(path)) return 'sign_up';
  if (/sitemap[^/]*\.xml(\/.+)?$/.test(path)) return 'sitemap';
  if (/\/llms(-full)?\.txt$/.test(path) || /\/skill\.md$/i.test(path))
    return 'llms_txt';
  if (/openapi[^/]*\.(json|ya?ml)$/.test(path)) return 'openapi';
  return 'page';
}

function isFileLink(url: string): boolean {
  const kind = linkKind(url);
  return kind !== 'page' && kind !== 'sign_up';
}

function withoutFragment(url: string): string {
  const fragment = url.indexOf('#');
  return fragment === -1 ? url : url.slice(0, fragment);
}

/** One page the company lists, by the title it is listed under. */
export interface InventoryEntry {
  readonly url: string;
  readonly title: string;
}

/**
 * A title for a URL a sitemap lists with no words of its own: its last path
 * segment with dashes and underscores as spaces, first letter capitalised,
 * `(home)` for the root. The research-models lab titled sitemaps this way.
 */
function slugTitle(url: string): string {
  const path = new URL(url).pathname.replace(/\/$/, '');
  const last = path.split('/').pop() || '(home)';
  const words = last.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** An HTML anchor's href and what is inside it. */
const ANCHOR =
  /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi;

/** A Markdown link's text and target. */
const MARKDOWN_LINK = /\[([^\]]*)\]\((\S+?)\)/g;

/**
 * The titled links a read document lists: a `<urlset>` sitemap's entries
 * titled from their URL, an `llms.txt` file's links by their text, the
 * homepage's anchors by their text (from their URL when an anchor holds only
 * an image). A sitemap index lists sitemaps, which are read on their own.
 */
function listedLinks(
  document: ReadDocument,
): { href: string; title: string }[] {
  if (document.kind === 'sitemap') {
    if (!/<urlset/i.test(document.text)) return [];
    return [...document.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].flatMap(
      (match) =>
        match[1] !== undefined && URL.canParse(match[1])
          ? [{ href: match[1], title: slugTitle(match[1]) }]
          : [],
    );
  }
  if (document.kind === 'llms_txt')
    return [...document.text.matchAll(MARKDOWN_LINK)].flatMap(
      ([, title, href]) =>
        title === undefined || href === undefined
          ? []
          : [{ href, title: title.trim() }],
    );
  if (document.kind === 'homepage')
    return [...document.text.matchAll(ANCHOR)].flatMap(([, href, inner]) =>
      href === undefined || inner === undefined
        ? []
        : [
            {
              href,
              title: inner
                .replace(/<[^>]*>/g, ' ')
                .replace(/\s+/g, ' ')
                .trim(),
            },
          ],
    );
  return [];
}

/**
 * Every page the company lists itself, for a model to choose from: the
 * entries of its sitemaps, the links of its `llms.txt` files and its
 * homepage's links, on its registrable domain (any host), once per URL under
 * the first title found. Nothing is filtered by what a page is about and
 * nothing is cut: Parcelbox's help pages are listed only in its Swedish
 * sitemap, under no docs or pricing path (parcel.example.org/sitemap.xml/se,
 * 2026-11-08).
 */
export function inventory(
  documents: readonly ReadDocument[],
  domain: string,
): InventoryEntry[] {
  const entries = new Map<string, InventoryEntry>();
  for (const document of documents) {
    for (const { href, title } of listedLinks(document)) {
      if (!URL.canParse(href, document.finalUrl)) continue;
      const url = new URL(href, document.finalUrl);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
      if (registrableDomain(url.hostname, { privateSuffixes: true }) !== domain)
        continue;
      url.hash = '';
      const key = url.toString();
      if (entries.has(key)) continue;
      entries.set(key, { url: key, title: title || slugTitle(key) });
    }
  }
  return [...entries.values()];
}

/** The inventory as the Markdown list a model reads: `- [Title](url)` lines. */
export function inventoryMarkdown(entries: readonly InventoryEntry[]): string {
  return entries.map(({ url, title }) => `- [${title}](${url})`).join('\n');
}

/** The URL compared without a trailing slash, as a page's own address. */
function withoutTrailingSlash(url: string): string {
  return url.replace(/\/$/, '');
}

/**
 * Whether a captured homepage links to no page but itself: a page the
 * browser builds from scripts, whose HTML names no other page, so the caller
 * asks for it rendered. parcel.example.org's HTML holds one anchor, its logo, to
 * https://parcel.example.org/sv-SE, the page's own canonical address (2026-11-08).
 * The page is itself at the URL asked for, the URL it ended at, and its
 * `<link rel="canonical">`.
 */
export function hasNoLinks(homepage: ReadDocument, domain: string): boolean {
  const canonical =
    /<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(
      homepage.text,
    )?.[1];
  const itself = new Set(
    [homepage.url, homepage.finalUrl, canonical].flatMap((url) =>
      url !== undefined && URL.canParse(url, homepage.finalUrl)
        ? [withoutTrailingSlash(new URL(url, homepage.finalUrl).toString())]
        : [],
    ),
  );
  return sameDomainLinks(homepage.text, homepage.finalUrl, domain).every(
    (url) => itself.has(withoutTrailingSlash(url)),
  );
}

/**
 * The next round's URLs from the documents read so far, by kind:
 * what the exact readers pointed at, the files the documents link to, their
 * navigation and footer links, and the sitemap's docs, pricing and sign-up
 * entries, each without its fragment and without any URL already asked
 * for, and never the tools of an MCP server a card says is not the product.
 */
export function nextRoundUrls(input: {
  readonly documents: readonly ReadDocument[];
  readonly readerOutputs: readonly ReaderOutput[];
  readonly domain: string;
  readonly alreadyAsked: ReadonlySet<string>;
  readonly extra?: readonly CaptureRequestUrl[];
}): CaptureRequestUrl[] {
  const next = new Map<string, CaptureRequestUrl>();
  // A server a card says is not the product is never asked for its tools,
  // even when another card, or the newest full run, names it.
  const notProduct = new Set(
    input.readerOutputs.flatMap((output) => output.notProductServers ?? []),
  );
  const add = (entry: CaptureRequestUrl) => {
    // A fragment never changes what the server sends: one URL per document.
    const url = withoutFragment(entry.url);
    if (input.alreadyAsked.has(url) || next.has(url)) return;
    if (entry.kind === 'mcp_server' && notProduct.has(url)) return;
    next.set(url, { ...entry, url });
  };
  for (const output of input.readerOutputs) output.urls.forEach(add);
  for (const document of input.documents) {
    for (const url of [
      ...robotsSitemaps(document),
      ...pageLinks(document, input.domain),
    ])
      add({ url, kind: linkKind(url) });
    sitemapUrls(document).forEach(add);
  }
  input.extra?.forEach(add);
  return [...next.values()];
}

/**
 * The surfaces the vault needs a host for, by the host's first label: a status page's `status.` host, a web app's `app.` host, an
 * API's `api.` host.
 */
const HOST_LABELS = ['status', 'app', 'api'] as const;
export type HostLabel = (typeof HOST_LABELS)[number];

function hostLabel(host: string, domain: string): HostLabel | undefined {
  if (!host.endsWith(`.${domain}`)) return undefined;
  const first = host.split('.')[0];
  return HOST_LABELS.find((label) => label === first);
}

/**
 * The surfaces no URL found so far names a host for: the names DNS is asked
 * about, and only those. The URLs are the seed's and round 1's:
 * the sitemap's entries, the links and what the readers pointed at.
 */
export function surfacesWithoutHost(
  urls: readonly string[],
  domain: string,
): HostLabel[] {
  const named = new Set(
    urls.flatMap((url) => {
      const host = hostOf(url);
      const label = host === null ? undefined : hostLabel(host, domain);
      return label === undefined ? [] : [label];
    }),
  );
  return HOST_LABELS.filter((label) => !named.has(label));
}

/** A competitor's own homepage, captured in round 2 and read by the same readers. */
export function competitorHomepages(
  domains: readonly string[],
): CaptureRequestUrl[] {
  return [...new Set(domains)].sort().map((domain) => ({
    url: `https://${domain}/`,
    kind: 'competitor_homepage',
  }));
}

/**
 * The `llms.txt` of each of the company's other hosts round 1 reached
 * (decision F, 2026-11-08): a docs host lists its quickstart and how-to pages
 * there (Buildrunner's docs.build.example.com does; the site's own
 * www.build.example.com/llms.txt does not exist), so those pages are read and
 * their documented steps extracted. The site's own host is the seed's.
 */
export function hostLlmsTxtUrls(input: {
  readonly urls: readonly string[];
  readonly domain: string;
  /** The seed's URLs: their host's llms.txt was the seed's own. */
  readonly seedUrls: readonly string[];
}): CaptureRequestUrl[] {
  const hostWithPort = (url: string) =>
    URL.canParse(url) ? new URL(url).host : undefined;
  const seeded = new Set(input.seedUrls.map(hostWithPort));
  const hosts = new Set(
    input.urls.flatMap((url) => {
      if (!URL.canParse(url)) return [];
      const { host, hostname } = new URL(url);
      return !seeded.has(host) &&
        registrableDomain(hostname, { privateSuffixes: true }) === input.domain
        ? [host]
        : [];
    }),
  );
  return [...hosts]
    .sort()
    .map((host) => ({ url: `https://${host}/llms.txt`, kind: 'llms_txt' }));
}

/**
 * The registry documents of the packages the company's own pages install or
 * run (`installedPackages`), which round 2 captures: npm's package JSON and
 * PyPI's JSON API, the documents the registry reader reads.
 */
export function registryUrls(
  packages: readonly { readonly registry: string; readonly name: string }[],
): CaptureRequestUrl[] {
  return packages.flatMap(({ registry, name }) =>
    registry === 'npm'
      ? [
          {
            url: `https://registry.npmjs.org/${name.replace('/', '%2F')}`,
            kind: 'registry',
          },
        ]
      : registry === 'pypi'
        ? [{ url: `https://pypi.org/pypi/${name}/json`, kind: 'registry' }]
        : [],
  );
}
