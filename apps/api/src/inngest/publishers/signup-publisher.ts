import type { Inngest } from 'inngest';

import type { SignupPublisher } from '../../modules/identity/signup-events.js';

/** Sent after the bootstrap's transaction commits; a send that fails throws to it. */
export function createInngestSignupPublisher(
  inngest: Pick<Inngest, 'send'>,
): SignupPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
  };
}
