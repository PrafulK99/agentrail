import { createTransport } from 'nodemailer';

import type { InvitationNotifier } from '../../ports/invitation-notifier.js';
import {
  LocalAuthMailUnavailableError,
  type LocalAuthMailer,
} from '../../ports/local-auth-mailer.js';

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  /** Absent for a server that takes no login, as Mailpit in development. */
  readonly auth?: { readonly user: string; readonly pass: string };
  /** The `From` header, as `Agentrail <no-reply@example.com>`. */
  readonly from: string;
  /** TLS from the first byte (port 465); otherwise STARTTLS when offered. */
  readonly secure: boolean;
  readonly timeoutMs: number;
}

/**
 * Core's outbound mail, over plain SMTP to whatever server the deployment
 * names (Mailpit in the development Compose file).
 *
 * Nothing here logs: the transport's own logger and debug output stay off,
 * because every message carries a one-time link. A failure becomes
 * `LocalAuthMailUnavailableError` with the error's code alone, never the
 * server's reply or the message.
 */
export function createSmtpSend(settings: SmtpSettings) {
  const transport = createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    ...(settings.auth ? { auth: { ...settings.auth } } : {}),
    connectionTimeout: settings.timeoutMs,
    greetingTimeout: settings.timeoutMs,
    socketTimeout: settings.timeoutMs,
    logger: false,
    debug: false,
  });

  return async (to: string, subject: string, text: string) => {
    try {
      await transport.sendMail({ from: settings.from, to, subject, text });
    } catch (error: unknown) {
      if (!(error instanceof Error)) throw error;
      const code =
        'code' in error && typeof error.code === 'string' ? error.code : null;
      // The cause stays off: nodemailer's errors can quote the server's
      // reply, which may echo the message.
      throw new LocalAuthMailUnavailableError(code);
    }
  };
}

export function createSmtpMailer(settings: SmtpSettings): LocalAuthMailer {
  const send = createSmtpSend(settings);
  return {
    sendEmailVerification: ({ to, verifyUrl }) =>
      send(
        to,
        'Verify your email for Agentrail',
        `Open this link to verify your email address:\n\n${verifyUrl}\n\nIf you did not sign up for Agentrail, ignore this email.\n`,
      ),
    sendPasswordReset: ({ to, resetUrl }) =>
      send(
        to,
        'Reset your Agentrail password',
        `Open this link to choose a new password:\n\n${resetUrl}\n\nIf you did not ask to reset your password, ignore this email.\n`,
      ),
    sendInvitation: (notification) =>
      send(
        notification.recipientEmail,
        `Join ${notification.organizationName} on Agentrail`,
        `${notification.inviterEmail} invited you to join ${notification.organizationName} on Agentrail.\n\nOpen this link to accept:\n\n${notification.acceptanceUrl}\n`,
      ),
  };
}

/** Invitations, sent through Core's mail where the directory is its own. */
export function createSmtpInvitationNotifier(
  mailer: LocalAuthMailer,
): InvitationNotifier {
  return {
    async notify(notification) {
      await mailer.sendInvitation(notification);
      return 'delivered';
    },
  };
}
