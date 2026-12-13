import { z } from 'zod';

const tokenCount = z.number().int().nonnegative();

/**
 * What an image says one of its agent's turns spent, on
 * `POST /r/<token>/usage`: Cursor's print-mode `result` line, whose
 * `request_id` names the turn. The execution and provider are the run
 * token's, never the body's, so an image can only report for its own run.
 *
 * `requestId` is a UUID because the control plane takes a call id as one;
 * Cursor's were (measured in the run image, 2026-11-21).
 */
export const reportedUsageSchema = z.strictObject({
  /** The model the run asked for, which is the one its price is read by. */
  model: z.string().min(1),
  requestId: z.uuid(),
  inputTokens: tokenCount,
  outputTokens: tokenCount,
  cacheReadTokens: tokenCount,
  cacheWriteTokens: tokenCount,
});
