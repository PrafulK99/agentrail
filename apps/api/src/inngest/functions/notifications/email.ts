import type { Inngest } from 'inngest';

import { EventContractError } from '../../event-contract-error.js';

import {
  EMAIL_REQUESTED,
  emailRequestedSchema,
} from '../../../modules/notifications/notification-events.js';
import {
  EmailSenderNotConfiguredError,
  type EmailSender,
} from '../../../ports/email-sender.js';

/**
 * Sends one requested email. Registered whether or not a provider key is
 * set: without one, the send fails naming the key and is reported, rather
 * than the event reaching nothing.
 *
 * A refusal and a missing key are `NonRetriableError`s, so Inngest stops at
 * once; anything else is retried. The final failure reaches Sentry through
 * the failed-job reporter, under its own class.
 */
export function createNotificationEmailFunction(
  inngest: Inngest,
  emailSender: EmailSender | undefined,
) {
  return inngest.createFunction(
    {
      id: 'notification-email',
      retries: 4,
      triggers: [{ event: EMAIL_REQUESTED }],
    },
    async ({ event, step }) => {
      const parsed = emailRequestedSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError('Notification email contract failed', {
          cause: parsed.error,
        });
      }
      const { type, to, data } = parsed.data;
      await step.run('send-email', async () => {
        if (!emailSender) {
          throw new EmailSenderNotConfiguredError(
            'Sending a notification email needs CUSTOMERIO_APP_API_KEY, which is not set: set it, then send the email again.',
          );
        }
        await emailSender.send({ template: type, to, data });
      });
    },
  );
}
