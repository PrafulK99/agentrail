import {
  notificationCatalog,
  type NotificationData,
  type NotificationType,
} from './catalog.js';
import {
  EMAIL_REQUESTED,
  type NotificationPublisher,
} from './notification-events.js';

/**
 * The one way Argus asks to tell a person something. A caller names the type,
 * the recipient's address and the type's data, never a provider, channel or
 * template, and calls after its own transaction commits: the publish is an
 * Inngest send. Data that does not match the type's catalog entry is the
 * caller's bug and throws here, before anything is sent.
 */
export interface NotificationService {
  send<Type extends NotificationType>(notification: {
    type: Type;
    to: string;
    data: NotificationData<Type>;
  }): Promise<void>;
  /** The same notification to each of these people, published in batches. */
  sendToEach<Type extends NotificationType>(notification: {
    type: Type;
    to: readonly string[];
    data: NotificationData<Type>;
  }): Promise<void>;
}

export function createNotificationService(dependencies: {
  publisher: NotificationPublisher;
}): NotificationService {
  return {
    async sendToEach({ type, to, data }) {
      const definition = notificationCatalog[type];
      const checked = definition.data.parse(data);
      if (!definition.channels.includes('email') || to.length === 0) return;
      await dependencies.publisher.publishMany(
        to.map((address) => ({
          name: EMAIL_REQUESTED,
          data: { schemaVersion: 1, type, to: address, data: checked },
        })),
      );
    },
    async send({ type, to, data }) {
      const definition = notificationCatalog[type];
      const checked = definition.data.parse(data);
      if (definition.channels.includes('email')) {
        await dependencies.publisher.publish({
          name: EMAIL_REQUESTED,
          data: { schemaVersion: 1, type, to, data: checked },
        });
      }
    },
  };
}
