import type { NotificationService } from '../../modules/notifications/service.js';
import type { InvitationNotifier } from '../../ports/invitation-notifier.js';

/**
 * The invitation email, sent by the API through notifications, for an
 * environment where WorkOS's own invitation email is turned off
 * (`AUTH_EMAIL_SENDER=customerio`).
 *
 * `delivered` means the email request was accepted into the notification
 * pipeline. The API cannot know the email arrived; Customer.io's delivery log
 * does. A request that is refused throws, like every other send.
 */
export function createEmailInvitationNotifier(
  notifications: Pick<NotificationService, 'send'>,
): InvitationNotifier {
  return {
    async notify(notification) {
      await notifications.send({
        type: 'organization_invitation',
        to: notification.recipientEmail,
        data: {
          acceptance_url: notification.acceptanceUrl,
          organization_name: notification.organizationName,
          inviter_email: notification.inviterEmail,
        },
      });
      return 'delivered';
    },
  };
}
