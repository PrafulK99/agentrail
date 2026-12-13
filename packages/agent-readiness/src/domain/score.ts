import {
  READINESS_LAYERS,
  READINESS_METHOD,
  type ReadinessCheckStatus,
  type ReadinessGrade,
  type ReadinessLayerResult,
} from '@agentrail/readiness-contracts';

import { LAYER_WEIGHTS, type CatalogEntry } from '../catalog.js';

export const METHOD = READINESS_METHOD;

export interface ScoredCheck {
  readonly entry: CatalogEntry;
  readonly status: ReadinessCheckStatus;
  readonly earned: number;
  readonly reasonCode: string;
}

export interface Scoring {
  readonly layers: readonly ReadinessLayerResult[];
  readonly score: number;
  /** Points each counted check that fell short would add, by check id. */
  readonly fixGains: ReadonlyMap<string, number>;
}

/**
 * scoring rules, version 3 (revision 15, published 2026-11-10): a check whose failure caps the score,
 * the cap, and the least possible points the Usability layer is scored on.
 * Only a failure caps. agent-crawler-reachability and bot-detection judge the
 * reads made as named AI agents; a scan made with the probe's honest
 * User-Agent makes none, so they read "agents unverified", are not counted,
 * and cannot cap. content-no-js does not depend on who asked, and caps either
 * way (test/domain/score-gate.test.ts).
 */
const SCORE_GATE = {
  checkIds: new Set([
    'agent-crawler-reachability',
    'bot-detection',
    'content-no-js',
  ]),
  cap: 59,
};
const USABILITY_LEAST_POSSIBLE = 20;

/**
 * The couldn't-check reasons that leave a check out of the score. A check
 * that applies counts at zero when its read failed (a timeout, a refusal, a page that would not parse, an outside
 * source that did not answer). A check is left out, as not applicable is,
 * when the scan does not judge it on purpose or cannot tell whether it
 * applies:
 * - `method.unpublished`: The scoring method does not document how it judges the check;
 * - `method.no_check`: the engine has no code for the check;
 * - `collection.not_observed`: the scan holds no read of what the check
 *   needs: it never made one (a read the collector does not make, or a scan
 *   captured before it did). A read it made that failed is recorded with
 *   the failure (a timeout, a refusal, the deadline) and counts;
 * - `applicability.fact_undecided`: whether the check applies rests on a
 *   site fact nobody could decide;
 * - `check_answer.not_asked`: the scan was scored without asking the
 *   question the check is judged by;
 * - `lookup.not_asked`: the scan was scored without its lookups (one run on
 *   the scanning machine), so the outside source the check reads was never
 *   asked. A lookup that was asked and failed is `lookup.failed`, and counts;
 * - `wallet.mcp_unread`: the checkout is served over an MCP server whose
 *   tools the scan does not list (it never calls tools/list there);
 * - `payments.unread`: a payment check whose read failed while no way to pay
 *   earned points; a payment check applies only when it earns. Without a
 *   successful read, applicability is unknown.
 * Every other couldn't-check is a read that failed, and counts at none of
 * its points.
 */
export const UNCOUNTED_REASONS: ReadonlySet<string> = new Set([
  'method.unpublished',
  'method.no_check',
  'collection.not_observed',
  'applicability.fact_undecided',
  'check_answer.not_asked',
  'lookup.not_asked',
  'wallet.mcp_unread',
  'payments.unread',
  // No agent's answer could be told apart (every read rate-limited, timed
  // out or not sent): the method says such an agent costs nothing.
  'agents.unverified',
]);

/** Whether a check's result enters its layer at all. */
function counts({ entry, status, reasonCode }: ScoredCheck): boolean {
  if (entry.label !== null) return false;
  if (status === 'couldnt_check') return !UNCOUNTED_REASONS.has(reasonCode);
  return status === 'passed' || status === 'warning' || status === 'failed';
}

/**
 * Check points are rounded to two decimals before summing. Round the sum
 * to the same precision to drop floating-point noise.
 */
const cents = (value: number) => Math.round(value * 100) / 100;

function layersOf(checks: readonly ScoredCheck[]): ReadinessLayerResult[] {
  return READINESS_LAYERS.map((id) => {
    let earned = 0;
    let possible = 0;
    for (const check of checks)
      if (check.entry.layer === id && counts(check)) {
        earned += check.earned;
        // A bonus check adds only what it earned, so it never lowers a layer.
        possible += check.entry.bonus ? check.earned : check.entry.points;
      }
    // A Usability layer with anything possible is scored out of at least 20,
    // so one small check does not make the layer. It applies to Usability
    // only: applied to every layer it scores example.com 34 where the model
    // is calibrated to 22, and left out it scores 36 (its Usability is 1 of
    // 10, scored as 1 of 20).
    if (id === 'usability' && possible > 0)
      possible = Math.max(possible, USABILITY_LEAST_POSSIBLE);
    return {
      id,
      weight: LAYER_WEIGHTS[id],
      earned: cents(earned),
      possible: cents(possible),
    };
  });
}

function scoreOf(checks: readonly ScoredCheck[]): {
  layers: ReadinessLayerResult[];
  score: number;
} {
  const layers = layersOf(checks);
  let weighted = 0;
  let weights = 0;
  for (const layer of layers)
    if (layer.possible > 0) {
      weighted += (layer.weight * layer.earned) / layer.possible;
      weights += layer.weight;
    }
  // A scan with nothing possible in any layer scores 0.
  let raw = weights ? (weighted / weights) * 100 : 0;
  // The score gate: agents that cannot reach the site, are blocked, or get
  // no content without JavaScript cap it, before rounding. Only a failure
  // does; a warning or a check that did not apply does not.
  if (
    checks.some(
      (check) =>
        check.status === 'failed' && SCORE_GATE.checkIds.has(check.entry.id),
    )
  )
    raw = Math.min(raw, SCORE_GATE.cap);
  return { layers, score: Math.round(raw) };
}

/**
 * The score by scoring rules, version 3: each layer is earned ÷
 * possible; a counted check that is not a bonus adds its points to the
 * possible; a bonus check adds what it earned to both; emerging and beta
 * checks and not-applicable ones are left out; a couldn't-check counts at
 * none of its points unless its reason leaves it out (`UNCOUNTED_REASONS`);
 * the Usability layer is scored out of at least 20; a layer with nothing
 * possible is dropped and the others' weights scale to 100; a failed
 * reachability, bot-detection or no-JavaScript check caps the score at 59;
 * the result is rounded to a whole number. A check's fix gain is the score
 * with that check at full points, minus the score.
 */
export function scoreOutcomes(checks: readonly ScoredCheck[]): Scoring {
  const { layers, score } = scoreOf(checks);
  const fixGains = new Map<string, number>();
  for (const [index, check] of checks.entries())
    if (counts(check) && check.status !== 'passed') {
      const fixed = checks.with(index, {
        ...check,
        status: 'passed',
        earned: check.entry.points,
      });
      fixGains.set(check.entry.id, scoreOf(fixed).score - score);
    }
  return { layers, score, fixGains };
}

/**
 * A check's earned points as the scoring model keeps them: its grade
 * rescaled to its points, rounded to two decimals.
 */
export function earnedPoints(earned: number): number {
  return cents(earned);
}

/** The grade a score earns. */
export function gradeOf(score: number): ReadinessGrade {
  if (score >= 95) return 'A+';
  if (score >= 90) return 'A';
  if (score >= 70) return 'B';
  if (score >= 48) return 'C';
  if (score >= 28) return 'D';
  return 'F';
}
