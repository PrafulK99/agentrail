export interface ApplicationErrorOptions {
  cause?: unknown;
}

/**
 * A deliberate answer to the client: the status and public code it receives,
 * and the message it reads. Only a refusal the client is meant to get is one.
 * A failure of our own (a broken invariant, a rejected query, startup, a job)
 * is a named class with no status, which the error handler answers as an
 * internal error.
 *
 * The message is written where the problem is found, for the person who
 * reads it: what happened and what to do next, in the words on screen. It is
 * sent to the client and written to the logs as it is, so it never repeats
 * what the client typed. (error-handling.md, "Writing a message".)
 */
export abstract class ApplicationError extends Error {
  abstract readonly code: string;
  abstract readonly statusCode: number;

  protected constructor(
    message: string,
    options: ApplicationErrorOptions = {},
  ) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
  }
}

export abstract class ThirdPartyError extends ApplicationError {}

export class ValidationError extends ApplicationError {
  readonly code = 'VALIDATION_ERROR';
  readonly statusCode = 400;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

export class AuthenticationError extends ApplicationError {
  readonly code = 'AUTHENTICATION_REQUIRED';
  readonly statusCode = 401;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

/**
 * A token the identity provider signed, from an accepted issuer, that the
 * claim rules refuse: its shape, issuer, audience or client is not one this
 * deployment accepts. Unlike a missing, expired or badly signed token, it
 * means the provider's tokens changed or a setting is wrong, so every caller
 * of that kind is refused.
 */
export class TokenClaimsRefusedError extends AuthenticationError {
  /** Which claim rule refused it, for the logs; the client is told only to sign in again. */
  readonly reason: string;

  constructor(reason: string) {
    super('Your sign-in could not be verified. Sign in again.');
    this.reason = reason;
  }
}

export class AuthorizationError extends ApplicationError {
  readonly code = 'FORBIDDEN';
  readonly statusCode = 403;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

export class NotFoundError extends ApplicationError {
  readonly code = 'NOT_FOUND';
  readonly statusCode = 404;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

/**
 * A record the caller cannot see. "Does not exist" and "not yours" are one
 * answer, deliberately: a 404 that told them apart would say whether an id is
 * real in a tenant the caller cannot see.
 */
export function recordNotFound(record: string): NotFoundError {
  return new NotFoundError(
    `This ${record} does not exist or you do not have access to it.`,
  );
}

export class ConflictError extends ApplicationError {
  readonly code = 'CONFLICT';
  readonly statusCode = 409;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

export class RequestTimeoutError extends ApplicationError {
  readonly code = 'REQUEST_TIMEOUT';
  readonly statusCode = 503;
  constructor(options?: ApplicationErrorOptions) {
    super('This took too long to answer. Try again in a moment.', options);
  }
}

export class RateLimitedError extends ApplicationError {
  readonly code = 'RATE_LIMITED';
  readonly statusCode = 429;
  constructor() {
    super('Too many requests in a short time. Wait a moment and try again.');
  }
}

export class PayloadTooLargeError extends ApplicationError {
  readonly code = 'PAYLOAD_TOO_LARGE';
  readonly statusCode = 413;
  constructor(options?: ApplicationErrorOptions) {
    super('This request is too large. Send less in one request.', options);
  }
}

export class RetryableThirdPartyError extends ThirdPartyError {
  readonly code = 'UPSTREAM_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

export class AgentCredentialValidationUnavailableError extends ThirdPartyError {
  readonly code = 'AGENT_CREDENTIAL_VALIDATION_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(options?: ApplicationErrorOptions) {
    super(
      'Agent sign-in cannot be checked right now. Try again in a moment.',
      options,
    );
  }
}

/**
 * Automatic setup needs a provider, and a provider needs a key. Absence is a
 * configuration gap rather than a failed run, so the flow refuses to start
 * instead of parking a workspace on a stage nothing will ever pick up. The
 * message does not name a provider.
 */
export class SetupProviderUnavailableError extends ThirdPartyError {
  readonly code = 'SETUP_PROVIDER_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(options?: ApplicationErrorOptions) {
    super(
      'Automatic setup is not available right now. Try again later.',
      options,
    );
  }
}

/**
 * The run's persona needs Workers AI, and Workers AI needs keys. Their absence
 * is this deployment's configuration gap, not a provider refusing the call.
 */
export class SimulationPersonaUnavailableError extends ThirdPartyError {
  readonly code = 'SIMULATION_PERSONA_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

export class TerminalThirdPartyError extends ThirdPartyError {
  readonly code = 'UPSTREAM_REJECTED';
  readonly statusCode = 502;
  constructor(message: string, options?: ApplicationErrorOptions) {
    super(message, options);
  }
}

/**
 * The answer the error handler gives for any failure that is not a deliberate
 * answer to the client. Every one reads the same: what failed stays in the
 * logs and Sentry, found by the request id the answer carries. Code never
 * throws it: our own failures throw a named class with no status
 * (argus/no-plain-error enforces both).
 */
export class InternalError extends ApplicationError {
  readonly code = 'INTERNAL_ERROR';
  readonly statusCode = 500;
  constructor() {
    super('Something went wrong on our side. Try again in a moment.');
  }
}
