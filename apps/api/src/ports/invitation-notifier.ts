export const INVITATION_NOTIFICATION_OUTCOMES = [
  'delivered',
  'suppressed',
] as const;

export type InvitationNotificationOutcome =
  (typeof INVITATION_NOTIFICATION_OUTCOMES)[number];

export interface InvitationNotification {
  readonly recipientEmail: string;
  readonly acceptanceUrl: string;
  /** The organization the recipient is invited to join. */
  readonly organizationName: string;
  /** Who sent the invitation: the email of the person who issued or resent it. */
  readonly inviterEmail: string;
}

export interface InvitationNotifier {
  notify(
    notification: InvitationNotification,
  ): Promise<InvitationNotificationOutcome>;
}
