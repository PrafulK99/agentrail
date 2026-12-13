import { SIMULATION_ATTEMPT_MAX } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * Zod for this feature's HTTP surface. Validated once, here, and passed inward
 * as typed values that nothing downstream re-checks.
 *
 * The wire shapes the runner shares live in `@agentrail/contracts` so both sides
 * parse the same declaration; what is here is the request a person makes.
 */

export const simulationWorkspaceParamsSchema = z
  .object({ workspaceId: z.uuid() })
  .strict();

export const simulationRunParamsSchema = z
  .object({ workspaceId: z.uuid(), runId: z.uuid() })
  .strict();

/**
 * Which rows to return, and which kinds. `fromSeq` is a stored position
 * rather than an offset: positions are permanent, so a link to a page
 * resolves to the same rows however the record is later re-rendered.
 */
export const simulationLogsQuerySchema = z
  .object({
    fromSeq: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    /**
     * A comma-separated selection, absent meaning the focused view. Within the
     * dimension the values are alternatives, which is what a set of type
     * toggles means.
     */
    kinds: z.string().max(200).optional(),
    /** Which attempt's record. Absent: the run's current attempt. */
    attempt: z.coerce
      .number()
      .int()
      .min(1)
      .max(SIMULATION_ATTEMPT_MAX)
      .optional(),
  })
  .strict();

/**
 * The live log pages as the log does. It has no attempt to name: only the
 * run's current attempt can be running.
 */
export const simulationLiveLogQuerySchema = simulationLogsQuerySchema.omit({
  attempt: true,
});

/** The network record pages exactly as the log does, with nothing to filter. */
export const simulationNetworkQuerySchema = simulationLogsQuerySchema.omit({
  kinds: true,
});

export const simulationScenarioParamsSchema = z
  .object({ workspaceId: z.uuid(), scenarioId: z.uuid() })
  .strict();
