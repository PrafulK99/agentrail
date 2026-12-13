import type { Inngest } from 'inngest';

import type { AttemptReportedPublisher } from '../../modules/brand-vaults/attempts/index.js';

/**
 * Sent after the transaction that ended an attempt commits; a send that
 * fails reaches the caller rather than being swallowed.
 */
export function createAttemptReportedPublisher(
  inngest: Pick<Inngest, 'send'>,
): AttemptReportedPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
