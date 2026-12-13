import { z } from 'zod';

/**
 * Triggers a durable background reclassification of `agent_tool_calls` rows
 * whose `classifier_version` is older than `CLASSIFIER_VERSION`. Re-emitted
 * by the function itself if more chunks remain after `maxChunksPerRun`.
 */
export const AGENT_TOOL_CALLS_RECLASSIFY =
  'agent-tool-analytics/reclassify.requested';

export const agentToolCallsReclassifySchema = z
  .object({
    schemaVersion: z.literal(1),
    pageSize: z.number().int().min(1).max(5_000).optional(),
    pagesPerStep: z.number().int().min(1).max(50).optional(),
    throttleMs: z.number().int().min(0).max(60_000).optional(),
  })
  .strict();

export type AgentToolCallsReclassify = z.infer<
  typeof agentToolCallsReclassifySchema
>;
