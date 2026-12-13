import type { InvitationNotification } from './invitation-notifier.js';

/**
 * The emails Core's own sign-in sends. Each carries a one-time link, so an
 * adapter never logs a message body, a link or a token, and the errors it
 * throws carry none of them.
 */
export interface LocalAuthMailer {
  sendEmailVerification(input: {
    readonly to: string;
    readonly verifyUrl: string;
  }): Promise<void>;
  sendPasswordReset(input: {
    readonly to: string;
    readonly resetUrl: string;
  }): Promise<void>;
  sendInvitation(notification: InvitationNotification): Promise<void>;
}

/** The mail server refused or never answered; the message was not sent. */
export class LocalAuthMailUnavailableError extends Error {
  override readonly name = 'LocalAuthMailUnavailableError';
  /** The SMTP or Node error code, never the server's text. */
  readonly code: string | null;
  constructor(code: string | null, options?: ErrorOptions) {
    super(`Sending a sign-in email failed${code ? ` (${code})` : ''}`, options);
    this.code = code;
  }
}
