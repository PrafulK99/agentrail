import type { CatalogId } from '../catalog.js';
import type { Check } from '../domain/outcome.js';
import { COULDNT_CHECK, judged } from './outcomes.js';

/**
 * The checks whose rule the method does not publish: their published results
 * cannot settle how it judges them, so they are not judged here
 * (couldn't-check), never guessed.
 */
const UNPUBLISHED: readonly CatalogId[] = [
  // Needs whether each MCP server serves the product or its docs, which the
  // method does not say how it decides.
  'mcp-multi-surface-coverage',
];

export const unpublishedChecks: Partial<Record<CatalogId, Check>> =
  Object.fromEntries(
    UNPUBLISHED.map((id): [CatalogId, Check] => [
      id,
      () => judged(id, COULDNT_CHECK, 'method.unpublished', []),
    ]),
  );
