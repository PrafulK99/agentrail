import type { Inngest } from 'inngest';
import { PERFORMANCE_EVIDENCE_ARRIVED } from '../../modules/plugin-performance/index.js';

import {
  JOURNEY_EVENTS_ARRIVED,
  type JourneyEventsArrived,
  type JourneyLinkRequests,
} from '../../modules/journey-linking/index.js';

/** Asks for a workspace to be linked, after the call that stored its events commits. */
export function createJourneyLinkRequestPublisher(
  inngest: Pick<Inngest, 'send'>,
): JourneyLinkRequests {
  return {
    async eventsArrived(scope, hasPerformanceWork = false) {
      const data: JourneyEventsArrived = { schemaVersion: 1, ...scope };
      // Independent consumers. Neither projection waits for the other to finish;
      // each has its own durable work and recovery sweep if this send fails.
      await inngest.send([
        { name: JOURNEY_EVENTS_ARRIVED, data },
        ...(hasPerformanceWork
          ? [{ name: PERFORMANCE_EVIDENCE_ARRIVED, data }]
          : []),
      ]);
    },
  };
}
