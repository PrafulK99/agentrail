/**
 * Places: a run's place is
 * kept only when it resolves to a surface the Brand Vault records under the
 * company or one of its products. A competitor's surface, a
 * search engine or an unknown host drops it. Pure: the snapshot comes in.
 */
import { hasScheme, hostOf, pathOf, siteHost } from '@agentrail/contracts/site';

import { maskPlace } from '../../domain/place-masking.js';
import type { JudgedRecord } from '../simulation-judging/workflow-evaluation.js';
import { mcpServerName } from '../simulations/mcp-server-name.js';
import {
  surfaceForHost,
  type BrandSurfaceKind,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type SnapshotSurface,
} from '@agentrail/contracts';

/**
 * Judging's place as run, masked: an address's or request's path,
 * and each word of a command, with ids written `<id>`, so
 * `GET /v1/pools/po_31x` and `GET /v1/pools/po_77k` are one place.
 */
export function maskedPlace(place: string): string {
  return maskPlace(place.trim().replace(/\s+/g, ' '));
}

export function choicePlace(productKey: string): string {
  return `product:${productKey}`;
}

/** A historical HTTP request has the method and path, but no host. */
export function hostlessRequest(place: string): boolean {
  return /^[A-Z]+ \/(?!\/)/.test(place);
}

/** The hostless form used to compare current and historical request places. */
export function requestWithoutHost(place: string): string {
  return place.replace(/^([A-Z]+ )[^ /]+(?=\/)/, '$1');
}

/**
 * Whether a run requested a company host before its final choice: true when its record shows such a request; false only when the
 * record holds a readable, complete network log that shows none; otherwise
 * unknown, because a missing or cut-off log proves nothing.
 */
export function fetchedCompanyHost(
  record: Pick<JudgedRecord, 'steps' | 'networkRead' | 'networkComplete'>,
  beforeSeq: number | null,
  snapshot: BrandVaultSnapshot,
): boolean | undefined {
  const fetched = record.steps.some(
    (step) =>
      step.kind === 'request' &&
      (beforeSeq === null || step.seq <= beforeSeq) &&
      isCompanyAddress(snapshot, step.host.toLowerCase(), step.path),
  );
  if (fetched) return true;
  return record.networkRead && record.networkComplete ? false : undefined;
}

/** A place on one of the company's own surfaces. */
export interface CompanyPlace {
  /** `host/path` for an address, the binary and first argument for a command. */
  readonly place: string;
  /** The host, for an address; `missing surface` reads it. */
  readonly host: string | null;
}

const URL_PATTERN = /https?:\/\/[^\s"'<>]+/i;

/** The host and path of an address in a place, or undefined. */
export function addressIn(
  text: string,
): { readonly host: string; readonly path: string } | undefined {
  const match = URL_PATTERN.exec(text);
  // A malformed address in judging's place names no host to resolve.
  if (match === null || !URL.canParse(match[0])) return undefined;
  const host = hostOf(match[0]);
  if (host === null) return undefined;
  return { host, path: new URL(match[0]).pathname };
}

/** Whether a host and path sit under the company or one of its products. */
export function isCompanyAddress(
  snapshot: BrandVaultSnapshot,
  host: string,
  path: string,
): boolean {
  const match = surfaceForHost(snapshot, host, path);
  return match !== undefined && match.owner.kind !== 'competitor';
}

/** Every surface the company and its products own. */
function ownSurfaces(snapshot: BrandVaultSnapshot): SnapshotSurface[] {
  return [snapshot.company, ...snapshot.products].flatMap(
    (owner) => owner.surfaces,
  );
}

function names(
  surfaces: readonly SnapshotSurface[],
  pick: (surface: SnapshotSurface) => readonly string[],
): Set<string> {
  return new Set(surfaces.flatMap(pick).map((name) => name.toLowerCase()));
}

/**
 * Judging's place for a failure, resolved to a company surface: an address
 * by its host and path, a command by its binary, a package by its name, an
 * MCP tool by its server or tool name.
 */
export function resolveFailurePlace(
  snapshot: BrandVaultSnapshot,
  subjectPlace: string | null,
  surface: SimulationSurface | null,
): CompanyPlace | undefined {
  if (subjectPlace === null) return undefined;
  const address = addressIn(subjectPlace);
  if (address !== undefined) {
    return isCompanyAddress(snapshot, address.host, address.path)
      ? { place: `${address.host}${address.path}`, host: address.host }
      : undefined;
  }
  const own = ownSurfaces(snapshot);
  const words = subjectPlace.trim().split(/\s+/);
  const [first = '', second] = words;
  if (surface === 'mcp_server') {
    const parts = subjectPlace.split(/[/.:\s]+/).map((p) => p.toLowerCase());
    // As the agent's configuration names them, the name a call carries.
    const servers = names(own, (s) =>
      s.kind === 'mcp_server' ? [mcpServerName(s)] : [],
    );
    const tools = names(own, (s) =>
      (s.facts.tool_name ?? []).map(({ value }) => value.name),
    );
    return parts.some((part) => servers.has(part) || tools.has(part))
      ? { place: subjectPlace.trim(), host: null }
      : undefined;
  }
  const binaries = names(own, (s) =>
    (s.facts.binary ?? []).map(({ value }) => value.name),
  );
  if (binaries.has(first.toLowerCase())) {
    return {
      place: second === undefined ? first : `${first} ${second}`,
      host: null,
    };
  }
  const packages = names(own, (s) =>
    (s.facts.registry_package ?? []).map(({ value }) => value.package),
  );
  const named = words.find((word) => packages.has(word.toLowerCase()));
  return named === undefined ? undefined : { place: named, host: null };
}

/**
 * The surface agents never reached for a find or choose problem: the
 * product's docs host, else its website host, else any of its surfaces with
 * a host, then the same on the company.
 */
export function productPlace(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): { readonly place: string; readonly surface: BrandSurfaceKind } | undefined {
  const product = snapshot.products.find((p) => p.key === productKey);
  for (const owner of [product, snapshot.company]) {
    if (owner === undefined) continue;
    const ranked = [
      ...owner.surfaces.filter((s) => s.kind === 'docs'),
      ...owner.surfaces.filter((s) => s.kind === 'website'),
      ...owner.surfaces.filter(
        (s) => s.kind !== 'docs' && s.kind !== 'website',
      ),
    ];
    for (const surface of ranked) {
      const host = surface.facts.host?.[0]?.value;
      if (host !== undefined)
        return {
          place: `${host.host}${host.path ?? ''}`,
          surface: surface.kind,
        };
    }
  }
  return undefined;
}

/** The product's name as the vault records it, else its key. */
export function productName(
  snapshot: BrandVaultSnapshot,
  productKey: string,
): string {
  const product = snapshot.products.find((p) => p.key === productKey);
  return product?.facts.name?.[0]?.value.text ?? productKey;
}

/** A competitor's name as the vault records it, else its key. */
export function competitorName(
  snapshot: BrandVaultSnapshot,
  key: string,
): string {
  const competitor = snapshot.competitors.find((c) => c.key === key);
  return competitor?.facts.name?.[0]?.value.text ?? key;
}

const COMPACT_MIN = 3;

function compactName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function ownerNameMatches(
  owner: BrandVaultSnapshot['company'] | BrandVaultSnapshot['products'][number],
  trimmedLower: string,
  allowCompact: boolean,
): boolean {
  const compact = allowCompact ? compactName(trimmedLower) : '';
  const labels = [
    owner.key,
    ...(owner.facts.name ?? []).map((fact) => fact.value.text),
  ];
  for (const label of labels) {
    const own = label.trim().toLowerCase();
    if (own.length === 0) continue;
    if (own === trimmedLower) return true;
    if (!allowCompact) continue;
    const ownCompact = compactName(own);
    if (
      ownCompact.length >= COMPACT_MIN &&
      compact.length >= COMPACT_MIN &&
      ownCompact === compact
    )
      return true;
  }
  return false;
}

function surfaceOwnerForChoice(
  snapshot: BrandVaultSnapshot,
  trimmed: string,
): { readonly kind: 'company' | 'product'; readonly key: string } | undefined {
  const host = hostOf(trimmed);
  if (host === null) return undefined;
  const path = pathOf(trimmed) ?? '';
  const stripped = siteHost(trimmed);
  const match =
    surfaceForHost(snapshot, host, path) ??
    (stripped !== null && stripped !== host
      ? surfaceForHost(snapshot, stripped, path)
      : undefined);
  return match !== undefined && match.owner.kind !== 'competitor'
    ? { kind: match.owner.kind, key: match.owner.key }
    : undefined;
}

/**
 * The company or product that owns a legacy `unlisted` final-choice string
 * (e.g. `JobBoard`, `gigs.example.org`, `https://github.com:443/acme/api`), or
 * undefined when it is a competitor or unknown.
 *
 * URL-shaped values are matched strictly through the vault's host-and-path
 * ownership rule so a path-scoped surface never claims the whole host and
 * punctuation folding never turns a foreign hostname into a product-name match.
 */
export function ownChoiceOwner(
  snapshot: BrandVaultSnapshot,
  unlistedName: string | null,
): { readonly kind: 'company' | 'product'; readonly key: string } | undefined {
  if (unlistedName === null) return undefined;
  const trimmed = unlistedName.trim();
  if (trimmed.length === 0) return undefined;

  const urlShaped =
    hasScheme(trimmed) || trimmed.includes('/') || /^www\./i.test(trimmed);
  if (urlShaped) return surfaceOwnerForChoice(snapshot, trimmed);

  const hostMatch =
    !/\s/.test(trimmed) && trimmed.includes('.')
      ? surfaceOwnerForChoice(snapshot, trimmed)
      : undefined;
  if (hostMatch !== undefined) return hostMatch;

  const trimmedLower = trimmed.toLowerCase();
  // Never fold punctuation across dots or colons so a foreign hostname like
  // `acme.api` cannot match a product named `Acme API`.
  const allowCompact = !/[.:]/.test(trimmed);
  for (const product of snapshot.products) {
    if (ownerNameMatches(product, trimmedLower, allowCompact))
      return { kind: 'product', key: product.key };
  }
  if (ownerNameMatches(snapshot.company, trimmedLower, allowCompact))
    return { kind: 'company', key: snapshot.company.key };
  return undefined;
}

/**
 * Defensive own-brand guard for legacy `unlisted` final-choice rows where
 * judging logged the company's or any of its products' own name/host as unlisted.
 */
export function isOwnProductChoice(
  snapshot: BrandVaultSnapshot,
  unlistedName: string | null,
): boolean {
  return ownChoiceOwner(snapshot, unlistedName) !== undefined;
}

/**
 * Whether a legacy `unlisted` final-choice string names the scenario's target
 * product (never a sibling product in a multi-product workspace).
 */
export function isTargetProductChoice(
  snapshot: BrandVaultSnapshot,
  unlistedName: string | null,
  productKey: string,
): boolean {
  const owner = ownChoiceOwner(snapshot, unlistedName);
  if (owner === undefined) return false;
  if (owner.kind === 'product') return owner.key === productKey;
  return snapshot.products.length === 1;
}
