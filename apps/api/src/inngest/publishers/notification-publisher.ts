import type { Inngest } from 'inngest';

import {
  NOTIFICATION_SEND_BATCH,
  type NotificationPublisher,
} from '../../modules/notifications/notification-events.js';

/**
 * Sent after the caller's transaction commits. A send that fails throws to
 * the caller; nothing records the email, so swallowing it would lose it.
 */
export function createNotificationPublisher(
  inngest: Pick<Inngest, 'send'>,
): NotificationPublisher {
  return {
    async publish(event) {
      await inngest.send(event);
    },
    async publishMany(events) {
      for (
        let start = 0;
        start < events.length;
        start += NOTIFICATION_SEND_BATCH
      ) {
        // One batch after another: a failed one throws before the next.
        // eslint-disable-next-line no-await-in-loop
        await inngest.send([
          ...events.slice(start, start + NOTIFICATION_SEND_BATCH),
        ]);
      }
    },
  };
}
