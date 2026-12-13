import { z } from 'zod';

import { NOTIFICATION_TYPES } from './catalog.js';

/**
 * The event that sends one email. Strict, versioned, and checked with
 * `safeParse` by the function that reads it, as judging's are.
 */
export const EMAIL_REQUESTED = 'notifications/email.requested';

export const emailRequestedSchema = z
  .object({
    schemaVersion: z.literal(1),
    type: z.enum(NOTIFICATION_TYPES),
    to: z.email(),
    data: z.record(z.string(), z.unknown()),
  })
  .strict();

export type EmailRequested = z.infer<typeof emailRequestedSchema>;

export interface NotificationPublisher {
  publish(event: {
    name: typeof EMAIL_REQUESTED;
    data: EmailRequested;
  }): Promise<void>;
  /**
   * Many at once: one request per `NOTIFICATION_SEND_BATCH` events, so
   * telling many people one thing never opens a request per person.
   */
  publishMany(
    events: readonly {
      name: typeof EMAIL_REQUESTED;
      data: EmailRequested;
    }[],
  ): Promise<void>;
}

/** The most events one publish request carries. */
export const NOTIFICATION_SEND_BATCH = 100;
