import type { Inngest } from 'inngest';

import type { GettingInRequestedPublisher } from '../../modules/brand-vaults/attempts/attempt-events.js';
import type { AttemptsRequestedPublisher } from '../../modules/brand-vaults/attempts/discovery-events.js';

/**
 * Sends `getting-in.requested` after the sender's transaction commits. An
 * event that carries an id (website entry's) is deduplicated by Inngest for
 * 24 hours. A send that fails reaches the caller rather than being swallowed.
 */
export function createGettingInRequestedPublisher(
  inngest: Pick<Inngest, 'send'>,
): GettingInRequestedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}

/** Sends `attempts.requested` after the sender's transaction commits. */
export function createAttemptsRequestedPublisher(
  inngest: Pick<Inngest, 'send'>,
): AttemptsRequestedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
