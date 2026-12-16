import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { createNotificationFunctions } from '../../../../src/inngest/functions/index.js';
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
  it('delivers first alerts and daily summaries through SMTP without Customer.io', async () => {
    const sent: string[][] = [];
    const [fn] = createNotificationFunctions({
      inngest: inngest(),
      smtp: (to, subject, text) => {
        sent.push([to, subject, text]);
        return Promise.resolve();
      },
    });
    if (!fn) throw new Error('Notification email function missing');
    const id = '019a0000-0000-7000-8000-000000000001';
    const common = {
      workspace_name: 'Mailer',
      workspace_id: id,
      heading: 'Where agents stopped',
    };
    const deliver = async (type: string, data: object) => {
      const result = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            ...EVENT,
            data: { ...EVENT.data, type, data: { ...common, ...data } },
          },
        ],
      });
      expect(result.error).toBeUndefined();
    };
    await deliver('journey_alert_first', {
      subject: 'New stop',
      stops: [
        {
          stop_id: id,
          kind: 'outside',
          workflow_id: null,
          title: 'API unavailable',
          answer_text: null,
          first_seen: 'Today',
          stopped: 1,
          so_far_text: null,
          stopped_agents_text: 'Codex',
          finished_agents_text: null,
          proven: 1,
          inferred: 0,
          recent_journey: null,
          replay_text: 'Replay pending',
        },
      ],
    });
    await deliver('journey_alert_summary', {
      subject: 'Daily summary',
      window_text: 'Last 24 hours',
      jobs: [
        {
          workflow_id: id,
          title: 'Send email',
          headline: '2 agents stopped',
          counted: 3,
          stopped: 2,
          previous_stopped: 1,
          finished_text: null,
          lines: [],
        },
      ],
      outside: [
        {
          stop_id: id,
          surface: 'API',
          text: '404 on example.com',
          stopped: 1,
          previous_stopped: 0,
          agents_text: 'Codex',
          replay_text: null,
        },
      ],
    });
    expect(sent).toEqual([
      [
        EVENT.data.to,
        'New stop',
        expect.stringMatching(
          /Mailer[\s\S]*API unavailable[\s\S]*Replay pending/u,
        ),
      ],
      [
        EVENT.data.to,
        'Daily summary',
        expect.stringMatching(
          /Last 24 hours[\s\S]*Send email[\s\S]*2 agents stopped[\s\S]*404 on example.com/u,
        ),
      ],
    ]);
  });

  it.each(['journey_alert_first', 'journey_alert_summary'])(
    'rejects malformed %s data before attempting delivery',
    async (type) => {
      const sender = senderThatAnswers(() => Promise.resolve());
      const result = await new InngestTestEngine({
        function: createNotificationEmailFunction(inngest(), sender),
      }).execute({ events: [{ ...EVENT, data: { ...EVENT.data, type } }] });
      expect(result.error).toMatchObject({ name: 'EventContractError' });
      expect(sender.sent).toEqual([]);
    },
  );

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
