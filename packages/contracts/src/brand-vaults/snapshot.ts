import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';
import { attributeValueSchemas, type AliasScope } from './attribute-values.js';
import {
  brandEntityKindSchema,
  brandSurfaceKindSchema,
  type BrandAttribute,
} from './closed-values.js';

/**
 * What one Brand Vault version holds: the file at
 * brand/<workspace>/versions/<id>.json, written once and never changed.
 * An entity tree built from the
 * live link facts; every value carries its fact's id. Deleted facts,
 * evidence and the state of sources are left out.
 */

/** A link's target, named by kind and key, never by position. */
export const snapshotEntityRefSchema = z.strictObject({
  kind: brandEntityKindSchema,
  key: z.string(),
});

function snapshotFact<Value extends z.ZodType>(value: Value) {
  return z.strictObject({
    id: canonicalUuidSchema,
    /**
     * Every fact in a version published since facts became live or deleted
     * (2026-11-07) is `accepted`; `proposed` is only in older versions.
     */
    status: z.enum(['accepted', 'proposed']),
    value,
    entity: snapshotEntityRefSchema.optional(),
  });
}

// Each attribute a key, its values typed by that attribute's contract, so the
// table and the snapshot can't disagree.
function factList<Value extends z.ZodType>(value: Value) {
  return z.array(snapshotFact(value)).optional();
}

// Version 1, as stored files published before version 2 hold it: read back
// only through `readBrandVaultSnapshot`, never written.
const snapshotFactsV1Schema = z.strictObject({
  belongs_to: factList(attributeValueSchemas.belongs_to),
  competes_with: factList(attributeValueSchemas.competes_with),
  name: factList(attributeValueSchemas.name),
  alias: factList(attributeValueSchemas.alias),
  former_name: factList(attributeValueSchemas.former_name),
  host: factList(attributeValueSchemas.host),
  github_org: factList(attributeValueSchemas.github_org),
  status_page: factList(attributeValueSchemas.status_page),
  category: factList(attributeValueSchemas.category),
  audience: factList(attributeValueSchemas.audience),
  common_use: factList(attributeValueSchemas.common_use),
  language: factList(attributeValueSchemas.language),
  release_status: factList(attributeValueSchemas.release_status),
  key_page: factList(attributeValueSchemas.key_page),
  source_repository: factList(attributeValueSchemas.source_repository),
  base_url: factList(attributeValueSchemas.base_url),
  api_protocol: factList(attributeValueSchemas.api_protocol),
  description_file: factList(attributeValueSchemas.description_file),
  api_operation: factList(attributeValueSchemas.api_operation),
  auth_scheme: factList(attributeValueSchemas.auth_scheme),
  key_variable: factList(attributeValueSchemas.key_variable),
  webhook_event: factList(attributeValueSchemas.webhook_event),
  webhook_secret_variable: factList(
    attributeValueSchemas.webhook_secret_variable,
  ),
  registry_package: factList(attributeValueSchemas.registry_package),
  import_name: factList(attributeValueSchemas.import_name),
  install_command: factList(attributeValueSchemas.install_command),
  package_version: factList(attributeValueSchemas.package_version),
  binary: factList(attributeValueSchemas.binary),
  cli_command: factList(attributeValueSchemas.cli_command),
  login_method: factList(attributeValueSchemas.login_method),
  transport: factList(attributeValueSchemas.transport),
  sign_in: factList(attributeValueSchemas.sign_in),
  tool_name: factList(attributeValueSchemas.tool_name),
  server_name: factList(attributeValueSchemas.server_name),
  listing: factList(attributeValueSchemas.listing),
  output_host: factList(attributeValueSchemas.output_host),
  sign_up_url: factList(attributeValueSchemas.sign_up_url),
  form_field: factList(attributeValueSchemas.form_field),
  blocker: factList(attributeValueSchemas.blocker),
  app_slug: factList(attributeValueSchemas.app_slug),
  bot_identity: factList(attributeValueSchemas.bot_identity),
  install_url: factList(attributeValueSchemas.install_url),
  permission: factList(attributeValueSchemas.permission),
  job: factList(attributeValueSchemas.job),
  operation: factList(attributeValueSchemas.operation),
  documented_step: factList(attributeValueSchemas.documented_step),
  documented_order: factList(attributeValueSchemas.documented_order),
  test_value: factList(attributeValueSchemas.test_value),
  needs_first: factList(attributeValueSchemas.needs_first),
  plan_limit: factList(attributeValueSchemas.plan_limit),
  plan_terms: factList(attributeValueSchemas.plan_terms),
  access_step: factList(attributeValueSchemas.access_step),
  key_location: factList(attributeValueSchemas.key_location),
  pattern: factList(attributeValueSchemas.pattern),
  setup_example: factList(attributeValueSchemas.setup_example),
  claim_text: factList(attributeValueSchemas.claim_text),
  checkable_form: factList(attributeValueSchemas.checkable_form),
  importance: factList(attributeValueSchemas.importance),
  // The four version 2 attributes: every attribute keeps a key, since a
  // version 1 file published while today's builder runs may hold one.
  situation: factList(attributeValueSchemas.situation),
  wording: factList(attributeValueSchemas.wording),
  done_on: factList(attributeValueSchemas.done_on),
  serves: factList(attributeValueSchemas.serves),
} satisfies Record<BrandAttribute, z.ZodType>);

const keyedEntityV1Schema = z.strictObject({
  key: z.string(),
  facts: snapshotFactsV1Schema,
});

const snapshotSurfaceV1Schema = z.strictObject({
  kind: brandSurfaceKindSchema,
  key: z.string(),
  facts: snapshotFactsV1Schema,
});

// The company and each product carry the same six collections; an entity
// sits once, under what its live belongs_to fact names.
const ownerV1Shape = {
  key: z.string(),
  facts: snapshotFactsV1Schema,
  surfaces: z.array(snapshotSurfaceV1Schema),
  capabilities: z.array(keyedEntityV1Schema),
  plans: z.array(keyedEntityV1Schema),
  access_paths: z.array(keyedEntityV1Schema),
  markers: z.array(keyedEntityV1Schema),
  claims: z.array(keyedEntityV1Schema),
};

/** In while its competes_with fact is live. */
const snapshotCompetitorV1Schema = z.strictObject({
  key: z.string(),
  competes_with: z.array(snapshotFact(attributeValueSchemas.competes_with)),
  facts: snapshotFactsV1Schema,
  surfaces: z.array(snapshotSurfaceV1Schema),
});

const brandVaultSnapshotV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  workspaceId: canonicalUuidSchema,
  versionId: canonicalUuidSchema,
  company: z.strictObject(ownerV1Shape),
  products: z.array(z.strictObject(ownerV1Shape)),
  competitors: z.array(snapshotCompetitorV1Schema),
});

// Version 2 (understanding LLD §11), the version the builder writes:
// version 1 plus situations and each fact's source addresses. Version 1
// files stay as written ("written once and never changed"), so both are read
// back: `readBrandVaultSnapshot` returns this shape for either.

function snapshotFactWithSources<Value extends z.ZodType>(value: Value) {
  return z.strictObject({
    id: canonicalUuidSchema,
    status: z.enum(['accepted', 'proposed']),
    value,
    entity: snapshotEntityRefSchema.optional(),
    /** The addresses of the fact's sources; written for `wording` facts. */
    sources: z.array(z.string()).optional(),
  });
}

function factListWithSources<Value extends z.ZodType>(value: Value) {
  return z.array(snapshotFactWithSources(value)).optional();
}

const snapshotFactsSchema = z.strictObject({
  belongs_to: factListWithSources(attributeValueSchemas.belongs_to),
  competes_with: factListWithSources(attributeValueSchemas.competes_with),
  name: factListWithSources(attributeValueSchemas.name),
  alias: factListWithSources(attributeValueSchemas.alias),
  former_name: factListWithSources(attributeValueSchemas.former_name),
  host: factListWithSources(attributeValueSchemas.host),
  github_org: factListWithSources(attributeValueSchemas.github_org),
  status_page: factListWithSources(attributeValueSchemas.status_page),
  category: factListWithSources(attributeValueSchemas.category),
  audience: factListWithSources(attributeValueSchemas.audience),
  common_use: factListWithSources(attributeValueSchemas.common_use),
  language: factListWithSources(attributeValueSchemas.language),
  release_status: factListWithSources(attributeValueSchemas.release_status),
  key_page: factListWithSources(attributeValueSchemas.key_page),
  source_repository: factListWithSources(
    attributeValueSchemas.source_repository,
  ),
  base_url: factListWithSources(attributeValueSchemas.base_url),
  api_protocol: factListWithSources(attributeValueSchemas.api_protocol),
  description_file: factListWithSources(attributeValueSchemas.description_file),
  api_operation: factListWithSources(attributeValueSchemas.api_operation),
  auth_scheme: factListWithSources(attributeValueSchemas.auth_scheme),
  key_variable: factListWithSources(attributeValueSchemas.key_variable),
  webhook_event: factListWithSources(attributeValueSchemas.webhook_event),
  webhook_secret_variable: factListWithSources(
    attributeValueSchemas.webhook_secret_variable,
  ),
  registry_package: factListWithSources(attributeValueSchemas.registry_package),
  import_name: factListWithSources(attributeValueSchemas.import_name),
  install_command: factListWithSources(attributeValueSchemas.install_command),
  package_version: factListWithSources(attributeValueSchemas.package_version),
  binary: factListWithSources(attributeValueSchemas.binary),
  cli_command: factListWithSources(attributeValueSchemas.cli_command),
  login_method: factListWithSources(attributeValueSchemas.login_method),
  transport: factListWithSources(attributeValueSchemas.transport),
  sign_in: factListWithSources(attributeValueSchemas.sign_in),
  tool_name: factListWithSources(attributeValueSchemas.tool_name),
  server_name: factListWithSources(attributeValueSchemas.server_name),
  listing: factListWithSources(attributeValueSchemas.listing),
  output_host: factListWithSources(attributeValueSchemas.output_host),
  sign_up_url: factListWithSources(attributeValueSchemas.sign_up_url),
  form_field: factListWithSources(attributeValueSchemas.form_field),
  blocker: factListWithSources(attributeValueSchemas.blocker),
  app_slug: factListWithSources(attributeValueSchemas.app_slug),
  bot_identity: factListWithSources(attributeValueSchemas.bot_identity),
  install_url: factListWithSources(attributeValueSchemas.install_url),
  permission: factListWithSources(attributeValueSchemas.permission),
  job: factListWithSources(attributeValueSchemas.job),
  operation: factListWithSources(attributeValueSchemas.operation),
  documented_step: factListWithSources(attributeValueSchemas.documented_step),
  documented_order: factListWithSources(attributeValueSchemas.documented_order),
  test_value: factListWithSources(attributeValueSchemas.test_value),
  needs_first: factListWithSources(attributeValueSchemas.needs_first),
  plan_limit: factListWithSources(attributeValueSchemas.plan_limit),
  plan_terms: factListWithSources(attributeValueSchemas.plan_terms),
  access_step: factListWithSources(attributeValueSchemas.access_step),
  key_location: factListWithSources(attributeValueSchemas.key_location),
  pattern: factListWithSources(attributeValueSchemas.pattern),
  setup_example: factListWithSources(attributeValueSchemas.setup_example),
  claim_text: factListWithSources(attributeValueSchemas.claim_text),
  checkable_form: factListWithSources(attributeValueSchemas.checkable_form),
  importance: factListWithSources(attributeValueSchemas.importance),
  situation: factListWithSources(attributeValueSchemas.situation),
  wording: factListWithSources(attributeValueSchemas.wording),
  done_on: factListWithSources(attributeValueSchemas.done_on),
  serves: factListWithSources(attributeValueSchemas.serves),
} satisfies Record<BrandAttribute, z.ZodType>);
export type SnapshotFacts = z.infer<typeof snapshotFactsSchema>;

const keyedEntitySchema = z.strictObject({
  key: z.string(),
  facts: snapshotFactsSchema,
});

export const snapshotSurfaceSchema = z.strictObject({
  kind: brandSurfaceKindSchema,
  key: z.string(),
  facts: snapshotFactsSchema,
});
export type SnapshotSurface = z.infer<typeof snapshotSurfaceSchema>;

const ownerShape = {
  key: z.string(),
  facts: snapshotFactsSchema,
  surfaces: z.array(snapshotSurfaceSchema),
  capabilities: z.array(keyedEntitySchema),
  plans: z.array(keyedEntitySchema),
  access_paths: z.array(keyedEntitySchema),
  markers: z.array(keyedEntitySchema),
  claims: z.array(keyedEntitySchema),
  /** Under the line its `belongs_to` names. */
  situations: z.array(keyedEntitySchema),
};

export const snapshotCompanySchema = z.strictObject(ownerShape);
export const snapshotProductSchema = z.strictObject(ownerShape);
export type SnapshotProduct = z.infer<typeof snapshotProductSchema>;

/** In while its competes_with fact is live. */
export const snapshotCompetitorSchema = z.strictObject({
  key: z.string(),
  competes_with: z.array(
    snapshotFactWithSources(attributeValueSchemas.competes_with),
  ),
  facts: snapshotFactsSchema,
  surfaces: z.array(snapshotSurfaceSchema),
});
export type SnapshotCompetitor = z.infer<typeof snapshotCompetitorSchema>;

export const brandVaultSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(2),
  workspaceId: canonicalUuidSchema,
  versionId: canonicalUuidSchema,
  company: snapshotCompanySchema,
  products: z.array(snapshotProductSchema),
  competitors: z.array(snapshotCompetitorSchema),
});
export type BrandVaultSnapshot = z.infer<typeof brandVaultSnapshotSchema>;

/**
 * The one way a stored snapshot is read: version 1 or version 2, returned
 * as version 2. A version 1 file gains an empty `situations` list on the
 * company and each product and nothing else, so it compares equal to a
 * version 2 snapshot built from the same facts.
 */
export function readBrandVaultSnapshot(json: unknown): BrandVaultSnapshot {
  const version = z
    .looseObject({ schemaVersion: z.union([z.literal(1), z.literal(2)]) })
    .parse(json).schemaVersion;
  if (version === 2) return brandVaultSnapshotSchema.parse(json);
  const v1 = brandVaultSnapshotV1Schema.parse(json);
  return brandVaultSnapshotSchema.parse({
    ...v1,
    schemaVersion: 2,
    company: { ...v1.company, situations: [] },
    products: v1.products.map((product) => ({ ...product, situations: [] })),
  });
}

/**
 * A product, plan, capability or claim key from its name: `send-payout`.
 * Brackets, parentheses, braces and quotes join the letters around them
 * rather than splitting a word, so Buildrunner's `[code]forge` and the
 * `Codeforge` its docs path spells are one key, `codeforge`.
 */
export function slugKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[[\](){}'"\u2018\u2019\u201c\u201d]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The company's name as a product key ("Buildrunner" → `buildrunner`): where
 * a reader files what it can't place under a product. Research never keeps
 * such a product (R2); judging's main product is the top product
 * (`topProducts`).
 */
export function mainProductKey(companyName: string): string {
  return slugKey(companyName);
}

/**
/**
 * The key of the workspace's main product, the one a mention of the company
 * alone means (decided 2026-11-08: "correct" to main product only): the
 * product research marks most important, the vault's top product (decided
 * 2026-11-08: "whichever product research marks as main"). The company
 * itself is never a product (Brand Vault R2). Every reader asks this one
 * function, so its definition can change in one place.
 */
export function mainProductKeyOf(snapshot: BrandVaultSnapshot): string | null {
  return topProducts(snapshot, 1)[0]?.key ?? null;
}

/**
 * A product's names and aliases with their scopes, so judging and generation
 * don't each walk the tree. Undefined when the version has no such product.
 *
 * A one-word name is ambiguous, as a one-word alias is (decided 2026-11-05,
 * N2 = a): Mailer's Transactional email is also named "Emails" and "API", and
 * an ask containing "email" doesn't name it, while "Mailer Broadcasts" or
 * "Dbcloud Auth" does. The company's own name is never ambiguous: "Mailer"
 * names Mailer's main product.
 *
 * The company's names count as an alias of every one of the workspace's
 * products (decided 2026-11-08, D-a): its name facts, and the workspace's own
 * name when the caller has it, since that is the name research gives the
 * company and the name an agent writes ("Buildrunner", where the vault holds
 * "Buildrunner Software Inc").
 */
export function productNames(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  workspaceName?: string,
):
  | {
      names: { text: string; scope: AliasScope }[];
      aliases: { text: string; scope: AliasScope }[];
    }
  | undefined {
  const product = snapshot.products.find(({ key }) => key === productKey);
  if (!product) return undefined;
  const companyTexts = [
    ...(workspaceName === undefined ? [] : [workspaceName]),
    ...(snapshot.company.facts.name ?? []).map(({ value }) => value.text),
  ].map((text) => text.trim());
  const companyNames = new Set(companyTexts.map((text) => text.toLowerCase()));
  const names: { text: string; scope: AliasScope }[] = (
    product.facts.name ?? []
  ).map(({ value }) => ({
    text: value.text,
    scope:
      /\s/.test(value.text.trim()) ||
      companyNames.has(value.text.trim().toLowerCase())
        ? 'product'
        : 'ambiguous',
  }));
  const aliases = (product.facts.alias ?? []).map(({ value }) => value);
  const held = new Set(
    [...names, ...aliases].map(({ text }) => text.trim().toLowerCase()),
  );
  const company: { text: string; scope: AliasScope }[] = [
    ...new Set(companyTexts),
  ]
    .filter((text) => text !== '' && !held.has(text.toLowerCase()))
    .map((text) => ({ text, scope: 'product' }));
  return { names, aliases: [...aliases, ...company] };
}

/**
 * How many products the Brand Vault page shows and generation drafts for,
 * and how many workflows generation drafts for each (decided 2026-11-05:
 * N = 10, K = 5). The rest stay stored and one click away: reading and
 * storing are never limited.
 */
export const TOP_PRODUCTS = 10;
export const WORKFLOWS_PER_PRODUCT = 5;

/** An entity's importance, the highest level its live facts give, or null when unscored. */
function importanceOf(facts: SnapshotFacts): number | null {
  const levels = (facts.importance ?? []).map(({ value }) => value.level);
  return levels.length === 0 ? null : Math.max(...levels);
}

/** More important first; a scored entity before an unscored one; then by key. */
function byImportance(
  a: { readonly key: string; readonly facts: SnapshotFacts },
  b: { readonly key: string; readonly facts: SnapshotFacts },
): number {
  const left = importanceOf(a.facts);
  const right = importanceOf(b.facts);
  if (left !== right) {
    if (left === null) return 1;
    if (right === null) return -1;
    return right - left;
  }
  return a.key.localeCompare(b.key);
}

/**
 * The products the review page shows first and generation drafts for: the
 * `n` most important (the shared top-N rule, so the page and generation
 * never disagree).
 */
export function topProducts(
  snapshot: BrandVaultSnapshot,
  n: number = TOP_PRODUCTS,
): SnapshotProduct[] {
  return [...snapshot.products].sort(byImportance).slice(0, n);
}

/**
 * A product's capabilities generation drafts workflows for: the `k` most
 * important of those it can draft from (`draftableCapabilities`), a scored
 * job before an unscored one, so an OpenAPI operation's own job (no
 * importance) fills a slot only when the scored jobs leave one.
 */
export function topCapabilities(
  product: SnapshotProduct,
  k: number = WORKFLOWS_PER_PRODUCT,
): SnapshotProduct['capabilities'] {
  return draftableCapabilities(product).sort(byImportance).slice(0, k);
}

/**
 * The capabilities a product can draft from, before ranking
 * (`topCapabilities`): those with an operation, since a workflow's result is
 * confirmed by its operation, a documented job of a product that has
 * operations (its draft gets them), and those whose docs give a step the agent can
 * take itself (decision F, widened to every product 2026-11-09: Tailspin's
 * build-a-website-with-ai, six documented steps, was hidden behind two
 * operation stubs). A product with neither drafts none (2026-11-16, reversing
 * option A of 2026-11-08, which drafted every capability from its job alone).
 */
export function draftableCapabilities(
  product: SnapshotProduct,
): SnapshotProduct['capabilities'] {
  // A product's own operations do a documented job whose steps name none
  // (context.dev's scrape-a-url-to-markdown, whose docs give only "Get API
  // key", with POST /web/scrape, 2026-11-09): its draft gets them. A job the
  // docs give no step for is not drafted from operations it may not use.
  const productHasOperations = product.capabilities.some(
    ({ facts }) => (facts.operation ?? []).length > 0,
  );
  const draftable = product.capabilities.filter(({ facts }) => {
    const steps = facts.documented_step ?? [];
    return (
      (facts.operation ?? []).length > 0 ||
      steps.some(({ value }) => !value.needs_person) ||
      (productHasOperations && steps.length > 0)
    );
  });
  // A product with neither drafts nothing: until 2026-11-16 every capability
  // was drafted from its job alone (option A, 2026-11-08), and those drafts'
  // steps were surfaces nothing tied to the job (reversed that day).
  return draftable;
}

export interface SnapshotSurfaceMatch {
  /** The company, a product or a competitor the surface sits under. */
  owner: { kind: 'company' | 'product' | 'competitor'; key: string };
  surface: SnapshotSurface;
}

/**
 * The surface a host and path belong to: the surface whose `host` fact names
 * that host with the longest path scope containing the path. A host with no
 * path scope covers every path on it.
 */
export function surfaceForHost(
  snapshot: BrandVaultSnapshot,
  host: string,
  path: string,
): SnapshotSurfaceMatch | undefined {
  const owners: {
    owner: SnapshotSurfaceMatch['owner'];
    surfaces: SnapshotSurface[];
  }[] = [
    {
      owner: { kind: 'company', key: snapshot.company.key },
      surfaces: snapshot.company.surfaces,
    },
    ...snapshot.products.map((product) => ({
      owner: { kind: 'product' as const, key: product.key },
      surfaces: product.surfaces,
    })),
    ...snapshot.competitors.map((competitor) => ({
      owner: { kind: 'competitor' as const, key: competitor.key },
      surfaces: competitor.surfaces,
    })),
  ];

  let best: { match: SnapshotSurfaceMatch; scope: number } | undefined;
  for (const { owner, surfaces } of owners) {
    for (const surface of surfaces) {
      for (const { value } of surface.facts.host ?? []) {
        if (value.host !== host || !pathWithin(path, value.path)) continue;
        const scope = value.path?.length ?? 0;
        if (!best || scope > best.scope) {
          best = { match: { owner, surface }, scope };
        }
      }
    }
  }
  return best?.match;
}

// "/payouts" contains "/payouts" and "/payouts/batch", not "/payoutsx".
function pathWithin(path: string, scope: string | undefined): boolean {
  if (scope === undefined) return true;
  const prefix = scope.endsWith('/') ? scope : `${scope}/`;
  return path === scope || path.startsWith(prefix);
}

/**
 * How a run's test key reaches the product's API surface. A product whose
 * requests are signed (the auth scheme names a signature, such as HMAC) can't
 * have its key swapped in by the proxy, so the key is placed in the agent's
 * environment; every other scheme is swapped in by the proxy. Generation asks
 * it of the surface each seed and state read would use, and launch of the
 * run's API surface, by the same rule: a signed surface gets no seeds and no
 * state reads, because nothing in the runtime signs a setup request (runtime
 * LLD §24).
 */
export function keyPlacement(
  surface: SnapshotSurface,
): 'environment' | 'proxy_swap' {
  const signed = (surface.facts.auth_scheme ?? []).some(({ value }) =>
    /hmac|signature/i.test(value.scheme),
  );
  return signed ? 'environment' : 'proxy_swap';
}
