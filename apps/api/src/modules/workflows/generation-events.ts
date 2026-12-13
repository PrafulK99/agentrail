import { z } from 'zod';

/**
 * Generation's events. Each is a strict schema with `schemaVersion: 1` and both scope ids; a
 * function parses its event with `safeParse` and refuses one that does not
 * match with `EventContractError`.
 */

/**
 * Sent by onboarding's retry of a failed generating step (no workflow named),
 * and by an Admin's Regenerate of one workflow (its workflow and new version
 * id named).
 */
export const GENERATION_REQUESTED = 'workflows/generation.requested';

/** One per new workflow version that needs a gate, after generation stores it. */
export const GATES_REQUESTED = 'workflows/gates.requested';

/**
 * Sent by the gates when a verdict makes a version ready: its scenarios are
 * due now, and the schedule tops the queue up then rather than at its next
 * tick (the user, 2026-11-09). Only the schedule listens, and it reads no
 * field: what is due is read from the database.
 */
export const WORKFLOW_VERSION_READY = 'workflows/version.ready';

const scope = {
  schemaVersion: z.literal(1),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
};

export const generationRequestedSchema = z
  .object({
    ...scope,
    workflowId: z.uuid().optional(),
    workflowVersionId: z.uuid().optional(),
    /**
     * Sent by moving up with the workflow: the run whose
     * record the workflow writer writes from, the first run judged done on a
     * version that is not proven.
     */
    fromRunId: z.uuid().optional(),
  })
  .strict()
  .refine(
    (event) =>
      event.fromRunId === undefined ||
      (event.workflowId !== undefined && event.workflowVersionId === undefined),
    {
      message:
        "fromRunId is sent only with the workflow it moves up, never with an Admin's regenerated version",
      path: ['fromRunId'],
    },
  );

export type GenerationRequested = z.infer<typeof generationRequestedSchema>;

export const gatesRequestedSchema = z
  .object({ ...scope, workflowVersionId: z.uuid() })
  .strict();

export type GatesRequested = z.infer<typeof gatesRequestedSchema>;

export const workflowVersionReadySchema = gatesRequestedSchema;

export type WorkflowVersionReady = z.infer<typeof workflowVersionReadySchema>;
