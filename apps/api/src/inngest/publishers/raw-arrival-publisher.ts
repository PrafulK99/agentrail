import type { Inngest } from 'inngest';

import {
  JOURNEY_EVENTS_ARRIVED,
  type JourneyEventsArrived,
} from '../../modules/journey-linking/index.js';
import { PERFORMANCE_EVIDENCE_ARRIVED } from '../../modules/plugin-performance/index.js';

/** Inngest takes this many events in one send at most, comfortably. */
const EVENTS_PER_SEND = 200;

/**
 * Asks for each workspace a flush stored linkable work for to be linked,
 * and for its plugin performance to be projected where the flush wrote
 * facts: one event of each per workspace, sent in chunks.
 */
export function createRawArrivalPublisher(inngest: Pick<Inngest, 'send'>) {
  return {
    async arrived(
      arrivals: readonly {
        readonly orgId: string;
        readonly workspaceId: string;
        readonly performance: boolean;
      }[],
    ): Promise<void> {
      const events = arrivals.flatMap((arrival) => {
        const data: JourneyEventsArrived = {
          schemaVersion: 1,
          orgId: arrival.orgId,
          workspaceId: arrival.workspaceId,
        };
        return [
          { name: JOURNEY_EVENTS_ARRIVED, data },
          ...(arrival.performance
            ? [{ name: PERFORMANCE_EVIDENCE_ARRIVED, data }]
            : []),
        ];
      });
      for (let at = 0; at < events.length; at += EVENTS_PER_SEND) {
        // In order, each chunk one request.
        // eslint-disable-next-line no-await-in-loop
        await inngest.send(events.slice(at, at + EVENTS_PER_SEND));
      }
    },
  };
}

export type RawArrivalPublisher = ReturnType<typeof createRawArrivalPublisher>;
