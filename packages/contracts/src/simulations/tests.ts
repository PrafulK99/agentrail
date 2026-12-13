import { z } from 'zod';

import { canonicalUuidSchema } from '../auth-tenancy/common.js';
import { simulationProxyRuleSchema } from './runs.js';

/**
 * The shared test engine: fresh A and B runs of the same asks on
 * every pair, B differing only by the proxy rules it applies. A test with no
 * rules (a Recheck) has side A only.
 *
 * Parity of `SIMULATION_TEST_SIDES` with the generated database union is
 * proven by `agentrail/apps/api/test/contracts-database-enum-parity.test.ts`.
 */
export const SIMULATION_TEST_SIDES = ['a', 'b'] as const;
export const simulationTestSideSchema = z.enum(SIMULATION_TEST_SIDES);
export type SimulationTestSide = z.infer<typeof simulationTestSideSchema>;

const count = z.number().int().min(0);

/** What a test runs, kept so Add more runs launches the same again. */
export const simulationTestPlanSchema = z.strictObject({
  /** Scenario versions. */
  asks: z.array(canonicalUuidSchema).min(1),
  /** Agent models: every pair the asks run on. */
  pairs: z.array(canonicalUuidSchema).min(1),
  /**
   * The pairs that had the problem when the test started: the overall result
   * is helped only when each of them that was tested helped.
   */
  problemPairs: z.array(canonicalUuidSchema),
  /** Runs per ask, per pair, per side. */
  runsPerSide: z.number().int().positive(),
});
export type SimulationTestPlan = z.infer<typeof simulationTestPlanSchema>;

export const simulationTestRulesSchema = z
  .array(simulationProxyRuleSchema)
  .min(1);

/** One measure's verdict, A against B. */
export const SIMULATION_TEST_MEASURE_RESULTS = [
  'helped',
  'worse',
  'no_clear_change',
] as const;
export const simulationTestMeasureResultSchema = z.enum(
  SIMULATION_TEST_MEASURE_RESULTS,
);
export type SimulationTestMeasureResult = z.infer<
  typeof simulationTestMeasureResultSchema
>;

/**
 * A pair's result. `pending`: nothing judged yet; `counted`: a Recheck's
 * pair, its runs counted for the recommendation to decide from.
 */
export const SIMULATION_TEST_PAIR_RESULTS = [
  'helped',
  'worse',
  'no_clear_change',
  'fix_not_seen',
  'too_few_reached',
  'not_tested',
  'pending',
  'counted',
] as const;
export const simulationTestPairResultValueSchema = z.enum(
  SIMULATION_TEST_PAIR_RESULTS,
);
export type SimulationTestPairResultValue = z.infer<
  typeof simulationTestPairResultValueSchema
>;

export const SIMULATION_TEST_OVERALL_RESULTS = [
  'helped',
  'worse',
  'no_clear_change',
  'fix_not_seen',
  'measured_after_shipping',
] as const;
export const simulationTestOverallResultSchema = z.enum(
  SIMULATION_TEST_OVERALL_RESULTS,
);
export type SimulationTestOverallResult = z.infer<
  typeof simulationTestOverallResultSchema
>;

const sideCounts = z.strictObject({ a: count, b: count });

/**
 * `too_few_reached`: none hit, but a pair that had hit it has fewer than two
 * runs that reached the place; `no_pair_completed`: no counted run at all.
 */
export const SIMULATION_RECHECK_OUTCOMES = [
  'fixed',
  'still_hit',
  'none_reached',
  'too_few_reached',
  'no_pair_completed',
] as const;
export type SimulationRecheckOutcome =
  (typeof SIMULATION_RECHECK_OUTCOMES)[number];

/** Finish rate: done of counted, each side, and the Wilson verdict. */
const finishSchema = z.strictObject({
  a: z.strictObject({ done: count, counted: count }),
  b: z.strictObject({ done: count, counted: count }),
  result: simulationTestMeasureResultSchema,
});

/**
 * Steps or tokens over done runs: the exact rank test's p-value after Holm,
 * and its verdict. Null p when one side has no done run.
 */
const rankMeasureSchema = z.strictObject({
  doneA: count,
  doneB: count,
  medianA: z.number().nullable(),
  medianB: z.number().nullable(),
  adjustedP: z.number().min(0).max(1).nullable(),
  result: simulationTestMeasureResultSchema,
});

/** What a pair's result holds. */
const cellFields = {
  result: simulationTestPairResultValueSchema,
  /**
   * Reach, apart from the verdict: per side, counted runs out of judged runs
   * ("Codex: 2 of 6 and 1 of 6 runs reached the page").
   */
  reached: sideCounts,
  judged: sideCounts,
  /** Runs left out because they ended on Argus's side or were cancelled. */
  leftOut: sideCounts,
  /** Runs whose requested address no longer held the edit's passages. */
  didNotApply: sideCounts,
  /** Every run of the cell, each side, for See what the agents did. */
  runIds: z.strictObject({
    a: z.array(canonicalUuidSchema),
    b: z.array(canonicalUuidSchema),
  }),
  finish: finishSchema.nullable(),
  steps: rankMeasureSchema.nullable(),
  tokens: rankMeasureSchema.nullable(),
  /** The least finish-rate change these counts can show, in plain words. */
  smallestChange: z.string().nullable(),
};

/**
 * The runs that counted on each side, and which of them did the job:
 * a PR
 * check decides each entry from these, whatever the pair's verdict, which
 * hides `finish` while too few runs reached the build.
 */
const countedSideSchema = z.strictObject({
  runIds: z.array(canonicalUuidSchema),
  doneRunIds: z.array(canonicalUuidSchema),
});

export const simulationTestPairResultSchema = z.strictObject({
  agentModelId: canonicalUuidSchema,
  ...cellFields,
  /** On a PR check's test only; a recommendation's test has none. */
  counted: z
    .strictObject({ a: countedSideSchema, b: countedSideSchema })
    .optional(),
});
export type SimulationTestPairResult = z.infer<
  typeof simulationTestPairResultSchema
>;

export const simulationTestResultSchema = z.strictObject({
  /** Null for a test with one side (a Recheck). */
  overall: simulationTestOverallResultSchema.nullable(),
  /** A pair that got worse is named beside any overall result. */
  worsePairs: z.array(canonicalUuidSchema),
  pairs: z.array(simulationTestPairResultSchema),
  /** What the test could detect, in plain words. */
  note: z.string(),
  /** Runs not settled yet. */
  pending: count,
  /**
   * A Recheck's verdict, written by its owner when it ends:
   * Fixed, or why
   * not, from each pair's runs that reached the place and hit it.
   */
  recheck: z
    .strictObject({
      outcome: z.enum(SIMULATION_RECHECK_OUTCOMES),
      pairs: z.array(
        z.strictObject({
          agentModelId: canonicalUuidSchema,
          reached: count,
          hit: count,
        }),
      ),
    })
    .optional(),
});
export type SimulationTestResult = z.infer<typeof simulationTestResultSchema>;
