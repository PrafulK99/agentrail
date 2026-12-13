import {
  readinessCheckResultSchema,
  readinessMethodSchema,
  readinessLayerResultSchema,
  type ReadinessResult,
} from '@agentrail/contracts';
import { z } from 'zod';

/**
 * A scored public scan's layers and checks: all the leaderboard's company
 * page shows of its result, about 24 KB of a `result.json` of up to 20 MB.
 * Written to the scan's row (`shown_result`) when it is scored, and read
 * from there, so a page never downloads or parses the whole result. It
 * reads under the methods `result.json` reads (this one and the one before),
 * each keeping the score it was given; two scans scored by different methods
 * are never compared check by check.
 */
export const shownResultSchema = z
  .object({
    method: readinessMethodSchema,
    layers: z.array(readinessLayerResultSchema).readonly(),
    checks: z.array(readinessCheckResultSchema).readonly(),
  })
  .strict();

export type ShownResult = z.infer<typeof shownResultSchema>;

export function shownResultOf(
  result: Pick<ReadinessResult, 'method' | 'layers' | 'checks'>,
): ShownResult {
  return {
    method: result.method,
    layers: result.layers,
    checks: result.checks,
  };
}
