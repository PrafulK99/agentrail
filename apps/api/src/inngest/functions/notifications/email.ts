import type { Inngest } from 'inngest';
import { ZodError } from 'zod';

import { notificationCatalog } from '../../../modules/notifications/catalog.js';
import { EventContractError } from '../../event-contract-error.js';

import {
  EMAIL_REQUESTED,
  emailRequestedSchema,
} from '../../../modules/notifications/notification-events.js';
import {
  EmailSenderNotConfiguredError,
  type EmailSender,
} from '../../../ports/email-sender.js';

export type SmtpSend = (
  to: string,
  subject: string,
  text: string,
) => Promise<void>;

function lines(...values: (string | null | undefined)[]) {
  return values.filter(Boolean).join('\n');
}

/** Only the journey templates are delivered by Core's SMTP relay. */
function journeyMail(type: string, data: Record<string, unknown>) {
  if (type === 'journey_alert_first') {
    const alert = notificationCatalog.journey_alert_first.data.parse(data);
    const stops = alert.stops.map((stop) =>
      lines(
        stop.title,
        stop.answer_text,
        stop.so_far_text,
        stop.stopped_agents_text,
        stop.finished_agents_text,
        ...(stop.recent_journey?.steps.map((step) => step.text) ?? []),
        stop.replay_text,
      ),
    );
    return {
      subject: alert.subject,
      text: [alert.workspace_name, alert.heading, ...stops].join('\n\n'),
    };
  }
  if (type === 'journey_alert_summary') {
    const summary = notificationCatalog.journey_alert_summary.data.parse(data);
    const jobs = summary.jobs.map((job) =>
      lines(
        job.title,
        job.headline,
        job.finished_text,
        ...job.lines.map((line) =>
          lines(line.text, line.agents_text, line.replay_text),
        ),
      ),
    );
    const outside = summary.outside.map((stop) =>
      lines(stop.surface, stop.text, stop.agents_text, stop.replay_text),
    );
    return {
      subject: summary.subject,
      text: [
        summary.workspace_name,
        summary.heading,
        summary.window_text,
        ...jobs,
        ...outside,
      ].join('\n\n'),
    };
  }
  return undefined;
}

/**
 * Sends through the configured provider. Without it, Core can deliver
 * journey alerts and summaries through SMTP. Other templates need the provider.
 * Invalid payloads, refusals and missing configuration stop without retries.
 * Transient delivery failures are retried and final failures reach Sentry.
 */
export function createNotificationEmailFunction(
  inngest: Inngest,
  emailSender: EmailSender | undefined,
  smtp?: SmtpSend,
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
      let mail;
      try {
        mail = journeyMail(type, data);
      } catch (error) {
        if (!(error instanceof ZodError)) throw error;
        throw new EventContractError('Notification email contract failed', {
          cause: error,
        });
      }
      await step.run('send-email', async () => {
        if (!emailSender) {
          if (mail && smtp) return smtp(to, mail.subject, mail.text);
          if (mail)
            throw new EmailSenderNotConfiguredError(
              'Journey emails need SMTP_HOST and SMTP_FROM or CUSTOMERIO_APP_API_KEY.',
            );
          throw new EmailSenderNotConfiguredError(
            'Sending a notification email needs CUSTOMERIO_APP_API_KEY, which is not set: set it, then send the email again.',
          );
        }
        await emailSender.send({ template: type, to, data });
      });
    },
  );
}
