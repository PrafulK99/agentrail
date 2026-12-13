import type { Inngest } from 'inngest';

import type { AuthEmailPublisher } from '../../modules/auth-emails/auth-email-events.js';

export function createInngestAuthEmailPublisher(
  inngest: Pick<Inngest, 'send'>,
): AuthEmailPublisher {
  return {
    async publish(event) {
      const response = await inngest.send(event);
      return { acceptedEventId: response.ids[0] ?? null };
    },
  };
}
