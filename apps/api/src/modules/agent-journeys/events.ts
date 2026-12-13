import { z } from 'zod';

/**
 * Sent after the transaction that wrote a waiting journey commits: the
 * journey function starts its sandbox. A send that fails ends the journeys
 * it named failed, in the caller (decided 2026-10-12).
 */
export const AGENT_JOURNEY_WAITING = 'agent-journeys/journey.waiting';

export const agentJourneyWaitingSchema = z
  .object({
    schemaVersion: z.literal(1),
    journeyId: z.uuid(),
  })
  .strict();

export type AgentJourneyWaiting = z.infer<typeof agentJourneyWaitingSchema>;

/** One or many, sent together in one call. */
export interface AgentJourneyPublisher {
  publish(
    events: ReadonlyArray<{
      readonly name: typeof AGENT_JOURNEY_WAITING;
      readonly data: AgentJourneyWaiting;
    }>,
  ): Promise<void>;
}
