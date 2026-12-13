import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createNotificationEmailFunction } from '../../../../src/inngest/functions/notifications/email.js';
import {
  EmailProviderUnavailableError,
  EmailRejectedError,
  type Email,
  type EmailSender,
} from '../../../../src/ports/email-sender.js';

const EVENT = {
  name: 'notifications/email.requested',
  data: {
    schemaVersion: 1 as const,
    type: 'notification_check',
    to: 'person@example.test',
    data: {},
  },
};

const inngest = () =>
  new Inngest({
    id: 'notification-email-test',
    logger: pino({ enabled: false }),
  });

function senderThatAnswers(answer: () => Promise<void>): EmailSender & {
  sent: Email[];
} {
  const sent: Email[] = [];
  return {
    sent,
    send: (email) => {
      sent.push(email);
      return answer();
    },
  };
}

const run = (emailSender: EmailSender | undefined) =>
  new InngestTestEngine({
    function: createNotificationEmailFunction(inngest(), emailSender),
  }).execute({ events: [EVENT] });

describe('notification email function', () => {
  it('sends the requested type as the template, to the requested address', async () => {
    const sender = senderThatAnswers(() => Promise.resolve());

    const result = await run(sender);

    expect(result.error).toBeUndefined();
    expect(sender.sent).toEqual([
      { template: 'notification_check', to: 'person@example.test', data: {} },
    ]);
  });

  it.each([
    [
      'a refused email stops without a retry',
      () =>
        Promise.reject(
          new EmailRejectedError('Customer.io answered HTTP 404', {
            status: 404,
          }),
        ),
      'EmailRejectedError',
    ],
    [
      'an unavailable provider is left for Inngest to retry',
      () =>
        Promise.reject(
          new EmailProviderUnavailableError('Customer.io answered HTTP 503', {
            status: 503,
          }),
        ),
      'EmailProviderUnavailableError',
    ],
  ])('%s', async (_case, answer, expected) => {
    const result = await run(senderThatAnswers(answer));

    expect(result.error).toMatchObject({ name: expected });
  });

  it('stops without a retry when no key is set, naming the key', async () => {
    const result = await run(undefined);

    expect(result.error).toMatchObject({
      name: 'EmailSenderNotConfiguredError',
      message:
        'Sending a notification email needs CUSTOMERIO_APP_API_KEY, which is not set: set it, then send the email again.',
    });
  });
});
