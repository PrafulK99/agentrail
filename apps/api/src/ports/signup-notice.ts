import { NonRetriableError } from 'inngest';

/**
 * Telling the team that a new person signed up: one message, to the place
 * the environment names. The message's wording belongs to the adapter.
 *
 * Retries belong to the job, so an adapter never retries: it turns every
 * failure into one of the errors below, and Inngest decides by class alone.
 * None of them carries the destination's address, which is its secret, or
 * the person's email.
 */

export interface SignupNotice {
  /** The new account's canonical email. */
  readonly email: string;
}

export interface SignupNoticeSender {
  send(notice: SignupNotice): Promise<void>;
}

interface SignupNoticeErrorOptions extends ErrorOptions {
  /** The destination's HTTP status, when it answered with one. */
  readonly status?: number;
  /**
   * The destination's own error code (`no_service`, `channel_is_archived`),
   * when it sent one: each (status, code) is its own Sentry issue.
   */
  readonly code?: string;
}

/**
 * The destination refused the message, or no longer exists: sending it again
 * cannot succeed, so the job stops at once.
 */
export class SignupNoticeRejectedError extends NonRetriableError {
  override readonly name = 'SignupNoticeRejectedError';
  readonly provider = 'slack';
  readonly status: number | null;
  readonly code: string | null;

  constructor(message: string, options?: SignupNoticeErrorOptions) {
    super(message, options);
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
  }
}

/** The destination was busy or down, or its answer never arrived: a later attempt may succeed. */
export class SignupNoticeUnavailableError extends Error {
  override readonly name = 'SignupNoticeUnavailableError';
  readonly provider = 'slack';
  readonly status: number | null;
  readonly code: string | null;

  constructor(message: string, options?: SignupNoticeErrorOptions) {
    super(message, options);
    this.status = options?.status ?? null;
    this.code = options?.code ?? null;
  }
}
