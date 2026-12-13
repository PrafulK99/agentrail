import { getDomain, getDomainWithoutSuffix } from 'tldts';

import { hostOf } from './site.js';

/**
 * The readers of an address that need the Public Suffix List, from `tldts`:
 * served on their own (`@agentrail/readiness-contracts/registrable-domain`), apart from
 * `@agentrail/readiness-contracts/site`, because the list is about 128 KB minified and a
 * web page that only reads a host must not carry it (measured: on the one
 * shared contracts chunk it reached all 59 web routes). Pure.
 */

/**
 * Whether the Public Suffix List's private section counts, said at every
 * call because readers differ: with it, a site on a shared platform is its
 * own. Without it, the domain is the platform's (`vercel.app` or
 * `dbcloud.example.net`).
 */
export interface SuffixChoice {
  readonly privateSuffixes: boolean;
}

/**
 * The domain a company registered for an address (`docs.mailer.example.com` →
 * `example.com`), its private-suffix reading chosen by the caller: with
 * `privateSuffixes`, a deployment under `vercel.app` is its own site. With
 * the setting off, it resolves to `vercel.app`. Null for an IP address, `localhost` or a bare suffix.
 */
export function registrableDomain(
  address: string,
  { privateSuffixes }: SuffixChoice,
): string | null {
  const host = hostOf(address);
  if (host === null) return null;
  return getDomain(host, { allowPrivateDomains: privateSuffixes });
}

/**
 * The registrable domain without its public suffix, the name a company goes
 * by. For a deployment under `vercel.app` with `privateSuffixes`, this is the
 * deployment label. With the setting off, it is `vercel`. Null where `registrableDomain` is.
 */
export function domainWithoutSuffix(
  address: string,
  { privateSuffixes }: SuffixChoice,
): string | null {
  const host = hostOf(address);
  if (host === null) return null;
  return getDomainWithoutSuffix(host, { allowPrivateDomains: privateSuffixes });
}
