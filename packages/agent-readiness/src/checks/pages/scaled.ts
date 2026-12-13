import { catalogById, type CatalogId } from '../../catalog.js';
import { EngineInvariantError } from '../../domain/engine-error.js';
import { warning, type Verdict } from '../outcomes.js';

/**
 * A warning worth `earned` of `outOf` points on the method's own scale for
 * the check, rescaled to the check's points and rounded to two decimals, as
 * the method's scoring rules rescale a check ("proportional, rounded to two
 * decimals"): content-no-js's 2 of 3 is 3.33 of 5.
 */
export function scaledWarning(
  id: CatalogId,
  earned: number,
  outOf: number,
): Verdict {
  const entry = catalogById.get(id);
  if (!entry) throw new EngineInvariantError(`the catalogue has no ${id}`);
  return warning(Math.round((entry.points * earned * 100) / outOf) / 100);
}
