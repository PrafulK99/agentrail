import { createHash } from 'node:crypto';
import {
  type AgentReadinessSkillArtifactType,
  type Observation,
  type Surface,
} from '@agentrail/readiness-contracts';
import { registrableDomain } from '@agentrail/readiness-contracts/registrable-domain';
import {
  AGENT_READ_ACCEPT,
  body,
  document,
  isNotAPage,
  sampledSkillArtifact,
  parseDocument,
  parseMarkdown,
  parseLinkFields,
  parseRobots,
  robotsAllows,
  parseSitemap,
  publicLinkUrl,
  successful,
} from '@agentrail/agent-readiness';
import {
  PAGE_ACCEPT,
  collectScopedHttp,
  type Admission,
} from './http-client.js';
import { CrawlScope } from './crawl-scope.js';
import {
  captureId,
  captured,
  failureState,
  stopReason,
  type CollectionContext,
} from './types.js';

/**
 * Renders one admitted page in Chrome; every content page is seen both ways.
 * An entry page's accessibility tree is read too.
 */
export type RenderPage = (
  input: { url: string; surfaceIds: readonly string[]; entry: boolean },
  admitDocument: Admission,
) => Promise<Observation>;
interface Item {
  url: string;
  /** A `file` is read and recorded; nothing in it is followed. */
  purpose: 'content' | 'sitemap' | 'llms' | 'robots' | 'file';
  depth: number;
  entry: boolean;
  core: boolean;
  /** A root file agents read, fetched in the metadata stage. */
  rootFile: boolean;
  /** Read the way agent software reads it: robots.txt is not consulted. */
  direct: boolean;
  /** What the request asks for, when not what its purpose asks for. */
  accept?: string;
  /** Read wherever it is, outside the scan's scope: a skill artifact. */
  anywhere?: boolean;
  /**
   * The skill artifact the index's check samples, by the type its entry
   * declares: an archive is read for its digest only (`BodyRead`), a
   * skill-md as text. It is read even when a page linked the same address.
   */
  artifact?: AgentReadinessSkillArtifactType;
  /**
   * Read as a normal browser though it is not a page the crawl follows: the
   * sandbox addresses and the made-up address, which the method asks as a
   * normal request.
   */
  browser?: boolean;
  surfaceIds: readonly string[];
}
/** The pages a company's about, contact, privacy, developer and price facts live on. */
const TRUST_PAGES = [
  '/about',
  '/contact',
  '/privacy',
  '/developers',
  '/pricing',
];
/**
 * The root Markdown files an agent arriving cold tries, as the method reads
 * them (/auth.md is read by the metadata crawl).
 */
const ROOT_MARKDOWN = [
  '/llms.md',
  '/agents.md',
  '/developers.md',
  '/api.md',
  '/index.md',
  '/skill.md',
  '/agent.md',
  '/developer.md',
];
/** The section llms.txt files the method tries on every site. */
const SECTION_LLMS = [
  '/docs/llms.txt',
  '/api/llms.txt',
  '/developers/llms.txt',
  '/guides/llms.txt',
  '/reference/llms.txt',
];
/** The made-up address of a scan, named from its id. */
function madeUpPath(scanId: string): string {
  return createHash('sha256').update(scanId).digest('hex').slice(0, 24);
}
/** A page's Markdown copy: `/docs/page` has `/docs/page.md`, `/` has `/index.md`. */
export function markdownCopy(url: string): string | null {
  const copy = new URL(url);
  if (copy.pathname.endsWith('.md')) return null;
  copy.search = '';
  copy.hash = '';
  copy.pathname += copy.pathname.endsWith('/') ? 'index.md' : '.md';
  return copy.href;
}
/**
 * The artifact of an Agent Skills index whose digest its check compares
 * (`sampledSkillArtifact`): its resolved address and the type its entry
 * declares. None for an index the check does not sample.
 */
function listedSkill(
  o: Observation,
): { url: string; type: AgentReadinessSkillArtifactType } | null {
  const parsed = document(o);
  if (parsed.reason) return null;
  const sampled = sampledSkillArtifact(parsed.value, o.finalUrl);
  return sampled && { url: sampled.url, type: sampled.type };
}
/**
 * How much of an answer's body the crawl reads (`BodyRead`): a link may lead
 * to a download, so a page is read only if it is one; the sampled skill
 * archive for its digest; a file asked for by name, and a skill-md, whole.
 */
function bodyRead(item: Item): { read?: 'page' | 'archive' } {
  if (item.artifact)
    return item.artifact === 'archive' ? { read: 'archive' } : {};
  return item.purpose === 'content' ? { read: 'page' } : {};
}
/** Whether a page read is also opened in Chrome: not one that led to a download. */
function rendered(item: Item, o: Observation): boolean {
  return item.purpose === 'content' && !isNotAPage(o);
}
/**
 * Why an address is read, which a second discovery of it never changes:
 * a page read (a link the crawl follows), a file asked for by name (robots.txt,
 * a sitemap, llms.txt, a root file, a Markdown copy), or the skill artifact.
 * One address found both ways is read both ways: a homepage that links its
 * own /pricing.md does not turn that named file into a page the crawl may
 * skip as a download.
 */
type CrawlReadKind = 'page' | 'file' | 'artifact';

function readKindOf(item: Pick<Item, 'artifact' | 'purpose'>): CrawlReadKind {
  if (item.artifact) return 'artifact';
  return item.purpose === 'content' ? 'page' : 'file';
}

/** Tracks visited URLs per `CrawlReadKind` without ad-hoc key prefixes. */
class VisitLedger {
  private readonly visitedByKind: Readonly<Record<CrawlReadKind, Set<string>>> =
    {
      page: new Set(),
      file: new Set(),
      artifact: new Set(),
    };

  has(kind: CrawlReadKind, url: string): boolean {
    return this.visitedByKind[kind].has(url);
  }

  add(kind: CrawlReadKind, url: string): void {
    this.visitedByKind[kind].add(url);
  }
}
/**
 * Removes and returns the best item, when `accept` takes it: one pass instead
 * of a sort every turn. The first of equals wins, as a stable sort gives.
 */
export function takeBest<T>(
  items: T[],
  rank: (a: T, b: T) => number,
  accept: (item: T) => boolean = () => true,
): T | undefined {
  let best: { item: T; index: number } | undefined;
  for (const [index, item] of items.entries())
    if (!best || rank(item, best.item) < 0) best = { item, index };
  if (!best || !accept(best.item)) return undefined;
  items.splice(best.index, 1);
  return best.item;
}
type RobotsPolicy = ReturnType<typeof parseRobots>;
/**
 * A robots.txt as RFC 9309 reads it: one that was fetched gives its rules (an
 * HTML page has none), one the server calls unavailable (any 4xx) gives none,
 * and one that could not be reached (5xx, no answer) means nothing on that
 * host is fetched: null.
 */
export function collectedPolicy(o: Observation): RobotsPolicy | null {
  const status = o.response.status ?? 0;
  if (successful(o)) return parseRobots(body(o));
  if (o.state === 'missing' || (status >= 400 && status < 500))
    return parseRobots('');
  return null;
}
function referencePurpose(link: {
  url: string;
  relations: readonly string[];
}): Item['purpose'] {
  if (link.relations.includes('sitemap')) return 'sitemap';
  return new URL(link.url).pathname.endsWith('/llms.txt') ? 'llms' : 'content';
}
function referenceItems(
  o: Observation,
  item: Item,
): { items: Item[]; incomplete: boolean } {
  const items: Item[] = [];
  const add = (url: string, purpose: Item['purpose'], depth = item.depth + 1) =>
    items.push({
      url,
      purpose,
      depth,
      entry: false,
      core: false,
      rootFile: false,
      direct: false,
      surfaceIds: item.surfaceIds,
    });
  const type =
    o.response.headers.find((h) => h.name === 'content-type')?.value ?? '';
  if (type.includes('xml') || new URL(item.url).pathname.endsWith('.xml')) {
    const map = parseSitemap(body(o));
    if (map.state === 'complete' || map.state === 'truncated')
      for (const url of map.locations)
        add(url, map.kind === 'index' ? 'sitemap' : 'content');
    return { items, incomplete: map.state === 'truncated' };
  }
  if (
    type.includes('markdown') ||
    new URL(item.url).pathname.endsWith('/llms.txt')
  ) {
    const markdown = parseMarkdown(body(o));
    // The site's own root llms.txt, read among the core indexes.
    const root = item.core && new URL(item.url).pathname === '/llms.txt';
    for (const url of markdown.links) {
      if (!URL.canParse(url, o.finalUrl)) continue;
      const target = new URL(url, o.finalUrl);
      // The section llms.txt files the root llms.txt links to on its own
      // host are read first, beside the other section indexes, as the method
      // tries those first (mailer.example's links /support/llms.txt, which a
      // budget spent on its other links never reached).
      if (
        root &&
        target.origin === new URL(o.finalUrl).origin &&
        target.pathname.endsWith('/llms.txt')
      )
        items.push({
          url: target.href,
          purpose: 'llms',
          depth: 0,
          entry: false,
          core: false,
          rootFile: true,
          direct: false,
          accept: 'text/plain, text/markdown',
          surfaceIds: item.surfaceIds,
        });
      else add(target.href, 'content');
    }
    return { items, incomplete: !markdown.complete };
  }
  if (!type.includes('html')) return { items, incomplete: false };
  const doc = parseDocument(body(o), o.finalUrl);
  for (const link of doc.links) {
    if (
      link.navigation ||
      link.relations.some((rel) =>
        [
          'sitemap',
          'alternate',
          'describedby',
          'help',
          'next',
          'prev',
        ].includes(rel),
      )
    )
      add(link.url, referencePurpose(link));
  }
  const headers = parseLinkFields(
    o.response.headers.filter((h) => h.name === 'link').map((h) => h.value),
    o.finalUrl,
  );
  for (const link of headers.links)
    if (
      link.context === o.finalUrl &&
      link.relations.some((rel) =>
        ['help', 'next', 'sitemap', 'alternate', 'describedby'].includes(rel),
      )
    )
      add(link.url, referencePurpose(link));
  return { items, incomplete: !doc.complete || !headers.complete };
}
export class CrawlSession {
  private readonly scope: CrawlScope;
  private readonly observed: Observation[] = [];
  /** Each host's robots.txt, by origin; null when it could not be reached. */
  private readonly policies = new Map<string, RobotsPolicy | null>();
  private readonly policyReads = new Map<string, Promise<void>>();
  private readonly visited = new VisitLedger();
  private readonly queue: Item[] = [];
  private essentialsCollected = false;
  /** Told of each observation as it is kept, while a stage asks for that. */
  private onKept: ((observation: Observation) => void) | undefined;
  private keep(observation: Observation): void {
    const kept = captured(this.context, observation);
    this.observed.push(kept);
    this.onKept?.(kept);
  }
  private readonly pageCounts = new Map<string, number>();
  constructor(
    surfaces: readonly Surface[],
    private readonly context: CollectionContext,
    private readonly render?: RenderPage,
  ) {
    this.scope = new CrawlScope(surfaces, context.urlPolicy);
  }
  private coverage(item: Item, reason: string): void {
    this.keep({
      id: captureId(
        this.context,
        item.url + ':' + reason,
        this.context.nextOrdinal(),
      ),
      attemptId: this.context.scanId,
      resourceId: item.url,
      surfaceIds: item.surfaceIds,
      requestedUrl: item.url,
      finalUrl: item.url,
      capturedAt: this.context.referenceTime,
      kind: 'http',
      request: { method: 'GET', headers: [], bodySha256: null },
      response: { status: null, headers: [], text: null },
      state: failureState(reason),
      reasonCode: reason,
      payload: null,
    });
  }
  private enqueue(item: Item): void {
    const url = publicLinkUrl(item.url);
    if (!url) return;
    const kind = readKindOf(item);
    if (this.visited.has(kind, url)) return;
    const queued = this.queue.find(
      (candidate) => candidate.url === url && readKindOf(candidate) === kind,
    );
    if (queued) {
      queued.entry ||= item.entry;
      queued.core ||= item.core;
      queued.rootFile ||= item.rootFile;
      queued.surfaceIds = [
        ...new Set([...queued.surfaceIds, ...item.surfaceIds]),
      ];
      return;
    }
    this.queue.push({ ...item, url });
  }
  private enqueueIndexes(item: Item, entry: URL): void {
    const directory = /\.[a-z0-9]{1,8}$/iu.test(entry.pathname)
      ? new URL('./', entry)
      : new URL(entry.href.endsWith('/') ? entry.href : entry.href + '/');
    for (const path of [
      '/sitemap.xml',
      '/llms.txt',
      new URL('llms.txt', directory).pathname,
    ])
      this.enqueue({
        ...item,
        url: new URL(path, entry).href,
        purpose: path.endsWith('/llms.txt') ? 'llms' : 'sitemap',
        depth: 0,
        entry: false,
        core: true,
      });
  }
  /**
   * The root files agents read where the entry page landed (stage 2), and the
   * pages a company's facts live on (stage 3). A made-up address under the
   * entry page shows how the site answers for a page that does not exist.
   */
  private enqueueRootFiles(item: Item, entry: URL): void {
    const directory = /\.[a-z0-9]{1,8}$/iu.test(entry.pathname)
      ? new URL('./', entry)
      : new URL(entry.href.endsWith('/') ? entry.href : entry.href + '/');
    const file = (
      path: string,
      accept: string,
      direct: boolean,
      purpose: Item['purpose'] = 'file',
      browser = false,
    ) =>
      this.enqueue({
        ...item,
        url: new URL(path, directory).href,
        purpose,
        browser,
        depth: 0,
        entry: false,
        core: false,
        rootFile: true,
        direct,
        accept,
      });
    file('/.well-known/llms.txt', 'text/plain, text/markdown', false, 'llms');
    file('/.well-known/mcp', 'application/json', true);
    file('/.well-known/mcp.json', 'application/json', true);
    for (const path of SECTION_LLMS)
      file(path, 'text/plain, text/markdown', false, 'llms');
    file('/.well-known/agent-skills/index.json', 'application/json', true);
    file('/pricing.md', 'text/markdown, text/plain', false);
    file('/.well-known/pricing.md', 'text/markdown, text/plain', false);
    for (const path of ROOT_MARKDOWN)
      file(path, 'text/markdown, text/plain', false);
    // Where a sandbox or test mode is documented, as the method looks for one.
    for (const path of ['/sandbox', '/docs/sandbox', '/docs/testing'])
      file(path, PAGE_ACCEPT, false, 'file', true);
    for (const path of TRUST_PAGES)
      this.enqueue({
        ...item,
        url: new URL(path, entry).href,
        purpose: 'content',
        depth: 0,
        entry: false,
        core: false,
        rootFile: false,
        direct: false,
      });
  }
  /**
   * The llms.txt of each top-level section the entry page's navigation or
   * header links to on its own host (`/pricing` gives `/pricing/llms.txt`),
   * as the method tries them.
   */
  private enqueueSectionIndexes(item: Item, o: Observation): void {
    if (
      !/^text\/html\b/iu.test(
        o.response.headers.find((h) => h.name === 'content-type')?.value ?? '',
      )
    )
      return;
    const landed = new URL(o.finalUrl);
    for (const link of parseDocument(body(o), o.finalUrl).links) {
      const url = new URL(link.url);
      const section = url.pathname.split('/')[1];
      if (!link.header || url.origin !== landed.origin || !section) continue;
      this.enqueue({
        ...item,
        url: new URL(`/${section}/llms.txt`, landed).href,
        purpose: 'llms',
        depth: 0,
        entry: false,
        core: false,
        rootFile: true,
        direct: false,
        accept: 'text/plain, text/markdown',
      });
    }
  }
  private async collectPolicies(): Promise<void> {
    for (const surface of this.scope.targets) {
      const item = {
        url: surface.url.href,
        purpose: 'content' as const,
        depth: 0,
        entry: true,
        core: true,
        rootFile: false,
        direct: false,
        surfaceIds: [surface.id],
      };
      this.enqueue(item);
    }
    for (const surface of this.scope.targets)
      await this.readPolicy(surface.url.origin, [surface.id]);
  }
  /** One host's robots.txt, read once; everything bound for that host waits on it. */
  private readPolicy(
    origin: string,
    surfaceIds: readonly string[],
  ): Promise<void> {
    let read = this.policyReads.get(origin);
    if (!read) {
      read = this.collectPolicy(origin, surfaceIds);
      this.policyReads.set(origin, read);
    }
    return read;
  }
  private async collectPolicy(
    origin: string,
    surfaceIds: readonly string[],
  ): Promise<void> {
    const url = new URL('/robots.txt', origin).href;
    this.visited.add('file', url);
    const o = await collectScopedHttp(
      // robots.txt is read as the agent whose rules the scan obeys.
      {
        url,
        method: 'GET',
        accept: 'text/plain',
        surfaceIds,
        userAgent: this.context.userAgents.scan,
      },
      this.context,
      (target, previous) => this.scope.admitRobots(target, previous),
    );
    this.keep(o);
    const policy = collectedPolicy(o);
    this.policies.set(origin, policy);
    // A robots.txt that redirected to another host's /robots.txt is that
    // host's file too; one that landed on any other page is not.
    const final = new URL(o.finalUrl),
      landed = final.origin;
    if (final.pathname === '/robots.txt' && !this.policyReads.has(landed)) {
      this.policies.set(landed, policy);
      this.policyReads.set(landed, Promise.resolve());
    }
    if (policy)
      for (const sitemap of policy.sitemaps)
        this.enqueue({
          url: sitemap,
          purpose: 'sitemap',
          depth: 0,
          entry: false,
          core: false,
          rootFile: false,
          direct: false,
          surfaceIds,
        });
    // NLWeb's schemamap lines point agents at structured data feeds.
    if (successful(o))
      for (const line of body(o).split(/\r?\n/u)) {
        const target = /^\s*schemamap\s*:\s*(\S+)/iu.exec(line)?.[1];
        if (target && URL.canParse(target, o.finalUrl))
          this.enqueue({
            url: new URL(target, o.finalUrl).href,
            purpose: 'file',
            depth: 0,
            entry: false,
            core: false,
            rootFile: true,
            direct: false,
            surfaceIds,
          });
      }
  }
  private async admission(
    item: Item,
    url: URL,
    previous: URL | null,
  ): Promise<string | null> {
    const denied = item.anywhere
      ? null
      : this.scope.admit(
          url,
          previous,
          item.entry,
          item.purpose !== 'content',
          item.surfaceIds,
        );
    if (denied) return denied;
    if (item.direct) return null;
    // An entry page can redirect, and a link can lead, to a host the scan has
    // not met: its robots.txt is read before anything is asked of it.
    await this.readPolicy(url.origin, item.surfaceIds);
    const policy = this.policies.get(url.origin);
    if (!policy) return 'collection.robots_unreachable';
    const allowed = robotsAllows(
      policy,
      this.context.userAgents.agent.name,
      url.pathname + url.search,
    );
    return allowed === true
      ? null
      : allowed === false
        ? 'destination.robots_disallowed'
        : 'collection.robots_match_exhausted';
  }
  private async collectItem(item: Item): Promise<void> {
    const target = new URL(item.url),
      protocol = item.purpose !== 'content';
    if (
      !item.anywhere &&
      !this.scope.contains(target, protocol) &&
      !this.scope.adopt(target, item.surfaceIds, protocol)
    ) {
      this.coverage(item, 'destination.out_of_scope');
      return;
    }
    if (item.purpose === 'content')
      for (const id of item.surfaceIds)
        this.pageCounts.set(id, (this.pageCounts.get(id) ?? 0) + 1);
    const o = await collectScopedHttp(
      {
        url: item.url,
        method: 'GET',
        accept:
          item.accept ??
          (item.purpose !== 'content'
            ? 'text/plain, application/xml, text/markdown'
            : PAGE_ACCEPT),
        surfaceIds: item.surfaceIds,
        // A page is read as a normal browser; a file agents read (robots.txt,
        // a sitemap, llms.txt, a well-known file, a skill) as ChatGPT-User.
        ...(item.purpose === 'content' || item.browser
          ? {}
          : { userAgent: this.context.userAgents.scan }),
        ...bodyRead(item),
        ...(item.artifact ? { skillArtifact: item.artifact } : {}),
      },
      this.context,
      (url, previous) => this.admission(item, url, previous),
    );
    if (item.entry) this.scope.land(item.surfaceIds, new URL(o.finalUrl));
    this.keep({
      ...o,
      surfaceIds: [
        ...new Set([
          ...o.surfaceIds,
          ...this.scope.surfaceIds(new URL(o.finalUrl)),
        ]),
      ].sort(),
    });
    // A link that led to a download is not opened in Chrome either: Chrome
    // would fetch it whole, and play a video or show a PDF inline.
    if (this.render && rendered(item, o))
      this.keep(
        await this.render(
          { url: item.url, surfaceIds: item.surfaceIds, entry: item.entry },
          (url, previous) => this.admission(item, url, previous),
        ),
      );
    // llms.txt and sitemap.xml are looked for where the entry page landed,
    // never at the host it redirected away from.
    if (item.entry) {
      this.enqueueIndexes(item, new URL(o.finalUrl));
      this.enqueueRootFiles(item, new URL(o.finalUrl));
    }
    if (!successful(o)) return;
    if (item.entry) this.enqueueSectionIndexes(item, o);
    if (item.purpose === 'file') {
      const skill =
        new URL(o.finalUrl).pathname === '/.well-known/agent-skills/index.json'
          ? listedSkill(o)
          : null;
      // The listed artifact is read wherever the index points, as the
      // software that installs a skill does (an index may list artifacts
      // hosted elsewhere, on a code host).
      if (skill)
        this.enqueue({
          ...item,
          url: skill.url,
          accept: skill.type === 'archive' ? '*/*' : 'text/markdown, */*',
          anywhere: true,
          artifact: skill.type,
        });
      return;
    }
    // A page's Markdown copy: only a web page has one.
    const copy =
      item.purpose === 'content' &&
      /^text\/html\b/iu.test(
        o.response.headers.find((h) => h.name === 'content-type')?.value ?? '',
      )
        ? markdownCopy(o.finalUrl)
        : null;
    if (copy)
      this.enqueue({
        ...item,
        url: copy,
        purpose: 'file',
        entry: false,
        core: false,
        rootFile: false,
        accept: 'text/markdown, text/plain',
      });
    const references = referenceItems(o, item);
    if (references.incomplete)
      this.coverage(item, 'collection.reference_expansion_exhausted');
    for (const next of references.items) this.enqueue(next);
  }
  /** The next item to fetch, or undefined when none may start now. */
  private take(accept: (item: Item) => boolean): Item | undefined {
    // Only confirmed entries and fixed conventional indexes are core. A
    // robots file can advertise arbitrarily many top-level sitemap documents.
    // Root files come next, so their stage takes every one of them.
    const sampled = (item: Item) =>
      Math.min(...item.surfaceIds.map((id) => this.pageCounts.get(id) ?? 0));
    const rank = (a: Item, b: Item) =>
      Number(b.entry) - Number(a.entry) ||
      Number(b.core) - Number(a.core) ||
      Number(b.rootFile) - Number(a.rootFile) ||
      sampled(a) - sampled(b) ||
      a.depth - b.depth ||
      (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
    for (;;) {
      const first = takeBest(this.queue, rank, accept);
      if (!first) return undefined;
      const kind = readKindOf(first);
      if (this.visited.has(kind, first.url)) continue;
      this.visited.add(kind, first.url);
      return first;
    }
  }
  /** Fetches up to `pageConcurrency` accepted items at once until none is left. */
  private async drain(accept: (item: Item) => boolean): Promise<void> {
    const active = new Set<Promise<void>>();
    for (;;) {
      const stopped = stopReason(this.context);
      if (stopped) {
        const item = this.take(accept);
        if (item) this.coverage(item, stopped);
        break;
      }
      const item =
        active.size < this.context.pageConcurrency
          ? this.take(accept)
          : undefined;
      if (item) {
        const fetching: Promise<void> = this.collectItem(item).finally(() =>
          active.delete(fetching),
        );
        active.add(fetching);
        continue;
      }
      if (!active.size) break;
      await Promise.race(active);
    }
    await Promise.all(active);
  }
  /**
   * Each entry address asked as each AI agent and for Markdown. They pass the same robots.txt admission as the page itself, so
   * none is sent where robots.txt keeps ChatGPT-User out.
   */
  private async collectEntryVariants(): Promise<void> {
    for (const surface of this.scope.targets) {
      const item: Item = {
        url: surface.url.href,
        purpose: 'content',
        depth: 0,
        entry: true,
        core: true,
        rootFile: false,
        direct: false,
        surfaceIds: [surface.id],
      };
      const reads = [
        // Pinned to HTML, as the method asks: what comes back is what the
        // site chose for that agent, not what it negotiated.
        ...this.context.userAgents.agentReads.map((userAgent) => ({
          url: item.url,
          accept: AGENT_READ_ACCEPT,
          userAgent,
        })),
        { url: item.url, accept: 'text/markdown' },
      ];
      // Page reads: an entry address that leads to a download (an installer,
      // a PDF) is recorded each time, never read whole six times over.
      for (const read of reads)
        this.keep(
          await collectScopedHttp(
            {
              ...read,
              method: 'GET',
              surfaceIds: item.surfaceIds,
              read: 'page',
            },
            this.context,
            (url, previous) => this.admission(item, url, previous),
          ),
        );
      const landed = this.observed.find(
        (o) =>
          o.kind === 'http' &&
          o.requestedUrl === item.url &&
          !o.request.headers.some(
            (h) => h.name === 'accept' && h.value === AGENT_READ_ACCEPT,
          ),
      );
      const root = new URL('/', landed?.finalUrl ?? item.url);
      await this.collectMadeUp(item, root);
      for (const docs of this.docsRoots(landed))
        await this.collectDocsReads(item, docs);
    }
  }
  /**
   * The made-up address under a host's root, asked twice one after the
   * other as the method asks it: as a normal request, then for Markdown,
   * both as a normal browser.
   */
  private async collectMadeUp(item: Item, root: URL): Promise<void> {
    const file: Item = {
      ...item,
      url: new URL(madeUpPath(this.context.scanId), root).href,
      purpose: 'file',
      entry: false,
      core: false,
      rootFile: true,
      browser: true,
    };
    for (const accept of [PAGE_ACCEPT, 'text/markdown'])
      this.keep(
        await collectScopedHttp(
          {
            url: file.url,
            accept,
            method: 'GET',
            surfaceIds: item.surfaceIds,
            read: 'page',
          },
          this.context,
          (url, previous) => this.admission(file, url, previous),
        ),
      );
  }
  /**
   * The docs host of a site: `docs.<the site's domain>` when the entry page
   * links to it (the method probes "docs.<domain>" beside the site). A docs
   * address the scan was given is an entry of its own, read the same way.
   */
  private docsRoots(landed: Observation | undefined): URL[] {
    if (!landed || !successful(landed)) return [];
    const site = new URL(landed.finalUrl);
    const domain = registrableDomain(site.href, { privateSuffixes: true });
    if (!domain) return [];
    const roots = new Map<string, URL>();
    for (const link of parseDocument(body(landed), landed.finalUrl).links) {
      const url = new URL(link.url);
      if (
        url.hostname === `docs.${domain}` &&
        url.origin !== site.origin &&
        !this.scope.targets.some((t) => t.url.origin === url.origin)
      )
        roots.set(url.origin, new URL('/', url));
    }
    return [...roots.values()];
  }
  /** A docs root asked as each agent, and its made-up address twice. */
  private async collectDocsReads(item: Item, root: URL): Promise<void> {
    if (
      !this.scope.contains(root) &&
      !this.scope.adopt(root, item.surfaceIds, false)
    ) {
      this.coverage({ ...item, url: root.href }, 'destination.out_of_scope');
      return;
    }
    const docs: Item = { ...item, url: root.href, entry: false };
    for (const userAgent of this.context.userAgents.agentReads)
      this.keep(
        await collectScopedHttp(
          {
            url: root.href,
            accept: AGENT_READ_ACCEPT,
            userAgent,
            method: 'GET',
            surfaceIds: item.surfaceIds,
            read: 'page',
          },
          this.context,
          (url, previous) => this.admission(docs, url, previous),
        ),
      );
    await this.collectMadeUp(item, root);
  }
  /** Stage 1: robots.txt, entry pages plain and in Chrome, the core indexes. */
  async collectEssentials(): Promise<readonly Observation[]> {
    if (!this.essentialsCollected) {
      this.context.stage('robots');
      await this.collectPolicies();
      // Entry pages first: where each one lands decides what else is in scope.
      this.context.stage('homepage');
      await this.drain((item) => item.entry);
      this.context.stage('indexes');
      await this.drain((item) => item.core);
      this.context.stage('agent_views');
      await this.collectEntryVariants();
      this.essentialsCollected = true;
    }
    return [...this.observed];
  }
  /** Stage 2: the root files agents read, beside the metadata crawl. */
  async collectRootFiles(): Promise<readonly Observation[]> {
    await this.collectEssentials();
    const offset = this.observed.length;
    await this.drain((item) => item.rootFile);
    return this.observed.slice(offset);
  }
  /**
   * Stage 3: every other page in scope. `each` is told of every observation
   * as it is kept, in the order returned.
   */
  async collectRemaining(
    each: (observation: Observation) => void,
  ): Promise<readonly Observation[]> {
    await this.collectEssentials();
    const offset = this.observed.length;
    this.onKept = each;
    try {
      await this.drain(() => true);
    } finally {
      this.onKept = undefined;
    }
    return this.observed.slice(offset);
  }
  async run(): Promise<readonly Observation[]> {
    await this.collectEssentials();
    await this.collectRootFiles();
    await this.collectRemaining(() => undefined);
    return this.observed;
  }
}
