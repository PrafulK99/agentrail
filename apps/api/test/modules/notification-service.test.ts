import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import type { NotificationPublisher } from '../../src/modules/notifications/notification-events.js';
import { createNotificationService } from '../../src/modules/notifications/service.js';
import { createNotificationPublisher } from '../../src/inngest/publishers/notification-publisher.js';

function recordingPublisher(): NotificationPublisher & {
  published: Parameters<NotificationPublisher['publish']>[0][];
} {
  const published: Parameters<NotificationPublisher['publish']>[0][] = [];
  return {
    published,
    publish: (event) => {
      published.push(event);
      return Promise.resolve();
    },
    publishMany: (events) => {
      published.push(...events);
      return Promise.resolve();
    },
  };
}

describe('notification service', () => {
  it('refuses data that does not match the type, before anything is sent', async () => {
    const publisher = recordingPublisher();

    await expect(
      createNotificationService({ publisher }).send({
        type: 'notification_check',
        to: 'person@example.test',
        data: { unexpected: true } as never,
      }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(publisher.published).toEqual([]);
  });
});

describe('telling many people one thing', () => {
  // Fails if someone publishes one request per person, or one unbounded
  // request: an organization's Admins would each cost a request.
  it('publishes the events in batches of at most 100', async () => {
    const sent: unknown[][] = [];
    const send = (payload: unknown) => {
      sent.push(Array.isArray(payload) ? payload : [payload]);
      return Promise.resolve({ ids: [] });
    };
    const publisher = createNotificationPublisher({ send });
    await createNotificationService({ publisher }).sendToEach({
      type: 'setup_finished',
      to: Array.from(
        { length: 250 },
        (_, i) => `admin${String(i)}@example.test`,
      ),
      data: { workspace_name: 'Ledgerline' },
    });
    expect(sent.map((batch) => batch.length)).toEqual([100, 100, 50]);
  });
});
