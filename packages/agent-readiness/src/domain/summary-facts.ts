import type {
  ReadinessLayer,
  ReadinessResult,
} from '@agentrail/readiness-contracts';

import { catalogById, type CatalogEntry } from '../catalog.js';
import { EngineInvariantError } from './engine-error.js';

/**
 * The facts a scan's one-line summary may use, and nothing else: the model
 * that writes the sentence is given these and told to add no other claim.
 * The field names and layer names are the ones the summary lab gave the model
 * (8 sites, 2026-10-11), so the model reads what was measured.
 */
export interface SummaryFacts {
  /** The layer with the best earned ÷ possible, by its name. */
  readonly strongestArea: string;
  /** That layer's passed checks, most points first. */
  readonly strongestPassedChecks: readonly string[];
  /** The checks whose fix would add the most to the score, by "+N if fixed". */
  readonly biggestMissedChecks: readonly string[];
}

/** Each layer as the lab named it to the model. */
const LAYER_NAMES: Readonly<Record<ReadinessLayer, string>> = {
  discovery: 'Discovery (being found by agents)',
  access: 'Access (agents getting in and understanding the site)',
  usability: 'Usability (agents using the product)',
  payments: 'Payments (agents paying)',
};

/** How many passed and missed checks the lab gave the model: two of each. */
const PICKED = 2;

function entryOf(id: string): CatalogEntry {
  const entry = catalogById.get(id);
  if (!entry)
    throw new EngineInvariantError(
      `the result holds the check ${id}, which the catalogue lacks`,
    );
  return entry;
}

/**
 * The summary's facts from a scored result. The strongest layer ignores a
 * layer whose counted checks are all bonus checks: a bonus check adds what it
 * earned to both earned and possible, so such a layer is always full and
 * would always win. Null when no layer has a counted check that is not a
 * bonus, or when the strongest layer earned nothing: there is no strength to
 * write about, and the scan has no summary.
 */
export function summaryFacts(
  result: Pick<ReadinessResult, 'layers' | 'checks'>,
): SummaryFacts | null {
  const checks = result.checks.map((check) => ({
    check,
    entry: entryOf(check.id),
  }));
  const counted = checks.filter(
    ({ check, entry }) =>
      entry.label === null &&
      (check.status === 'passed' ||
        check.status === 'warning' ||
        check.status === 'failed'),
  );
  let strongest: { id: ReadinessLayer; result: number } | null = null;
  for (const layer of result.layers) {
    if (
      layer.possible === 0 ||
      !counted.some(({ entry }) => entry.layer === layer.id && !entry.bonus)
    )
      continue;
    const share = layer.earned / layer.possible;
    if (!strongest || share > strongest.result)
      strongest = { id: layer.id, result: share };
  }
  if (!strongest || strongest.result === 0) return null;
  const layer = strongest.id;

  return {
    strongestArea: LAYER_NAMES[layer],
    strongestPassedChecks: counted
      .filter(
        ({ check, entry }) =>
          entry.layer === layer && check.status === 'passed',
      )
      .sort((left, right) => right.entry.points - left.entry.points)
      .slice(0, PICKED)
      .map(({ entry }) => entry.name),
    biggestMissedChecks: checks
      .flatMap(({ check, entry }) =>
        // A fix that adds nothing to the score is no miss to name.
        check.fixGain !== null && check.fixGain > 0
          ? [{ gain: check.fixGain, name: entry.name }]
          : [],
      )
      .sort((left, right) => right.gain - left.gain)
      .slice(0, PICKED)
      .map(({ name }) => name),
  };
}
