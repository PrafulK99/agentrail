import { NonRetriableError } from 'inngest';

/**
 * Sending one templated email. The template is written in the provider and
 * found by `template`; code holds no subject, body or sender.
 *
 * Retries belong to the notification job, so an adapter never retries: it
 * turns every failure into one of the errors below, and Inngest decides by
 * class alone: the two that extend `NonRetriableError` stop the job at once. None of them carries the provider's response body or the
 * recipient's address.
 */

export interface Email {
  /** The provider's name for the template: the notification type. */
  readonly template: string;
  readonly to: string;
  readonly data: Readonly<Record<string, unknown>>;
  /**
   * The email carries a sign-in code, a verification code or a reset link:
   * the provider keeps no copy of its body, rewrites no link to track it,
   * and sends it to a person who unsubscribed from everything else.
   */
  readonly sensitive?: true;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

interface EmailSendOptions extends ErrorOptions {
  /** The provider's HTTP status, when it answered with one. */
  readonly status?: number;
}

/**
 * The provider refused this email: sending it again cannot succeed, so the
 * job stops at once.
 */
export class EmailRejectedError extends NonRetriableError {
  override readonly name = 'EmailRejectedError';
  readonly provider = 'customer.io';
  readonly status: number | null;

  constructor(message: string, options?: EmailSendOptions) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The provider was busy or down, or its answer never arrived: a later attempt may succeed. */
export class EmailProviderUnavailableError extends Error {
  override readonly name = 'EmailProviderUnavailableError';
  readonly provider = 'customer.io';
  readonly status: number | null;

  constructor(message: string, options?: EmailSendOptions) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** No provider key is set, so there is nothing to send with until one is. */
export class EmailSenderNotConfiguredError extends NonRetriableError {
  override readonly name = 'EmailSenderNotConfiguredError';
}
