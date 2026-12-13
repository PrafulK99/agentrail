import type { DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type {
  InvitationNotificationOutcome,
  InvitationNotifier,
} from '../../ports/invitation-notifier.js';
import { findInvitationEmailContext } from './repository.js';

/**
 * Tells the recipient about an invitation that is now pending. Called after
 * the transaction that made it pending commits -- by the request that issued
 * or resent it, or by the recovery that finished one -- so the email never
 * names an invitation that was rolled back.
 */
export async function notifyInvitation(
  deps: { database: DatabaseExecutor; notifier: InvitationNotifier },
  input: {
    orgId: string;
    invitationId: string;
    recipientEmail: string;
    acceptanceUrl: string;
  },
): Promise<InvitationNotificationOutcome> {
  const emailContext = await findInvitationEmailContext(deps.database, {
    orgId: input.orgId,
    invitationId: input.invitationId,
  });
  // The invitation was made pending in this organization a moment ago, and
  // it always names who sent it.
  if (!emailContext) {
    throw new InvariantViolationError(
      `Invitation ${input.invitationId} has no organization or inviter to name in its email`,
    );
  }
  return deps.notifier.notify({
    recipientEmail: input.recipientEmail,
    acceptanceUrl: input.acceptanceUrl,
    organizationName: emailContext.organizationName,
    inviterEmail: emailContext.inviterEmail,
  });
}
