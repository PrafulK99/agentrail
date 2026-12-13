import {
  BRAND_SURFACE_KINDS,
  brandVaultSnapshotSchema,
  type BrandEntityKind,
  type BrandSurfaceKind,
  type BrandVaultSnapshot,
} from '@agentrail/contracts';
import { registrableDomain } from '@agentrail/contracts/registrable-domain';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import {
  canonicalJson,
  entityIdentity,
  type CurrentFact,
  type EntityRef,
} from './research/candidate.js';

/**
 * The snapshot a version holds, built from the current facts. Pure: the
 * publisher writes it to brand/<workspace>/versions/<id>.json.
 */

export interface SnapshotEntity {
  readonly id: string;
  readonly kind: BrandEntityKind;
  readonly key: string;
}

type Collection =
  | 'surfaces'
  | 'capabilities'
  | 'plans'
  | 'access_paths'
  | 'markers'
  | 'claims'
  | 'situations';

const SURFACE_KINDS: ReadonlySet<string> = new Set(BRAND_SURFACE_KINDS);

function isSurfaceKind(kind: BrandEntityKind): kind is BrandSurfaceKind {
  return SURFACE_KINDS.has(kind);
}

const COLLECTION_OF: Partial<Record<BrandEntityKind, Collection>> = {
  capability: 'capabilities',
  plan: 'plans',
  access_path: 'access_paths',
  marker: 'markers',
  claim: 'claims',
  // A situation's key holds its line, so it has one owner.
  situation: 'situations',
};

function collectionOf(kind: BrandEntityKind): Collection | null {
  if (isSurfaceKind(kind)) return 'surfaces';
  return COLLECTION_OF[kind] ?? null;
}

interface SnapshotValue {
  id: string;
  /** Every live fact needs no approval: `accepted` (contract's comment). */
  status: 'accepted';
  value: Readonly<Record<string, unknown>>;
  entity?: EntityRef;
  sources?: string[];
}

type FactMap = Record<string, SnapshotValue[]>;

interface Placed {
  key: string;
  kind: BrandEntityKind;
  facts: FactMap;
}

interface Owner {
  key: string;
  facts: FactMap;
  collections: Record<Collection, Placed[]>;
}

function emptyCollections(): Record<Collection, Placed[]> {
  return {
    surfaces: [],
    capabilities: [],
    plans: [],
    access_paths: [],
    markers: [],
    claims: [],
    situations: [],
  };
}

const byKey = (a: { key: string }, b: { key: string }) =>
  a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function valueOf(fact: CurrentFact): SnapshotValue {
  return {
    id: fact.id,
    status: 'accepted',
    value: fact.value,
    ...(fact.link
      ? { entity: { kind: fact.link.kind, key: fact.link.key } }
      : {}),
    // A wording keeps where it was read, so an ask written from it can say
    // so; no other fact carries its sources.
    ...(fact.attribute === 'wording'
      ? {
          sources: [
            ...new Set(
              fact.evidence.flatMap(({ url }) => (url === null ? [] : [url])),
            ),
          ].sort(),
        }
      : {}),
  };
}

function factMap(facts: readonly CurrentFact[]): FactMap {
  const map: FactMap = {};
  for (const fact of [...facts].sort(byId)) {
    (map[fact.attribute] ??= []).push(valueOf(fact));
  }
  return map;
}

/** What the company's own pages and documents say, never research, a run or a person. */
const OWN_PAGE_ORIGINS: ReadonlySet<string> = new Set([
  'model',
  'page',
  'file',
  'registry',
]);

/** One live fact of a competitor, as far as the rule below reads it. */
export interface CompetitorFact {
  readonly attribute: string;
  readonly statusChangedBy: string | null;
  readonly evidence: readonly { readonly origin: string }[];
}

/**
 * One competitor per site: the keys of competitors only the company's own
 * pages name, each left out while another live competitor on the same
 * registrable domain, under another key, is not only the pages' (outside
 * research gave it, a run named it, or a person added or edited it), so
 * research's line
 * link and reasons stand. Buildrunner's tagline "GitHub" (github.com) gives
 * way to research's "GitHub-hosted runners" on a docs.github.com page, and
 * keeps giving way after an Admin edits research's. Nothing is deleted, so
 * the tagline's is back once the other is gone, whether research dropped it
 * or a person deleted it. A competitor a person added or edited, or a run
 * named, never gives way. The snapshot and the page both read through this
 * rule.
 */
export function competitorsGivingWay(
  competitors: readonly {
    readonly key: string;
    readonly facts: readonly CompetitorFact[];
  }[],
): Set<string> {
  const ownPagesOnly = (facts: readonly CompetitorFact[]) =>
    facts.every(
      ({ statusChangedBy, evidence }) =>
        statusChangedBy === null &&
        evidence.length > 0 &&
        evidence.every(({ origin }) => OWN_PAGE_ORIGINS.has(origin)),
    );
  const standing = new Map<string, Set<string>>();
  for (const { key, facts } of competitors) {
    const site = registrableDomain(key, { privateSuffixes: true });
    const competes = facts.some(
      ({ attribute }) => attribute === 'competes_with',
    );
    if (site === null || !competes || ownPagesOnly(facts)) continue;
    const keys = standing.get(site) ?? new Set<string>();
    keys.add(key);
    standing.set(site, keys);
  }
  const giving = new Set<string>();
  for (const { key, facts } of competitors) {
    const site = registrableDomain(key, { privateSuffixes: true });
    const keys = site === null ? undefined : standing.get(site);
    if (keys !== undefined && !keys.has(key) && ownPagesOnly(facts))
      giving.add(key);
  }
  return giving;
}

// Everything else sits once, under what its live belongs_to names: the
// company when it names the company or more than one owner.
function placeEntities(input: {
  entities: readonly SnapshotEntity[];
  factsOf: (entity: EntityRef) => CurrentFact[];
  owners: ReadonlyMap<string, Owner>;
  company: Owner;
  competitors: ReadonlySet<Owner>;
}): void {
  for (const entity of input.entities) {
    const collection = collectionOf(entity.kind);
    if (collection === null) continue;
    const facts = input.factsOf(entity);
    const targets = new Set(
      facts.flatMap((fact) =>
        fact.attribute === 'belongs_to' && fact.link
          ? [entityIdentity(fact.link)]
          : [],
      ),
    );
    const [only] = targets;
    if (only === undefined) continue;
    const owner = targets.size === 1 ? input.owners.get(only) : input.company;
    if (owner === undefined) continue;
    // A competitor carries only its surfaces.
    if (collection !== 'surfaces' && input.competitors.has(owner)) continue;
    owner.collections[collection].push({
      key: entity.key,
      kind: entity.kind,
      facts: factMap(facts),
    });
  }
}

export function buildSnapshot(input: {
  workspaceId: string;
  versionId: string;
  entities: readonly SnapshotEntity[];
  facts: readonly CurrentFact[];
}): BrandVaultSnapshot {
  // Deleted facts are internal only.
  const live = input.facts.filter(({ status }) => status === 'live');
  const liveOf = new Map<string, CurrentFact[]>();
  for (const fact of live) {
    const identity = entityIdentity(fact.entity);
    const list = liveOf.get(identity);
    if (list) list.push(fact);
    else liveOf.set(identity, [fact]);
  }
  const factsOf = (entity: EntityRef) =>
    liveOf.get(entityIdentity(entity)) ?? [];

  // The company is one entity whose key is the site's registrable domain:
  // when that changes, research moves its live facts onto the new key
  // (`moveCompanyFacts`) and the old key's entity stays with none, as a
  // competitor's does when its website changes (`vercel.app` beside
  // `portfolio.example.com`, 2026-11-23). So the company is the entity a
  // live fact is about or links to; with none (nothing found about it yet),
  // the newest (uuidv7 ids sort by time).
  const named = new Set(
    live.flatMap(({ entity, link }) =>
      link === null
        ? [entityIdentity(entity)]
        : [entityIdentity(entity), entityIdentity(link)],
    ),
  );
  const companyKeys = input.entities
    .filter(({ kind }) => kind === 'company')
    .sort((a, b) => a.id.localeCompare(b.id));
  const namedCompanies = companyKeys.filter((entity) =>
    named.has(entityIdentity(entity)),
  );
  const companies =
    namedCompanies.length > 0 ? namedCompanies : companyKeys.slice(-1);
  const [companyEntity] = companies;
  if (companyEntity === undefined || companies.length > 1) {
    throw new InvariantViolationError(
      `Building the Brand Vault snapshot failed: the workspace has ${String(companies.length)} company entities, not one`,
    );
  }

  const owners = new Map<string, Owner>();
  const company: Owner = {
    key: companyEntity.key,
    facts: factMap(factsOf(companyEntity)),
    collections: emptyCollections(),
  };
  owners.set(entityIdentity(companyEntity), company);

  // A product is in when it has live facts of its own, or when a live
  // belongs_to links something to it: a capability read from the company's
  // OpenAPI description belongs to the main product even when no page named
  // it, and no name is made up for it.
  const linked = new Set(
    live.flatMap(({ attribute, link }) =>
      attribute === 'belongs_to' && link !== null ? [entityIdentity(link)] : [],
    ),
  );
  const products: Owner[] = [];
  for (const entity of input.entities) {
    if (entity.kind !== 'product') continue;
    const facts = factsOf(entity);
    if (facts.length === 0 && !linked.has(entityIdentity(entity))) continue;
    const product: Owner = {
      key: entity.key,
      facts: factMap(facts),
      collections: emptyCollections(),
    };
    products.push(product);
    owners.set(entityIdentity(entity), product);
  }

  // A competitor is in while its competes_with fact is live, one per site.
  const givingWay = competitorsGivingWay(
    input.entities
      .filter(({ kind }) => kind === 'competitor')
      .map((entity) => ({ key: entity.key, facts: factsOf(entity) })),
  );
  const competitors: (Owner & { competesWith: SnapshotValue[] })[] = [];
  for (const entity of input.entities) {
    if (entity.kind !== 'competitor') continue;
    const facts = factsOf(entity);
    const competesWith = facts.filter(
      ({ attribute }) => attribute === 'competes_with',
    );
    if (competesWith.length === 0 || givingWay.has(entity.key)) continue;
    const competitor = {
      key: entity.key,
      facts: factMap(
        facts.filter(({ attribute }) => attribute !== 'competes_with'),
      ),
      collections: emptyCollections(),
      competesWith: [...competesWith].sort(byId).map(valueOf),
    };
    competitors.push(competitor);
    owners.set(entityIdentity(entity), competitor);
  }

  placeEntities({
    entities: input.entities,
    factsOf,
    owners,
    company,
    competitors: new Set(competitors),
  });

  const surfaces = (owner: Owner) =>
    [...owner.collections.surfaces]
      .sort((a, b) => byKey(a, b) || (a.kind < b.kind ? -1 : 1))
      .map(({ kind, key, facts }) => ({ kind, key, facts }));
  const keyed = (list: Placed[]) =>
    [...list].sort(byKey).map(({ key, facts }) => ({ key, facts }));
  const ownerDocument = (owner: Owner) => ({
    key: owner.key,
    facts: owner.facts,
    surfaces: surfaces(owner),
    capabilities: keyed(owner.collections.capabilities),
    plans: keyed(owner.collections.plans),
    access_paths: keyed(owner.collections.access_paths),
    markers: keyed(owner.collections.markers),
    claims: keyed(owner.collections.claims),
    situations: keyed(owner.collections.situations),
  });

  return brandVaultSnapshotSchema.parse({
    schemaVersion: 2,
    workspaceId: input.workspaceId,
    versionId: input.versionId,
    company: ownerDocument(company),
    products: [...products].sort(byKey).map(ownerDocument),
    competitors: [...competitors].sort(byKey).map((competitor) => ({
      key: competitor.key,
      competes_with: competitor.competesWith,
      facts: competitor.facts,
      surfaces: surfaces(competitor),
    })),
  });
}

/** Equal when everything but the version id is. */
export function sameSnapshot(
  a: BrandVaultSnapshot,
  b: BrandVaultSnapshot,
): boolean {
  const comparable = (snapshot: BrandVaultSnapshot) =>
    JSON.stringify(canonicalJson({ ...snapshot, versionId: null }));
  return comparable(a) === comparable(b);
}
