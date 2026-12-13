import { z } from 'zod';

import {
  AUTH_EMAIL_EVENT_TYPES,
  type VerifiedAuthEmailEvent,
} from '../../ports/auth-email.js';

/**
 * The event that emails one code or link WorkOS issued. It names the WorkOS
 * object and never carries the code or link, so neither is kept in
 * Inngest's event history. Strict and versioned, checked with `safeParse`
 * by the function that reads it.
 */
export const AUTH_EMAIL_ISSUED = 'auth-emails/email.issued';

export const authEmailIssuedSchema = z
  .object({
    schemaVersion: z.literal(1),
    eventType: z.enum(AUTH_EMAIL_EVENT_TYPES),
    issuedId: z.string().min(1),
    externalEventId: z.string().min(1),
  })
  .strict();

export type AuthEmailIssued = z.infer<typeof authEmailIssuedSchema>;

export interface AuthEmailIssuedEvent {
  readonly name: typeof AUTH_EMAIL_ISSUED;
  readonly id: string;
  readonly data: AuthEmailIssued;
}

/**
 * Keyed by WorkOS's event id: Inngest drops a second event with the same id,
 * so a webhook WorkOS sends again, after an answer it did not get, emails no
 * second copy.
 */
export function authEmailIssuedEvent(
  event: VerifiedAuthEmailEvent,
): AuthEmailIssuedEvent {
  return {
    name: AUTH_EMAIL_ISSUED,
    id: `auth-email:${event.externalEventId}`,
    data: {
      schemaVersion: 1,
      eventType: event.eventType,
      issuedId: event.issuedId,
      externalEventId: event.externalEventId,
    },
  };
}

export interface AuthEmailPublisher {
  /** `acceptedEventId` is null when Inngest accepted nothing. */
  publish(
    event: AuthEmailIssuedEvent,
  ): Promise<{ acceptedEventId: string | null }>;
}
