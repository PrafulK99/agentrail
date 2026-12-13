import { canonicalUuidSchema } from '@agentrail/contracts';
import { z } from 'zod';

/**
 * `sdk-setup/repo.discover`: find one plan repository's services. Sent after a tick or a Scan
 * again commits the repository `pending` under a new ask, `requestId`; the
 * job moves it on from there, so a run for an ask the row no longer holds
 * changes nothing.
 */
export const SDK_SETUP_DISCOVER = 'sdk-setup/repo.discover';

export const sdkSetupDiscoverDataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
  planRepositoryId: canonicalUuidSchema,
  /** The ask the row holds while it waits: only its run may begin or end it. */
  requestId: canonicalUuidSchema,
});
export type SdkSetupDiscoverData = z.infer<typeof sdkSetupDiscoverDataSchema>;

/** How the page's commands ask for a discovery, after their commit. */
export interface SdkSetupDiscoveryRequests {
  request(data: SdkSetupDiscoverData): Promise<void>;
}

/**
 * `sdk-setup/work.available`: a hint to recount setup work and wake the
 * setup pool. Sent after a queued attempt commits and after
 * one that ran ends (its report, a lapsed lease, a refusal), by the setup
 * queue's Batch jobs when they end, and by the lease sweep. It carries no
 * assignment.
 */
export const SDK_SETUP_WORK_AVAILABLE = 'sdk-setup/work.available';

/**
 * `sdk-setup/attempt.reported`: a Cloud attempt moved to `publishing`, for
 * `sdk-setup-publish-attempt`. Sent under the id
 * `sdkSetupPublishEventId(attemptId)` after the report commits, again for a
 * repeated report, and again by the sweep for an attempt `publishing` too
 * long: Inngest drops a repeat of one id within 24 hours, so a lost hand-off
 * is recovered and a delivered one is not published twice.
 */
export const SDK_SETUP_ATTEMPT_REPORTED = 'sdk-setup/attempt.reported';

export const sdkSetupAttemptReportedDataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  orgId: canonicalUuidSchema,
  workspaceId: canonicalUuidSchema,
  attemptId: canonicalUuidSchema,
});
export type SdkSetupAttemptReportedData = z.infer<
  typeof sdkSetupAttemptReportedDataSchema
>;

export function sdkSetupPublishEventId(attemptId: string): string {
  return `sdk-setup-publish:${attemptId}`;
}

/** What the attempt lifecycle sends, each after the commit it follows. */
export interface SdkSetupAttemptEvents {
  /**
   * Best effort: a lost hint is found again by the lease sweep's wake, so a
   * failed send is reported and never fails the commit it follows.
   */
  workAvailable(): Promise<void>;
  /** Throws when Inngest did not take it: the report is repeated, or the sweep sends it again. */
  attemptReported(data: SdkSetupAttemptReportedData): Promise<void>;
}
