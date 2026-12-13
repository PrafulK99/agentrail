import type { BrandVaultSnapshot } from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';
import { hostOf, pathOf } from '@agentrail/contracts/site';

/**
 * The product's places as the record states them, in `isProductHost`'s
 * entry form: one rule for a job attempt's hosts (brand discovery's
 * `job-task.ts`) and a run's (the workflow writer's `vaultReach`), so judging
 * a run never admits more than the attempt that wrote its workflow did.
 */

/**
 * The registrable domain of a site's own host, reading the Public Suffix
 * List's private section too, so a host on a shared platform is its own
 * (`acme.example.com`, never `vercel.app`, which would take in every app on
 * Vercel).
 */
function domainOf(host: string): string | undefined {
  return registrableDomain(host, { privateSuffixes: true }) ?? undefined;
}

/**
 * An address the record holds: a host, a host and path (`github.com/acme/tool`,
 * a website's key), or a URL; `website` when it is a website's.
 */
export interface RecordedAddress {
  readonly address: string;
  readonly website: boolean;
}

/** An address's host, lower case, and its path beyond "/" ('' at the root). */
function partsOf(
  address: string,
): { readonly host: string; readonly path: string } | undefined {
  // A package's key (`npm:@acme/cli`) names no host: no address.
  const host = hostOf(address);
  const path = pathOf(address);
  return host === null || path === null ? undefined : { host, path };
}

/**
 * The registrable domains the company owns: those of its key and its own
 * root hosts (`companyHosts`), less any the record shows it shares: a domain
 * one of its websites sits under a path on, with nothing of the record at
 * its root (no website, surface address or host there). A company whose
 * site is github.com/acme/tool has the key github.com, the host its site
 * shares, and owns none of it. Example Mail at example.org/products/inboxes
 * owns example.org when its API is at api.example.org.
 */
export function ownedDomains(
  companyHosts: readonly string[],
  addresses: readonly RecordedAddress[],
  companyName: string | undefined,
): string[] {
  const underPath = new Set<string>();
  const atRoot = new Set<string>();
  for (const { address, website } of addresses) {
    const parts = partsOf(address);
    const domain = parts === undefined ? undefined : domainOf(parts.host);
    if (parts === undefined || domain === undefined) continue;
    if (parts.path === '') atRoot.add(domain);
    else if (website) underPath.add(domain);
  }
  return companyHosts.flatMap((host) => {
    const domain = domainOf(host);
    return domain === undefined ||
      (underPath.has(domain) &&
        !atRoot.has(domain) &&
        !namedFor(domain, companyName))
      ? []
      : [domain];
  });
}

/**
 * Whether a domain is named for the company: its first label, without
 * hyphens, is the company's name run together or its first word
 * (`example.com` for "Example Mail", `example.net` for "Example Build"),
 * the same idea as the package and GitHub-org rules
 * (`carriesCompanyName`, `namedForCompany`: a domain label naming the
 * company), read against the company's name rather than its key: a company whose site is github.com/acme/tool has
 * the key github.com, whose label is no word of "Acme". A domain named for
 * the company is its own whatever path its website sits under (example.com/en,
 * a localised site); one that is not stays shared (parent's decision,
 * 2026-11-21).
 */
function namedFor(domain: string, companyName: string | undefined): boolean {
  if (companyName === undefined) return false;
  const label = (domain.split('.')[0] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, '');
  const words = companyName
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== '');
  // The name run together, or its first word: never any word, so "Acme for
  // GitHub" does not make github.com Acme's, nor "Acme Inc" inc.com.
  return label !== '' && (words.join('') === label || words[0] === label);
}

/**
 * An address as one of the product's places, in `isProductHost`'s entry
 * form: its host, or `host/path` where it has a path beyond "/" and is a
 * website's or on a host outside the company's own domains (the verifier's
 * own test, `hostScoped`). On the company's own host the whole host stays
 * its: an API's base path (`api.example.com/v1`) is on a host the product
 * owns (parent's ruling on #850).
 */
export function placeEntry(
  { address, website }: RecordedAddress,
  owned: readonly string[],
): string | undefined {
  const parts = partsOf(address);
  if (parts === undefined) return undefined;
  const { host, path } = parts;
  const ours = owned.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  return path !== '' && (website || !ours) ? `${host}${path}` : host;
}

/** A host fact as an address. */
function factAddress(
  value: { readonly host: string; readonly path?: string | undefined },
  website: boolean,
): RecordedAddress {
  return { address: `${value.host}${value.path ?? ''}`, website };
}

/**
 * The registrable domains the company owns, read from the record
 * (`ownedDomains`): its key and its own root host facts, with every
 * website, surface address and root host fact on the company and every
 * line, where research files a company's surfaces.
 */
export function ownedDomainsOf(snapshot: BrandVaultSnapshot): string[] {
  const { company } = snapshot;
  const addresses: RecordedAddress[] = [];
  for (const owner of [company, ...snapshot.products]) {
    for (const { value } of owner.facts.host ?? [])
      addresses.push(factAddress(value, false));
    for (const surface of owner.surfaces) {
      // A surface's key is its address (an API's host, a web app's host,
      // a website's host and path); a package's (`npm:acme`) is none.
      addresses.push({
        address: surface.key,
        website: surface.kind === 'website',
      });
      for (const { value } of surface.facts.host ?? [])
        addresses.push(factAddress(value, surface.kind === 'website'));
    }
  }
  // A host fact with a path is a place under that path, never the host.
  const companyHosts = [
    company.key,
    ...(company.facts.host ?? [])
      .filter(({ value }) => (value.path ?? '').replace(/\/+$/u, '') === '')
      .map(({ value }) => value.host),
  ];
  return ownedDomains(
    companyHosts,
    addresses,
    company.facts.name?.[0]?.value.text,
  );
}

/**
 * The domains the company only shares: those of its key and its own root
 * hosts that the record shows it does not own (`ownedDomainsOf`), as
 * github.com is for a company whose site is github.com/acme/tool. A
 * product's own second domain (nextjs.org for Vercel) is not among them.
 */
export function sharedDomainsOf(snapshot: BrandVaultSnapshot): string[] {
  const { company } = snapshot;
  const owned = new Set(ownedDomainsOf(snapshot));
  return [
    company.key,
    ...(company.facts.host ?? [])
      .filter(({ value }) => (value.path ?? '').replace(/\/+$/u, '') === '')
      .map(({ value }) => value.host),
  ].flatMap((host) => {
    const domain = domainOf(host);
    return domain === undefined || owned.has(domain) ? [] : [domain];
  });
}

/**
 * Every host the record states, on the company and its lines (or the one
 * line given) and their surfaces, each as `placeEntry` has it: a product
 * under a path on a host it shares is only that path.
 */
export function recordedHosts(
  snapshot: BrandVaultSnapshot,
  productKey?: string,
): string[] {
  const owned = ownedDomainsOf(snapshot);
  const owners = [
    snapshot.company,
    ...snapshot.products.filter(
      ({ key }) => productKey === undefined || key === productKey,
    ),
  ];
  return [
    ...new Set(
      owners.flatMap((owner) =>
        [owner, ...owner.surfaces].flatMap(
          (one) =>
            one.facts.host?.flatMap(({ value }) => {
              const website = 'kind' in one && one.kind === 'website';
              const entry = placeEntry(factAddress(value, website), owned);
              return entry === undefined ? [] : [entry];
            }) ?? [],
        ),
      ),
    ),
  ];
}
