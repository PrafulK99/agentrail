import {
  BRAND_ATTRIBUTES,
  brandVaultVersionResponseSchema,
  type BrandAttribute,
  type BrandEntityKind,
  type BrandVaultSnapshot,
  type BrandVaultVersionResponse,
  type SnapshotFacts,
} from '@agentrail/contracts';

type SnapshotValue = NonNullable<SnapshotFacts[keyof SnapshotFacts]>[number];

/**
 * The understanding's links and wordings, left out of every read a person or
 * an agent sees until a screen decides how they look:
 * the page read and the version read. Situation entities are left out too;
 * the version read never walks them.
 */
export const UNSHOWN_ATTRIBUTES: ReadonlySet<BrandAttribute> = new Set([
  'done_on',
  'serves',
  'wording',
  'situation',
]);
type VersionEntity = {
  kind: BrandEntityKind;
  name: string | null;
  facts: {
    id: string;
    attribute: (typeof BRAND_ATTRIBUTES)[number];
    value: SnapshotValue['value'];
  }[];
};

/** A named projection: no entity keys, capture metadata, or audit fields leave the vault. */
function entityView(
  kind: BrandEntityKind,
  facts: SnapshotFacts,
): VersionEntity {
  const values: VersionEntity['facts'] = [];
  for (const attribute of BRAND_ATTRIBUTES) {
    if (UNSHOWN_ATTRIBUTES.has(attribute)) continue;
    const rows = facts[attribute];
    if (rows === undefined) continue;
    for (const fact of rows) {
      values.push({
        id: fact.id,
        attribute,
        value: fact.value,
      });
    }
  }
  return { kind, name: facts.name?.[0]?.value.text ?? null, facts: values };
}

export function versionView(
  snapshot: BrandVaultSnapshot,
): BrandVaultVersionResponse {
  const entities: VersionEntity[] = [];
  for (const [kind, owner] of [
    ['company', snapshot.company],
    ...snapshot.products.map((product) => ['product', product] as const),
  ] as const) {
    entities.push(entityView(kind, owner.facts));
    for (const surface of owner.surfaces)
      entities.push(entityView(surface.kind, surface.facts));
    for (const capability of owner.capabilities)
      entities.push(entityView('capability', capability.facts));
    for (const plan of owner.plans)
      entities.push(entityView('plan', plan.facts));
    for (const path of owner.access_paths)
      entities.push(entityView('access_path', path.facts));
    for (const marker of owner.markers)
      entities.push(entityView('marker', marker.facts));
    for (const claim of owner.claims)
      entities.push(entityView('claim', claim.facts));
  }
  for (const competitor of snapshot.competitors) {
    entities.push(
      entityView('competitor', {
        ...competitor.facts,
        competes_with: competitor.competes_with,
      }),
    );
    for (const surface of competitor.surfaces)
      entities.push(entityView(surface.kind, surface.facts));
  }
  return brandVaultVersionResponseSchema.parse({
    versionId: snapshot.versionId,
    entities,
  });
}
