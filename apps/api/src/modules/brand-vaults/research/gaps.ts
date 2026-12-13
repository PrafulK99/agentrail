import type { BrandAttribute, BrandEntityKind } from '@agentrail/contracts';

/** A held data point: an entity kind and one of its attributes. */
export type HeldKey = `${BrandEntityKind}:${BrandAttribute}`;

export function heldKey(
  entityKind: BrandEntityKind,
  attribute: BrandAttribute,
): HeldKey {
  return `${entityKind}:${attribute}`;
}
