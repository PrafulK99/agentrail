/**
 * What capture asks of journey linking: that a workspace whose events just
 * arrived be linked. The linking job reads pending events for that
 * workspace and reopens journeys that share their keys.
 *
 * A send that fails is the caller's to report; the call it announced stays
 * stored and pending, and the sweep finds it.
 */
export interface JourneyLinkingService {
  eventsArrived(
    scope: {
      readonly orgId: string;
      readonly workspaceId: string;
    },
    hasPerformanceWork?: boolean,
  ): Promise<void>;
}
