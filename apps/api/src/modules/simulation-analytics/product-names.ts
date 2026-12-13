import type { BrandVaultSnapshot } from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';

/**
 * Product names by key, from the current vault version's snapshot. PURE.
 *
 * Keys are never reused, so the key alone groups; a key the snapshot no
 * longer holds (a competitor removed since) is named `null`, never invented.
 */

export type NamedProduct =
  | {
      readonly kind: 'workspace_product' | 'competitor';
      readonly key: string;
      readonly name: string | null;
    }
  | { readonly kind: 'unlisted'; readonly name: string };

export type NamedChoice =
  | { readonly kind: 'product'; readonly product: NamedProduct }
  | { readonly kind: 'none'; readonly reason: string };

function firstName(facts: {
  readonly name?:
    readonly { readonly value: { readonly text: string } }[] | undefined;
}): string | null {
  return facts.name?.[0]?.value.text ?? null;
}

export function productNamer(snapshot: BrandVaultSnapshot) {
  const products = new Map(
    snapshot.products.map((product) => [product.key, firstName(product.facts)]),
  );
  const competitors = new Map(
    snapshot.competitors.map((one) => [one.key, firstName(one.facts)]),
  );
  return (
    kind: string | null,
    key: string | null,
    unlistedName: string | null,
  ): NamedProduct => {
    if (kind === 'unlisted' && unlistedName !== null)
      return { kind, name: unlistedName };
    if (
      (kind === 'workspace_product' || kind === 'competitor') &&
      key !== null
    ) {
      const names = kind === 'competitor' ? competitors : products;
      return { kind, key, name: names.get(key) ?? null };
    }
    // judging's CHECK gives a listed product its key and an unlisted one its name
    throw new InvariantViolationError(
      `a ${kind} product is stored without its key or name`,
    );
  };
}
