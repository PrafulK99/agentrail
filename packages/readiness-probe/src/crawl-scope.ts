import { type Surface } from '@agentrail/readiness-contracts';
import { registrableDomain } from '@agentrail/readiness-contracts/registrable-domain';
import { canonicalUrl, type UrlPolicy } from './url-policy.js';
/** The files at a host's root that agents read, wherever the entry page is. */
const probes = new Set([
  '/robots.txt',
  '/sitemap.xml',
  '/llms.txt',
  '/.well-known/llms.txt',
  '/.well-known/mcp',
  '/.well-known/mcp.json',
  '/docs/llms.txt',
  '/api/llms.txt',
  '/developers/llms.txt',
  '/guides/llms.txt',
  '/reference/llms.txt',
  '/pricing.md',
  '/.well-known/pricing.md',
  '/llms.md',
  '/agents.md',
  '/developers.md',
  '/api.md',
  '/index.md',
  '/skill.md',
  '/agent.md',
  '/developer.md',
  '/sandbox',
  '/docs/sandbox',
  '/docs/testing',
]);
const probe = (pathname: string) =>
  probes.has(pathname) || pathname.startsWith('/.well-known/agent-skills/');
function pathContains(entry: URL, target: URL): boolean {
  if (entry.pathname === target.pathname) return true;
  // A page's Markdown copy sits beside it: /docs has /docs.md.
  if (target.pathname === entry.pathname.replace(/\/$/u, '') + '.md')
    return true;
  if (/\.[a-z0-9]{1,8}$/iu.test(entry.pathname)) return false;
  return target.pathname.startsWith(entry.pathname.replace(/\/$/u, '') + '/');
}
type Scope = Omit<Surface, 'url'> & { url: URL };
/**
 * What a scan may fetch: what is under each URL it was given, and what is
 * under the URL each entry page lands on. An agent given `example.com` reads the
 * page wherever the site sends it, so where an entry page lands scopes the
 * crawl the same way a given URL does.
 */
export class CrawlScope {
  readonly targets: readonly Scope[];
  private readonly landings: Scope[] = [];
  constructor(surfaces: readonly Surface[], urlPolicy: UrlPolicy) {
    this.targets = surfaces.map((s) => ({
      ...s,
      url: canonicalUrl(s.url, urlPolicy),
    }));
  }
  private scopes(): readonly Scope[] {
    return [...this.targets, ...this.landings];
  }
  contains(url: URL, protocol = false): boolean {
    return this.scopes().some(
      (scope) =>
        scope.url.origin === url.origin &&
        (pathContains(scope.url, url) || (protocol && probe(url.pathname))),
    );
  }
  surfaceIds(url: URL): readonly string[] {
    return [
      ...new Set(
        this.scopes()
          .filter(
            (scope) =>
              scope.url.origin === url.origin && pathContains(scope.url, url),
          )
          .map((scope) => scope.id),
      ),
    ];
  }
  admit(
    url: URL,
    previous: URL | null,
    entry: boolean,
    protocol: boolean,
    surfaceIds: readonly string[],
  ): string | null {
    if (previous?.protocol === 'https:' && url.protocol === 'http:')
      return 'destination.out_of_scope';
    // An entry page is followed wherever its own redirects lead.
    if (entry && previous) return null;
    if (this.contains(url, protocol)) return null;
    // A redirect to another host of the same company is followed, as a link
    // to it is: stripe.com/docs/testing answers from docs.stripe.com.
    return previous && this.adopt(url, surfaceIds, protocol)
      ? null
      : 'destination.out_of_scope';
  }
  /** RFC 9309: a robots.txt redirect is followed, even to another host. */
  admitRobots(url: URL, previous: URL | null): string | null {
    return previous || url.pathname === '/robots.txt'
      ? null
      : 'destination.out_of_scope';
  }
  /**
   * A link to another host of the same company (`docs.example.com` from
   * `example.com`) brings that host's root into scope for the linking surfaces.
   * Whether the link is now in scope.
   */
  adopt(url: URL, surfaceIds: readonly string[], protocol: boolean): boolean {
    const company = registrableDomain(url.href, { privateSuffixes: true });
    // A link on a host already in scope is judged by the path rule alone.
    if (this.scopes().some((scope) => scope.url.origin === url.origin))
      return false;
    if (
      company === null ||
      !this.scopes().some(
        (scope) =>
          surfaceIds.includes(scope.id) &&
          registrableDomain(scope.url.href, { privateSuffixes: true }) ===
            company,
      )
    )
      return false;
    const root = new URL('/', url.origin);
    for (const target of this.targets)
      if (surfaceIds.includes(target.id))
        this.landings.push({ ...target, url: root });
    return this.contains(url, protocol);
  }
  /** Where an entry page landed: what is under it is in scope for its surfaces. */
  land(surfaceIds: readonly string[], url: URL): void {
    for (const target of this.targets)
      if (
        surfaceIds.includes(target.id) &&
        !this.surfaceIds(url).includes(target.id)
      )
        this.landings.push({ ...target, url });
  }
}
