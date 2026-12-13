import { z } from 'zod';

export const RECORDING_SUMMARY_REQUESTED =
  'argus/simulation.recording-summary.requested';
export const RECORDING_SUMMARY_BACKFILL_REQUESTED =
  'argus/simulation.recording-summary-backfill.requested';

const workspaceScope = z
  .object({
    orgId: z.uuid(),
    workspaceId: z.uuid(),
  })
  .strict();

export const recordingSummaryBackfillSchema = workspaceScope.extend({
  after: z
    .object({ runId: z.uuid(), attempt: z.number().int().positive() })
    .strict()
    .optional(),
});

export const recordingSummaryRequestSchema = workspaceScope.extend({
  runId: z.uuid(),
  executionId: z.uuid(),
});

export type RecordingSummaryRequest = z.infer<
  typeof recordingSummaryRequestSchema
>;
