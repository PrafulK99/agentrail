import { getEmptyResult, parseImpl } from 'tldts-core';

/**
 * Which site an address is, one answer for every reader: the customer's
 * website input (the API, the web form, the onboarding preview), research's
 * keys and owners, the hosts a product may call, judging's requests, a
 * journey's links, the readiness collector's and checks' company hosts, the
 * capture screens and the discovery recorder's product hosts. Each
 * used to strip a scheme, a `www.` or a trailing slash its own way, so two
 * spellings of one site were two sites: Agentrail's MCP server stood in its
 * vault as both `mcp.agentrail.co/mcp` and `https://mcp.agentrail.co/mcp`.
 *
 * An address is a URL (`https://www.example.com/docs/`) or a bare name
 * (`example.com`, `mcp.example.com/mcp`, `api.example.net:8443`). The Public Suffix
 * List comes from `tldts`, and only `registrable-domain.ts`
 * (`@agentrail/readiness-contracts/registrable-domain`) reads it: this file
 * (`@agentrail/readiness-contracts/site`) loads `tldts-core` alone, so a web page that
 * reads a host does not carry the list. Neither is exported from the
 * package's index. Pure, and runs in Node and the browser alike: no `node:`
 * import. The hosted product's recording proxy keeps a Python twin of the
 * same host rule; the cases that hold the two in step live with that twin,
 * outside this package.
 */

/** A scheme followed by `//`: a full URL, not a bare name. */
const SCHEME = /^[a-z][a-z\d+.-]*:\/\//iu;

/**
 * A scheme with no `//` after it names no host: a package's key
 * (`npm:@acme/cli`), `mailto:`. A host with a port (`api.example.net:8443`) is
 * not one: a scheme is never followed by digits.
 */
const SCHEME_WITHOUT_HOST = /^[a-z][a-z\d+.-]*:(?!\/\/|\d)/iu;

/** Whether an address starts with a scheme and `//` (`https://mcp.example.com/mcp`), not a bare name (`mcp.example.com/mcp`). */
export function hasScheme(address: string): boolean {
  return SCHEME.test(address.trim());
}

/**
 * The host an address names, in lower case, with its scheme, user name and
 * password, port and trailing dot taken off: `example.com` for
 * `https://user:pw@EXAMPLE.com.:8443/docs`. Null when it names none (`''`,
 * `npm:@acme/cli`, anything with a backslash).
 */
export function hostOf(address: string): string | null {
  const text = address.trim();
  if (SCHEME_WITHOUT_HOST.test(text)) return null;
  // A backslash is read differently by every parser: WHATWG URL reads
  // `https://api.example.com\@attacker.com` as api.example.com, tldts reads the
  // same text without its scheme as attacker.com, and Python's urlsplit
  // reads attacker.com too. No real host has one, so it names none: the key
  // swap and the proxy's twin (site_hosts.py) can never disagree on it.
  if (text.includes('\\')) return null;
  // tldts lower-cases and drops the scheme, credentials, port and trailing
  // dots, and answers null for a name DNS cannot carry (`stripe.com pricing`).
  // `tldts`'s getHostname, from `tldts-core` alone: reading a host needs
  // none of the Public Suffix List, which would otherwise ride along into
  // every web page that reads one (`registrable-domain.ts` holds the
  // readers that need it). Step 0 is the hostname, and stops before any
  // suffix lookup.
  const host = parseImpl(
    text,
    0,
    () => undefined,
    undefined,
    getEmptyResult(),
  ).hostname;
  if (host === null || host === '') return null;
  // A name typed in Unicode (`münchen.example`) is written in its ASCII form, as
  // `new URL` writes it and as every stored host is (`xn--mnchen-3ya.example`).
  // An IP address is left alone: it is ASCII already. WHATWG URL's host
  // parser does the IDNA step in Node and the browser alike, where
  // node:url's domainToASCII exists only in Node.
  if (/^[\x00-\x7f]*$/u.test(host)) return host;
  return URL.parse(`http://${host}`)?.hostname || null;
}

/**
 * The host a person means by the site: `hostOf` without a leading `www.`,
 * so `https://www.stripe.com/` and `stripe.com/docs` are on one host,
 * `stripe.com`. Other sub-domains stay (`docs.stripe.com`).
 */
export function siteHost(address: string): string | null {
  const host = hostOf(address);
  return host === null ? null : withoutWww(host);
}

/**
 * A host already read (a stored one, or a URL's `hostname`) without a
 * leading `www.`, checked no further: for a reader that must keep the value
 * it was given even where `hostOf` finds no DNS name (`example.com,`, which
 * `normalizeWebsite` accepts as WHATWG URL does).
 */
export function withoutWww(host: string): string {
  return host.replace(/^www\./u, '');
}

/**
 * An address's path with no trailing slash, query or fragment: `/docs` for
 * `https://example.com/docs/?q=1`, `''` at the root. It keeps its case: servers
 * may tell `/MCP` from `/mcp`. Null when the address is no URL.
 */
export function pathOf(address: string): string | null {
  const url = urlOf(address);
  return url === null ? null : url.pathname.replace(/\/+$/u, '');
}

/**
 * An address without its query and fragment, which can hold a token minted
 * during a run (`/verify?token=…`): how a run's addresses are shown, in its
 * network record, its journey and the labels drawn from them. A URL with a
 * query or fragment comes back as URL writes it; text that is no URL
 * (`example.com/verify?token=x`) is cut at its first `?` or `#`.
 */
export function withoutQuery(address: string): string {
  const url = URL.parse(address);
  if (url === null) return address.replace(/[?#].*$/su, '');
  // An address with neither stays as it was written (`https://example.com`).
  if (url.search === '' && url.hash === '') return address;
  url.search = '';
  url.hash = '';
  return url.href;
}

/**
 * An address read as WHATWG URL reads it, `https://` assumed when it has no
 * scheme: `example.com/docs` is `https://example.com/docs`. Null when it is no
 * URL. The host is as URL writes it (lower case, ASCII, a trailing dot
 * kept), not checked as a DNS name: the reader of a customer's input keeps
 * what URL accepts (`websiteHost`).
 */
export function urlOf(address: string): URL | null {
  const text = address.trim();
  return URL.parse(hasScheme(text) ? text : `https://${text}`);
}

/**
 * A website's host as a customer's input is read, by the API
 * (`normalizeWebsite`), the web form's schema and the web's logo and name
 * previews alike: a URL's `hostname` in lower case with its trailing dots
 * off. Null when it names no domain, that is has no dot (`localhost`,
 * `acme`), so what one accepts the others accept. It keeps what WHATWG URL
 * accepts (`example.com,`), where `hostOf` would refuse it.
 */
export function websiteHost(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.+$/u, '');
  return host.includes('.') ? host : null;
}

/**
 * An address as a key where the path names the thing (an MCP server, an
 * API's base, a sign-up page): `siteHost` and `pathOf`.
 * `https://www.Example.com/MCP/` and `example.com/MCP` are both `example.com/MCP`;
 * `example.com/mcp/readonly` is another key. Null when the address names no
 * host or is no URL.
 */
export function siteKey(address: string): string | null {
  const host = siteHost(address);
  const path = pathOf(address);
  return host === null || path === null ? null : `${host}${path}`;
}

/** Whether two addresses are on one host, `www.` aside (`siteHost`); never for an address naming no host. */
export function sameSiteHost(a: string, b: string): boolean {
  const left = siteHost(a);
  return left !== null && left === siteHost(b);
}

/**
 * Whether an address is on a domain or one of its sub-domains, `www.`
 * aside on both: `app.ci-runner.example.com` is on `ci-runner.example.com`
 * and on `www.ci-runner.example.com`; `myci-runner.example.com` is on
 * neither. `domain` is an address too, read by `siteHost`. Never for either
 * naming no host.
 */
export function onSite(address: string, domain: string): boolean {
  const host = siteHost(address);
  const site = siteHost(domain);
  return (
    host !== null &&
    site !== null &&
    (host === site || host.endsWith(`.${site}`))
  );
}
