import type { AuthSyncAction, AuthSyncResource } from '@agentrail/contracts';

import type { AuthSyncOperationAttribution } from './operation-lifecycle.js';

/**
 * Whether a recovery operation may be finalized, decided over rows the caller
 * has already locked.
 *
 * The service shell owns locking, ordering, and successor lookup; everything
 * here is a pure predicate over facts. Action names are extracted from
 * `AuthSyncAction` rather than restated, so renaming one breaks this file
 * instead of silently splitting into a second vocabulary.
 */

export type OrganizationFinalizationAction = Extract<
  AuthSyncAction,
  'organization_setup' | 'organization_rename'
>;

export type MembershipFinalizationAction = Extract<
  AuthSyncAction,
  | 'membership_activate'
  | 'membership_promote'
  | 'membership_demote'
  | 'membership_deactivate'
>;

export type InvitationFinalizationAction = Extract<
  AuthSyncAction,
  | 'invitation_issue'
  | 'invitation_accept'
  | 'invitation_decline'
  | 'invitation_revoke'
>;

export interface OrganizationFinalizationFacts {
  readonly status: string;
  readonly externalAuthId: string | null;
}

export interface MembershipFinalizationFacts {
  readonly status: string;
  readonly role: string;
  readonly externalAuthId: string | null;
}

export interface InvitationFinalizationFacts {
  readonly id: string;
  readonly status: string;
  readonly externalAuthId: string | null;
  readonly expiresAt: Date | null;
  readonly supersedesInvitationId: string | null;
  readonly email: string;
  readonly role: string | null;
}

/**
 * A `null` resource means the row was absent or was never locked because an
 * earlier guard already ruled the operation out. Either way it cannot finalize.
 */
export type RecoveryFinalizationSnapshot =
  | {
      readonly kind: 'user_disable';
      readonly orgId: string | null;
      readonly resourceType: AuthSyncResource;
      readonly initiatorType: AuthSyncOperationAttribution['caller']['type'];
      readonly user: { readonly status: string } | null;
    }
  | {
      readonly kind: 'organization';
      readonly action: OrganizationFinalizationAction;
      readonly resourceType: AuthSyncResource;
      readonly resourceIsTheOrganization: boolean;
      readonly organization: OrganizationFinalizationFacts | null;
    }
  | {
      readonly kind: 'membership';
      readonly action: MembershipFinalizationAction;
      readonly resourceType: AuthSyncResource;
      readonly organization: OrganizationFinalizationFacts | null;
      readonly membership: MembershipFinalizationFacts | null;
    }
  | {
      readonly kind: 'invitation_resend';
      readonly resourceType: AuthSyncResource;
      readonly organization: OrganizationFinalizationFacts | null;
      readonly predecessor: InvitationFinalizationFacts | null;
      readonly successor: InvitationFinalizationFacts | null;
    }
  | {
      readonly kind: 'invitation';
      readonly action: InvitationFinalizationAction;
      readonly resourceType: AuthSyncResource;
      readonly organization: OrganizationFinalizationFacts | null;
      readonly invitation: InvitationFinalizationFacts | null;
    };

export function canFinalizeRecovery(
  snapshot: RecoveryFinalizationSnapshot,
): boolean {
  switch (snapshot.kind) {
    case 'user_disable':
      return (
        snapshot.orgId === null &&
        snapshot.resourceType === 'user' &&
        snapshot.initiatorType === 'support' &&
        snapshot.user?.status === 'disabled'
      );

    case 'organization':
      return canFinalizeOrganization(snapshot);

    case 'membership':
      return canFinalizeMembership(snapshot);

    case 'invitation_resend':
      return canFinalizeInvitationResend(snapshot);

    case 'invitation':
      return canFinalizeInvitation(snapshot);
  }
}

function canFinalizeOrganization(
  snapshot: Extract<RecoveryFinalizationSnapshot, { kind: 'organization' }>,
): boolean {
  const { organization } = snapshot;
  if (!organization) return false;
  if (snapshot.resourceType !== 'organization') return false;
  if (!snapshot.resourceIsTheOrganization) return false;
  return snapshot.action === 'organization_setup'
    ? organization.status === 'pending_setup'
    : organization.status === 'active' && organization.externalAuthId !== null;
}

function canFinalizeMembership(
  snapshot: Extract<RecoveryFinalizationSnapshot, { kind: 'membership' }>,
): boolean {
  const { organization, membership } = snapshot;
  if (!organization) return false;
  if (snapshot.resourceType !== 'membership') return false;
  if (organization.externalAuthId === null) return false;
  if (!membership || membership.externalAuthId === null) return false;

  if (snapshot.action === 'membership_activate') {
    return organization.status === 'active' && membership.status === 'active';
  }
  if (snapshot.action === 'membership_promote') {
    return (
      organization.status === 'active' &&
      membership.status === 'active' &&
      membership.role === 'member'
    );
  }
  return canFinalizeMembershipRemoval(
    snapshot.action,
    organization,
    membership,
  );
}

/**
 * Demotion and deactivation, which are the two actions a disabled organization
 * can still finalize: it keeps its last admin, so the change that would have
 * removed them converges without requiring the organization to be active.
 */
function canFinalizeMembershipRemoval(
  action: Extract<
    MembershipFinalizationAction,
    'membership_demote' | 'membership_deactivate'
  >,
  organization: OrganizationFinalizationFacts,
  membership: MembershipFinalizationFacts,
): boolean {
  const retainedFinalAdmin =
    organization.status === 'disabled' &&
    membership.status === 'active' &&
    membership.role === 'admin';
  if (retainedFinalAdmin) return true;
  if (organization.status !== 'active') return false;
  return action === 'membership_demote'
    ? membership.status === 'active' && membership.role === 'member'
    : membership.status === 'inactive';
}

function canFinalizeInvitationResend(
  snapshot: Extract<
    RecoveryFinalizationSnapshot,
    { kind: 'invitation_resend' }
  >,
): boolean {
  if (!hasActiveProvisionedOrganization(snapshot)) return false;
  const { predecessor, successor } = snapshot;
  return Boolean(
    predecessor &&
    successor &&
    predecessor.status === 'revoked' &&
    predecessor.externalAuthId !== null &&
    predecessor.expiresAt !== null &&
    successor.status === 'issuing' &&
    successor.externalAuthId === null &&
    successor.expiresAt === null &&
    successor.supersedesInvitationId === predecessor.id &&
    successor.email === predecessor.email &&
    successor.role === predecessor.role,
  );
}

function canFinalizeInvitation(
  snapshot: Extract<RecoveryFinalizationSnapshot, { kind: 'invitation' }>,
): boolean {
  if (!hasActiveProvisionedOrganization(snapshot)) return false;
  const { invitation } = snapshot;
  if (!invitation) return false;

  if (snapshot.action === 'invitation_issue') {
    return (
      invitation.status === 'issuing' &&
      invitation.externalAuthId === null &&
      invitation.expiresAt === null &&
      invitation.supersedesInvitationId === null
    );
  }

  // Every remaining action converges an invitation the provider already holds.
  if (invitation.externalAuthId === null || invitation.expiresAt === null) {
    return false;
  }
  if (snapshot.action === 'invitation_accept') {
    return invitation.status === 'pending';
  }
  if (snapshot.action === 'invitation_decline') {
    return invitation.status === 'declined';
  }
  return invitation.status === 'revoked';
}

/**
 * Takes the invitation snapshots by their discriminant rather than
 * structurally: the `resourceType === 'invitation'` demand is only correct for
 * those two members, and a structural parameter would silently accept a
 * membership snapshot and reject it for the wrong reason.
 */
function hasActiveProvisionedOrganization(
  snapshot: Extract<
    RecoveryFinalizationSnapshot,
    { kind: 'invitation' | 'invitation_resend' }
  >,
): boolean {
  const { organization } = snapshot;
  return (
    organization !== null &&
    snapshot.resourceType === 'invitation' &&
    organization.status === 'active' &&
    organization.externalAuthId !== null
  );
}

/**
 * Whether a membership recovery may proceed against the context already loaded
 * for it. This is the second deterministic predicate in the recovery service:
 * eight OR'd clauses over the action and an in-hand context, with no database
 * or provider access.
 */
export interface MembershipRecoveryContextFacts {
  readonly externalOrgId: string | null;
  readonly organizationStatus: string;
  readonly status: string;
  readonly role: string;
}

/**
 * A type predicate, not a plain boolean: the inline guard this replaces also
 * narrowed the context to non-null and its `externalOrgId` to a string for the
 * rest of the recovery, and extracting a predicate keeps that narrowing at the
 * call site. The generic preserves whatever extra fields the caller's context
 * carries.
 */
export function permitsMembershipRecovery<
  T extends MembershipRecoveryContextFacts,
>(
  action: MembershipFinalizationAction,
  context: T | null | undefined,
): context is T & { readonly externalOrgId: string } {
  if (!context) return false;
  if (!context.externalOrgId) return false;

  const retainsDisabledFinalAdmin = retainsDisabledOrganizationFinalAdmin(
    action,
    context,
  );

  if (context.organizationStatus !== 'active' && !retainsDisabledFinalAdmin) {
    return false;
  }
  if (action === 'membership_activate' || action === 'membership_promote') {
    return context.status === 'active';
  }
  if (retainsDisabledFinalAdmin) return true;
  return action === 'membership_demote'
    ? context.status === 'active' && context.role === 'member'
    : context.status === 'inactive';
}

/**
 * A disabled organization keeps its last admin: the demotion or deactivation
 * that would have removed them still converges, and it is the one case that
 * survives an organization which is no longer active.
 *
 * The recovery that follows also branches on this -- it locks the organization
 * differently and expects a different terminal status -- so the condition is
 * defined once here rather than recomputed at each site.
 */
export function retainsDisabledOrganizationFinalAdmin(
  action: MembershipFinalizationAction,
  context: MembershipRecoveryContextFacts | null | undefined,
): boolean {
  if (!context) return false;
  return (
    context.organizationStatus === 'disabled' &&
    context.status === 'active' &&
    context.role === 'admin' &&
    (action === 'membership_demote' || action === 'membership_deactivate')
  );
}
