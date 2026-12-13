/**
 * The codes and links WorkOS issues for a person to sign in, verify their
 * address or reset their password, wherever the person asked for one: the
 * web app, or WorkOS's own sign-in page, which an MCP host or the CLI opens.
 * Where the API emails them (`AUTH_EMAIL_SENDER=customerio`), WorkOS's own
 * emails are off and WorkOS announces each one by these webhook events; the
 * code or link itself is never in the event and is read from WorkOS when it
 * is sent.
 */
export const AUTH_EMAIL_EVENT_TYPES = [
  'magic_auth.created',
  'email_verification.created',
  'password_reset.created',
] as const;

export type AuthEmailEventType = (typeof AUTH_EMAIL_EVENT_TYPES)[number];

export function isAuthEmailEventType(
  eventType: string,
): eventType is AuthEmailEventType {
  return (AUTH_EMAIL_EVENT_TYPES as readonly string[]).includes(eventType);
}

/** A signed WorkOS event announcing one code or link. */
export interface VerifiedAuthEmailEvent {
  readonly externalEventId: string;
  readonly eventType: AuthEmailEventType;
  /** The id of the WorkOS object that holds the code or link. */
  readonly issuedId: string;
  readonly createdAt: Date;
}

export function isVerifiedAuthEmailEvent(
  event: object,
): event is VerifiedAuthEmailEvent {
  return 'issuedId' in event;
}

/** What one email carries, read from WorkOS at the moment it is sent. */
export type IssuedAuthEmail =
  | {
      readonly kind: 'sign_in_code' | 'email_verification';
      readonly email: string;
      readonly code: string;
      readonly expiresAt: Date;
    }
  | {
      readonly kind: 'password_reset';
      readonly email: string;
      readonly resetUrl: string;
      readonly expiresAt: Date;
    };

export interface IssuedAuthEmailReader {
  readIssuedAuthEmail(
    issued: Pick<VerifiedAuthEmailEvent, 'eventType' | 'issuedId'>,
  ): Promise<IssuedAuthEmail>;
}
