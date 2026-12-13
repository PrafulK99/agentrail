import type { Inngest } from 'inngest';

import type { AgentJourneyPublisher } from '../../modules/agent-journeys/index.js';

/**
 * Sent after the transaction that wrote waiting journeys commits; a send that
 * fails ends them failed in the caller and reaches it, rather than being
 * swallowed.
 */
export function createAgentJourneyPublisher(
  inngest: Pick<Inngest, 'send'>,
): AgentJourneyPublisher {
  return {
    async publish(events) {
      await inngest.send([...events]);
    },
  };
}
