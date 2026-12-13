import type { DatabaseExecutor } from '@agentrail/db';

import {
  findInvitationSuccessorForRecovery,
  lockUserRecoveryResource,
} from './recovery-repository.js';
import { lockInvitation } from '../invitations/repository.js';
import { lockMembership } from '../memberships/repository.js';
import { lockOrganization } from '../organizations/repository.js';
import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  canFinalizeRecovery,
  type InvitationFinalizationAction,
  type InvitationFinalizationFacts,
  type MembershipFinalizationAction,
  type OrganizationFinalizationAction,
  type OrganizationFinalizationFacts,
  type RecoveryFinalizationSnapshot,
} from './recovery-finalization-policy.js';

/** Narrows a locked invitation row to the facts the finalization policy reads. */
function toInvitationFacts(
  invitation:
    | {
        id: string;
        status: string;
        external_auth_id: string | null;
        expires_at: Date | null;
        supersedes_invitation_id: string | null;
        email: string;
        role: string | null;
      }
    | undefined
    | null,
): InvitationFinalizationFacts | null {
  if (!invitation) return null;
  return {
    id: invitation.id,
    status: invitation.status,
    externalAuthId: invitation.external_auth_id,
    expiresAt: invitation.expires_at,
    supersedesInvitationId: invitation.supersedes_invitation_id,
    email: invitation.email,
    role: invitation.role,
  };
}

/**
 * Locks the rows a finalization decision depends on, then hands the facts to
 * the pure policy. Locking, lock ordering, and successor lookup stay here;
 * the decision itself is in `recovery-finalization-policy.ts`.
 *
 * A row is loaded only where the original code would have loaded it: a
 * snapshot whose resource is `null` either had no row or was never reached
 * because an earlier guard already ruled the operation out, and the policy
 * refuses both.
 */
export async function lockAndValidateFinalizationResource(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
): Promise<boolean> {
  return canFinalizeRecovery(
    await loadFinalizationSnapshot(executor, operation),
  );
}

/**
 * Exhaustive over `AuthSyncAction`: adding an action without a snapshot
 * loader is a compile error here, not an operation that silently refuses to
 * finalize.
 */
async function loadFinalizationSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
): Promise<RecoveryFinalizationSnapshot> {
  switch (operation.action) {
    case 'user_disable':
      return await loadUserDisableSnapshot(executor, operation);
    case 'organization_setup':
    case 'organization_rename':
      return await loadOrganizationSnapshot(
        executor,
        operation,
        operation.action,
      );
    case 'membership_activate':
    case 'membership_promote':
    case 'membership_demote':
    case 'membership_deactivate':
      return await loadMembershipSnapshot(
        executor,
        operation,
        operation.action,
      );
    case 'invitation_resend':
      return await loadInvitationResendSnapshot(executor, operation);
    case 'invitation_issue':
    case 'invitation_accept':
    case 'invitation_decline':
    case 'invitation_revoke':
      return await loadInvitationSnapshot(
        executor,
        operation,
        operation.action,
      );
  }
}

async function loadUserDisableSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
): Promise<RecoveryFinalizationSnapshot> {
  const eligible =
    operation.orgId === null &&
    operation.resourceType === 'user' &&
    operation.attribution.caller.type === 'support';
  const user = eligible
    ? await lockUserRecoveryResource(executor, operation.resourceId)
    : null;
  return {
    kind: 'user_disable',
    orgId: operation.orgId,
    resourceType: operation.resourceType,
    initiatorType: operation.attribution.caller.type,
    user: user ? { status: user.status } : null,
  };
}

async function loadOrganizationFacts(
  executor: DatabaseExecutor,
  orgId: string | null,
): Promise<OrganizationFinalizationFacts | null> {
  if (orgId === null) return null;
  const organization = await lockOrganization(executor, orgId);
  return organization
    ? {
        status: organization.status,
        externalAuthId: organization.external_auth_id,
      }
    : null;
}

async function loadOrganizationSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
  action: OrganizationFinalizationAction,
): Promise<RecoveryFinalizationSnapshot> {
  return {
    kind: 'organization',
    action,
    resourceType: operation.resourceType,
    resourceIsTheOrganization: operation.resourceId === operation.orgId,
    organization: await loadOrganizationFacts(executor, operation.orgId),
  };
}

async function loadMembershipSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
  action: MembershipFinalizationAction,
): Promise<RecoveryFinalizationSnapshot> {
  const orgId = operation.orgId;
  const organization = await loadOrganizationFacts(executor, orgId);
  const reachable =
    orgId !== null &&
    organization !== null &&
    organization.externalAuthId !== null &&
    operation.resourceType === 'membership';
  const membership = reachable
    ? await lockMembership(executor, {
        orgId,
        membershipId: operation.resourceId,
      })
    : null;
  return {
    kind: 'membership',
    action,
    resourceType: operation.resourceType,
    organization,
    membership: membership
      ? {
          status: membership.status,
          role: membership.role,
          externalAuthId: membership.external_auth_id,
        }
      : null,
  };
}

/**
 * Every invitation action requires an active, provisioned organization before
 * any invitation row is touched.
 */
async function loadInvitationOrganization(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
): Promise<{
  readonly organization: OrganizationFinalizationFacts | null;
  readonly orgId: string | null;
  readonly reachable: boolean;
}> {
  const orgId = operation.orgId;
  const organization = await loadOrganizationFacts(executor, orgId);
  return {
    organization,
    orgId,
    reachable:
      orgId !== null &&
      organization !== null &&
      operation.resourceType === 'invitation' &&
      organization.status === 'active' &&
      organization.externalAuthId !== null,
  };
}

async function loadInvitationSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
  action: InvitationFinalizationAction,
): Promise<RecoveryFinalizationSnapshot> {
  const { organization, orgId, reachable } = await loadInvitationOrganization(
    executor,
    operation,
  );
  const invitation =
    reachable && orgId !== null
      ? await lockInvitation(executor, {
          orgId,
          invitationId: operation.resourceId,
        })
      : null;
  return {
    kind: 'invitation',
    action,
    resourceType: operation.resourceType,
    organization,
    invitation: toInvitationFacts(invitation),
  };
}

async function loadInvitationResendSnapshot(
  executor: DatabaseExecutor,
  operation: AuthSyncOperation,
): Promise<RecoveryFinalizationSnapshot> {
  const { organization, orgId, reachable } = await loadInvitationOrganization(
    executor,
    operation,
  );
  const empty = {
    kind: 'invitation_resend',
    resourceType: operation.resourceType,
    organization,
    predecessor: null,
    successor: null,
  } as const;
  if (!reachable || orgId === null) return empty;

  const successorReference = await findInvitationSuccessorForRecovery(
    executor,
    { orgId, predecessorId: operation.resourceId },
  );
  if (!successorReference) return empty;

  // Locked in sorted id order so two concurrent resends of the same pair
  // cannot deadlock against each other.
  const locked: NonNullable<Awaited<ReturnType<typeof lockInvitation>>>[] = [];
  for (const invitationId of [
    operation.resourceId,
    successorReference.id,
  ].sort()) {
    const invitation = await lockInvitation(executor, {
      orgId,
      invitationId,
    });
    if (!invitation) break;
    locked.push(invitation);
  }
  const find = (id: string) =>
    locked.find((invitation) => invitation.id === id);
  return {
    kind: 'invitation_resend',
    resourceType: operation.resourceType,
    organization,
    predecessor: toInvitationFacts(find(operation.resourceId)),
    successor: toInvitationFacts(find(successorReference.id)),
  };
}
