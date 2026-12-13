import { NonRetriableError, type Inngest } from 'inngest';

import { EventContractError } from '../../event-contract-error.js';

import {
  AUTH_EMAIL_ISSUED,
  authEmailIssuedSchema,
} from '../../../modules/auth-emails/auth-email-events.js';
import type { AuthEmailService } from '../../../modules/auth-emails/service.js';
import { EmailSenderNotConfiguredError } from '../../../ports/email-sender.js';

/** The code or link expired before it went out: the person never got it. */
export class AuthEmailExpiredError extends NonRetriableError {
  override readonly name = 'AuthEmailExpiredError';
}

/**
 * Emails one code or link WorkOS issued. Registered wherever the API sends
 * them (`AUTH_EMAIL_SENDER=customerio`); without a Customer.io key the send
 * fails naming the key and is reported, rather than the event reaching
 * nothing.
 *
 * The step returns nothing, so the code is never kept in the run's history.
 * A refusal, a missing key and an expired code stop at once; anything else
 * is retried while the code is still worth sending. The final failure
 * reaches Sentry through the failed-job reporter, under its own class.
 */
export function createAuthEmailFunction(
  inngest: Inngest,
  authEmails: AuthEmailService | undefined,
) {
  return inngest.createFunction(
    {
      id: 'auth-email',
      retries: 3,
      triggers: [{ event: AUTH_EMAIL_ISSUED }],
    },
    async ({ event, step }) => {
      const parsed = authEmailIssuedSchema.safeParse(event.data);
      if (!parsed.success) {
        throw new EventContractError('Auth email contract failed', {
          cause: parsed.error,
        });
      }
      const { eventType, issuedId } = parsed.data;
      await step.run('send-auth-email', async () => {
        if (!authEmails) {
          throw new EmailSenderNotConfiguredError(
            'Emailing a code or link WorkOS issued needs CUSTOMERIO_APP_API_KEY, which is not set: set it, then the person asks for a new one.',
          );
        }
        const sent = await authEmails.send({ eventType, issuedId });
        if (sent.kind === 'expired') {
          throw new AuthEmailExpiredError(
            `The ${eventType} code or link expired before it could be emailed: the person has to ask for a new one.`,
          );
        }
      });
    },
  );
}
