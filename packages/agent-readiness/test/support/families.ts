import type {
  CaptureBundle,
  Finding,
  ReadinessLookups,
} from '@agentrail/readiness-contracts';

import { evaluateFamily as evaluateEngineFamily } from '../../src/index.js';
import { noLookups } from './lookups.js';

/**
 * One earlier family's findings; the families that read no outside lookup
 * are tested with none asked.
 */
export function evaluateFamily(
  family: string,
  bundle: CaptureBundle,
  lookups: ReadinessLookups = noLookups(),
): readonly Finding[] {
  return evaluateEngineFamily(family, bundle, lookups);
}
