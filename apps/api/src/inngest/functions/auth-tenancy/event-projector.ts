import { eventType, type Inngest } from 'inngest';

import {
  authEventReceivedDataSchema,
  authEventReceivedSchema,
} from '../../../modules/auth-events/schema.js';
import type { AuthEventService } from '../../../modules/auth-events/service.js';
import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { EventContractError } from '../../event-contract-error.js';

const authEventReceived = eventType('argus/auth.event.received', {
  schema: authEventReceivedDataSchema,
  version: '1',
});
const AUTH_EVENT_CONCURRENCY_KEY =
  "event.data.resourceType == 'user' ? 'user:' + event.data.externalResourceId : (event.data.resourceType == 'organization' ? 'org:' + event.data.externalResourceId : (has(event.data.externalOrgId) ? 'org:' + event.data.externalOrgId : 'resource:' + event.data.externalResourceId))";

export function createAuthEventProjector(
  inngest: Inngest,
  authEventService: Pick<AuthEventService, 'projectEvent'>,
) {
  return inngest.createFunction(
    {
      id: 'auth-event-projector',
      retries: 4,
      concurrency: { limit: 1, key: AUTH_EVENT_CONCURRENCY_KEY },
      triggers: [authEventReceived],
    },
    async ({ event, step }) => {
      const parsedResult = authEventReceivedSchema.safeParse({
        name: event.name,
        id: event.id,
        data: event.data,
      });
      if (!parsedResult.success) {
        throw new EventContractError('Invalid internal auth-event contract', {
          cause: parsedResult.error,
        });
      }
      return step.run('project-event', () =>
        withDatabaseErrorTranslation(() =>
          authEventService.projectEvent(parsedResult.data),
        ),
      );
    },
  );
}
