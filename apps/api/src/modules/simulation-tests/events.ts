import { z } from 'zod';

/**
 * The engine's events. Strict and versioned; every function that reads one checks it
 * with `safeParse`.
 */

/**
 * A test run ended with no judgment to come: it ended on Argus's side, the
 * AI model provider refused it, it left no record, or its judging failed for
 * good. Judging sends it so the test's result is worked out without waiting
 * on a `run.judged` that never comes.
 */
export const SIMULATION_TEST_RUN_SETTLED = 'simulation-tests/run.settled';

export const simulationTestRunSettledSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  runId: z.uuid(),
  testId: z.uuid(),
});
export type SimulationTestRunSettled = z.infer<
  typeof simulationTestRunSettledSchema
>;

/** Every run of a test settled; sent once each time the test ends. */
export const SIMULATION_TEST_ENDED = 'simulation-tests/test.ended';

export const simulationTestEndedSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  testId: z.uuid(),
  /** The owner: exactly one of the two is set. */
  recommendationId: z.uuid().nullable(),
  prCheckId: z.uuid().nullable(),
  /** False for a Recheck (no rules, side A only). */
  twoSided: z.boolean(),
});
export type SimulationTestEnded = z.infer<typeof simulationTestEndedSchema>;
