/**
 * Truth for find and choose problems: "We should never recommend things that are not true."
 * Code checks the capability named by the workflow or selected by the model
 * against the published snapshot and the facts' source addresses.
 */
import type {
  BrandVaultSnapshot,
  RecommendationTruth,
} from '@agentrail/contracts';

import type { CapabilityTruthPromptInput } from '../../prompts/recommendations/capability-truth.js';

import { addressIn, isCompanyAddress } from './places.js';

export interface CapabilityTruthModel {
  /** Null means the provider failed and the adapter reported it. Ask again on a later pass. */
  match(question: CapabilityTruthPromptInput): Promise<{
    readonly capabilityKey: string;
  } | null>;
}

/** The prompt sees only the scenario's product and the situations its jobs serve. */
export function capabilityTruthQuestion(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  askText: string,
): CapabilityTruthPromptInput | undefined {
  const product = snapshot.products.find(({ key }) => key === productKey);
  if (product === undefined || product.capabilities.length === 0)
    return undefined;
  const situations = new Map(
    [...snapshot.company.situations, ...product.situations].map(
      ({ key, facts }) => [key, facts.situation ?? []],
    ),
  );
  return {
    askText,
    productName: product.facts.name?.[0]?.value.text ?? productKey,
    capabilities: product.capabilities.map(({ key, facts }) => ({
      key,
      job: facts.job?.[0]?.value.text ?? '',
      commonUses: (facts.serves ?? []).flatMap(({ entity }) =>
        entity?.kind === 'situation'
          ? (situations.get(entity.key) ?? []).map(({ value }) => ({
              situation: value.text,
              wants: value.wants,
            }))
          : [],
      ),
    })),
  };
}

export function matchedCapabilityKey(key: string): string | null {
  return key === 'none' || key === '' ? null : key;
}

/** The capability's fact ids on the product, or undefined when it is not live. */
export function capabilityFactIds(
  snapshot: BrandVaultSnapshot,
  productKey: string,
  capabilityKey: string,
): string[] | undefined {
  const capability = snapshot.products
    .find((product) => product.key === productKey)
    ?.capabilities.find((candidate) => candidate.key === capabilityKey);
  if (capability === undefined) return undefined;
  return Object.values(capability.facts).flatMap((list) =>
    (list ?? []).map((fact) => fact.id),
  );
}

/**
 * Proven when the capability is live on the scenario's product (a published
 * version holds only live facts) and at least one of its facts has a source
 * on the company's or a product's own surface.
 */
export function decideCapabilityTruth(input: {
  readonly snapshot: BrandVaultSnapshot;
  readonly scenarioVersionId: string;
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly sourceUrls: ReadonlyMap<string, readonly string[]>;
}): RecommendationTruth {
  const factIds =
    input.capabilityKey === null
      ? []
      : (capabilityFactIds(
          input.snapshot,
          input.productKey,
          input.capabilityKey,
        ) ?? []);
  const sourced = factIds.filter((id) =>
    (input.sourceUrls.get(id) ?? []).some((url) => {
      const address = addressIn(url);
      return (
        address !== undefined &&
        isCompanyAddress(input.snapshot, address.host, address.path)
      );
    }),
  );
  return {
    route: 'capability',
    vaultVersionId: input.snapshot.versionId,
    verdict: sourced.length > 0 ? 'proven' : 'not_proven',
    scenarioVersionId: input.scenarioVersionId,
    capabilityKey: input.capabilityKey ?? 'none',
    factIds: sourced,
  };
}
