import { z } from 'zod';

/**
 * Sent once a public scan has ended, however it ended, after the transaction
 * that ended it commits: whoever waits on the scan reads how it ended from the scan itself, so the event names only
 * the scan.
 */
export const PUBLIC_SCAN_ENDED = 'agent-readiness/public-scan.ended';

export const publicScanEndedSchema = z
  .object({
    schemaVersion: z.literal(1),
    scanId: z.uuid(),
  })
  .strict();

export type PublicScanEnded = z.infer<typeof publicScanEndedSchema>;

/** One or many ends, sent together in one call. */
export interface PublicScanEndedPublisher {
  publish(
    events: ReadonlyArray<{
      readonly name: typeof PUBLIC_SCAN_ENDED;
      readonly data: PublicScanEnded;
    }>,
  ): Promise<void>;
}
