import type { Inngest } from 'inngest';

import type {
  AuthEventPublisher,
  AuthEventReceived,
} from '../../modules/auth-events/service.js';

export function createInngestAuthEventPublisher(
  inngest: Pick<Inngest, 'send'>,
): AuthEventPublisher {
  return {
    async publish(event: AuthEventReceived) {
      const response = await inngest.send(event);
      return { acceptedEventId: response.ids[0] ?? null };
    },
  };
}
