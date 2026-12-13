import {
  attributeValueSchemas,
  type BrandVaultFact,
  type BrandVaultResponse,
} from '@agentrail/contracts';
import { siteKey } from '@agentrail/contracts/site';
import { vaultCopy as copy } from './copy';
export type VaultEntity = BrandVaultResponse['entities'][number];

/** The facts the page shows: every live fact except the placement link. */
export function shownFacts(entity: VaultEntity): BrandVaultFact[] {
  return entity.facts.filter((fact) => fact.attribute !== 'belongs_to');
}

/** The one name a thing shows; every other name fact reads as an alias. */
export function nameFact(entity: VaultEntity): BrandVaultFact | undefined {
  return shownFacts(entity).find(
    (fact) => fact.attribute === 'name' && typeof fact.value.text === 'string',
  );
}

export function entityName(entity: VaultEntity): string {
  const name = nameFact(entity);
  if (name && typeof name.value.text === 'string') return name.value.text;
  const address = unnamedAddress(entity);
  const kind = copy.label(entity.kind);
  return address ? `${kind} ${address}` : kind;
}

/**
 * What tells one unnamed entity from another: its host, else the host of its
 * base URL, else its package (`npm: mailer-cli`), else the host of its first
 * key page. An OpenAPI-researched API has only a base URL and a package-read
 * CLI only its package, so without this every one reads "API" or "CLI" and
 * the editor's picker cannot tell them apart.
 */
function unnamedAddress(entity: VaultEntity): string | null {
  return hostAddress(entity) ?? packageAddress(entity) ?? pageHost(entity);
}

function packageAddress(entity: VaultEntity): string | null {
  const fact = shownFacts(entity).find(
    (item) => item.attribute === 'registry_package',
  );
  const { registry, package: name } = fact?.value ?? {};
  return typeof registry === 'string' && typeof name === 'string'
    ? `${registry}: ${name}`
    : null;
}

function pageHost(entity: VaultEntity): string | null {
  const url = shownFacts(entity).find((item) => item.attribute === 'key_page')
    ?.value.url;
  return typeof url === 'string' && URL.canParse(url)
    ? new URL(url).host
    : null;
}

function hostAddress(entity: VaultEntity): string | null {
  for (const attribute of ['host', 'base_url'] as const) {
    const fact = shownFacts(entity).find(
      (item) => item.attribute === attribute,
    );
    if (!fact) continue;
    const { host, url, path } = fact.value;
    if (typeof host === 'string') {
      return typeof path === 'string' && path !== '/' ? `${host}${path}` : host;
    }
    // Shown as the vault keys it (`siteKey`: no scheme, `www.`, port or
    // trailing slash), so one server reads one way whatever its spelling.
    if (typeof url === 'string') return siteKey(url) ?? url;
  }
  return null;
}

/** The thing an entity sits under on the page, from its `belongs_to` link. */
function ownerId(entity: VaultEntity): string | null {
  return (
    entity.facts.find(
      (fact) => fact.attribute === 'belongs_to' && fact.linkedEntityId !== null,
    )?.linkedEntityId ?? null
  );
}

export interface PlacedEntity {
  entity: VaultEntity;
  /** The things that belong to it, shown inside it. */
  children: PlacedEntity[];
  /** The thing it sits under: its first `belongs_to` link. */
  owner: VaultEntity | undefined;
  /** Every `belongs_to` link, so an Admin can move or remove one. */
  placements: { fact: BrandVaultFact; owner: VaultEntity }[];
}

export interface VaultPage {
  products: PlacedEntity[];
  competitors: PlacedEntity[];
  plans: PlacedEntity[];
  access: PlacedEntity[];
  company: PlacedEntity[];
}

const SECTION_OF: Partial<Record<VaultEntity['kind'], keyof VaultPage>> = {
  product: 'products',
  competitor: 'competitors',
  plan: 'plans',
  access_path: 'access',
  sign_up: 'access',
  company: 'company',
};
function sectionOf(entity: VaultEntity): keyof VaultPage | undefined {
  return SECTION_OF[entity.kind];
}

/**
 * Lays the vault out as the page shows it: products, competitors, plans,
 * how to get access, then the company. Those kinds head their own sections;
 * any other thing sits inside what it belongs to, and a thing that belongs to
 * nothing on the page sits inside the company.
 */
export function placeEntities(entities: readonly VaultEntity[]): VaultPage {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const blocks = new Map<string, PlacedEntity>(
    entities.map((entity) => [
      entity.id,
      {
        entity,
        children: [],
        owner: byId.get(ownerId(entity) ?? ''),
        placements: entity.facts.flatMap((fact) => {
          const owner =
            fact.attribute === 'belongs_to'
              ? byId.get(fact.linkedEntityId ?? '')
              : undefined;
          return owner ? [{ fact, owner }] : [];
        }),
      },
    ]),
  );
  const page: VaultPage = {
    products: [],
    competitors: [],
    plans: [],
    access: [],
    company: [],
  };
  for (const block of blocks.values()) {
    const section = sectionOf(block.entity);
    if (section) page[section].push(block);
    else if (block.owner) blocks.get(block.owner.id)?.children.push(block);
  }
  // A thing whose links never reach a section (no owner, or a loop of
  // things owning each other) still shows: inside the company.
  const reached = new Set<string>();
  const visit = (block: PlacedEntity) => {
    if (reached.has(block.entity.id)) return;
    reached.add(block.entity.id);
    block.children.forEach(visit);
  };
  Object.values(page).flat().forEach(visit);
  // Owner-less things first, so a chain hangs under its head; what is left
  // is a loop, broken at the first thing met.
  const unplaced = [...blocks.values()]
    .filter((block) => !reached.has(block.entity.id))
    .sort((a, b) => Number(Boolean(a.owner)) - Number(Boolean(b.owner)));
  const roots: PlacedEntity[] = [];
  for (const block of unplaced) {
    if (reached.has(block.entity.id)) continue;
    const owner = block.owner && blocks.get(block.owner.id);
    if (owner)
      owner.children = owner.children.filter((child) => child !== block);
    roots.push(block);
    visit(block);
  }
  const [company] = page.company;
  if (company) company.children.push(...roots);
  else page.company.push(...roots);
  return page;
}

/**
 * A fact's value split into what reads as text and what is structured (a
 * JSON Schema, a nested record), which the page keeps behind a disclosure.
 */
export function factValue(value: BrandVaultFact['value']) {
  const entries = Object.entries(value);
  return {
    text: entries.flatMap(([key, content]) =>
      typeof content === 'object' && content !== null
        ? []
        : [{ key, content: String(content) }],
    ),
    structured: entries.flatMap(([key, content]) =>
      typeof content === 'object' &&
      content !== null &&
      Object.keys(content).length > 0
        ? [{ key, content: JSON.stringify(content, null, 2) }]
        : [],
    ),
  };
}

/** Keep operation identifiers separate from the job they implement. */
export function capabilityLabel(entity: VaultEntity): string {
  const operations = capabilityOperations(entity);
  return operations.length > 0 ? operations.join(' · ') : entityName(entity);
}

export function entityDescription(entity: VaultEntity): string {
  const attribute = entity.kind === 'capability' ? 'job' : 'common_use';
  return entity.facts
    .flatMap((fact) =>
      fact.attribute === attribute && typeof fact.value.text === 'string'
        ? [fact.value.text]
        : [],
    )
    .join('\n');
}

/** The placement tree is already cycle-free; include capabilities on surfaces. */
export function productCapabilities(block: PlacedEntity): PlacedEntity[] {
  return block.children.flatMap((child) => [
    ...(child.entity.kind === 'capability' ? [child] : []),
    ...productCapabilities(child),
  ]);
}

/** The surfaces a product line lists, in the order every brand shows them. */
export const SURFACE_KINDS = [
  'website',
  'web_app',
  'api',
  'cli',
  'mcp_server',
  'sdk',
  'docs',
] as const satisfies readonly VaultEntity['kind'][];
export type SurfaceKind = (typeof SURFACE_KINDS)[number];

function isSurface(entity: VaultEntity): boolean {
  return (SURFACE_KINDS as readonly string[]).includes(entity.kind);
}

function texts(entity: VaultEntity, attribute: BrandVaultFact['attribute']) {
  return entity.facts.flatMap((fact) =>
    fact.attribute === attribute && typeof fact.value.text === 'string'
      ? [fact.value.text]
      : [],
  );
}

/**
 * A product line in one sentence, from what research stores for it: its
 * category and the need it meets, and who it is for.
 */
export function lineSentence(entity: VaultEntity): string {
  const fact = entity.facts.find((each) => each.attribute === 'category');
  return copy.lineSentence(
    fact ? attributeValueSchemas.category.parse(fact.value) : undefined,
    texts(entity, 'audience'),
  );
}

export function allBlocks(page: VaultPage): PlacedEntity[] {
  const out: PlacedEntity[] = [];
  const visit = (block: PlacedEntity) => {
    out.push(block);
    block.children.forEach(visit);
  };
  Object.values(page).flat().forEach(visit);
  return out;
}

/** A surface the whole company shares: placed on the company, or on nothing. */
function companyWide(block: PlacedEntity): boolean {
  return (
    block.placements.length === 0 ||
    block.placements.some(({ owner }) => owner.kind === 'company')
  );
}

/**
 * The surfaces a product line lists: its own and the ones the whole company
 * shares, so a brand whose research put its API on the company reads the
 * same as one that put it on each line.
 */
export function lineSurfaces(page: VaultPage, line: PlacedEntity) {
  return allBlocks(page).filter(
    (block) =>
      isSurface(block.entity) &&
      (companyWide(block) ||
        block.placements.some(({ owner }) => owner.id === line.entity.id)),
  );
}

export function companySurfaces(page: VaultPage) {
  return allBlocks(page).filter(
    (block) => isSurface(block.entity) && companyWide(block),
  );
}

/** Which product lines a surface serves, for the line under its address. */
export function surfaceReach(
  block: PlacedEntity,
  lines: readonly PlacedEntity[],
): string | null {
  if (lines.length < 2) return null;
  const served = lines.filter((line) =>
    block.placements.some(({ owner }) => owner.id === line.entity.id),
  );
  if (served.length === lines.length) return copy.allLines(lines.length);
  if (companyWide(block)) return copy.wholeCompany;
  return served.map(({ entity }) => entityName(entity)).join(', ');
}

/** The job each operation or tool does, from the capabilities that name it. */
export function operationJobs(
  capabilities: readonly PlacedEntity[],
): Map<string, string> {
  const jobs = new Map<string, string>();
  for (const { entity } of capabilities) {
    const [job] = texts(entity, 'job');
    if (!job) continue;
    for (const fact of entity.facts) {
      if (fact.attribute === 'operation' && typeof fact.value.op === 'string')
        if (!jobs.has(fact.value.op)) jobs.set(fact.value.op, job);
    }
  }
  return jobs;
}

/** The operations, commands or tools a capability is done through. */
export function capabilityOperations(entity: VaultEntity): string[] {
  return entity.facts.flatMap((fact) => {
    if (fact.attribute !== 'operation') return [];
    if (typeof fact.value.op === 'string') return [fact.value.op];
    if (typeof fact.value.action === 'string') return [fact.value.action];
    return [];
  });
}
