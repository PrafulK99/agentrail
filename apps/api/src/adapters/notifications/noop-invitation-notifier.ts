import type { InvitationNotifier } from '../../ports/invitation-notifier.js';

export const noopInvitationNotifier: InvitationNotifier = {
  notify: () => Promise.resolve('suppressed'),
};
