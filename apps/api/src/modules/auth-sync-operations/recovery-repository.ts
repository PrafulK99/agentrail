import type { DatabaseExecutor } from '@agentrail/db';

export function findInvitationRecoveryContext(
  executor: DatabaseExecutor,
  invitationId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .innerJoin('users', 'users.id', 'organization_invitations.invited_by')
    .select([
      'organization_invitations.id as invitationId',
      'organization_invitations.org_id as orgId',
      'organization_invitations.external_auth_id as externalAuthId',
      'organization_invitations.email as email',
      'organization_invitations.role as role',
      'organization_invitations.status as status',
      'organization_invitations.created_at as createdAt',
      'organizations.external_auth_id as externalOrgId',
      'organizations.status as organizationStatus',
      'users.external_auth_id as inviterExternalUserId',
    ])
    .where('organization_invitations.id', '=', invitationId)
    .executeTakeFirst();
}

export function findOrganizationRecoveryContext(
  executor: DatabaseExecutor,
  organizationId: string,
) {
  return executor
    .selectFrom('organizations')
    .innerJoin('users', 'users.id', 'organizations.created_by')
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalAuthId',
      'organizations.name as name',
      'organizations.status as status',
      'organizations.created_by as createdBy',
      'users.external_auth_id as creatorExternalUserId',
      'users.status as creatorStatus',
    ])
    .where('organizations.id', '=', organizationId)
    .executeTakeFirst();
}

/** The organization's workspaces, oldest first: setup made the first. */
export function findOrganizationWorkspaceIds(
  executor: DatabaseExecutor,
  organizationId: string,
): Promise<{ id: string }[]> {
  return executor
    .selectFrom('workspaces')
    .select('id')
    .where('org_id', '=', organizationId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at')
    .execute();
}

export function findMembershipRecoveryContext(
  executor: DatabaseExecutor,
  membershipId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select([
      'organization_memberships.id as membershipId',
      'organization_memberships.org_id as orgId',
      'organization_memberships.external_auth_id as externalMembershipId',
      'organization_memberships.role as role',
      'organization_memberships.status as status',
      'organizations.external_auth_id as externalOrgId',
      'organizations.status as organizationStatus',
      'users.external_auth_id as externalUserId',
    ])
    .where('organization_memberships.id', '=', membershipId)
    .executeTakeFirst();
}

export function findUserRecoveryContext(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('users')
    .select(['id as userId', 'external_auth_id as externalUserId', 'status'])
    .where('id', '=', userId)
    .executeTakeFirst();
}

export function lockUserRecoveryResource(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('users')
    .select(['id', 'status'])
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
}

export function findInvitationResendRecoveryContext(
  executor: DatabaseExecutor,
  predecessorId: string,
) {
  return executor
    .selectFrom('organization_invitations as predecessor')
    .innerJoin(
      'organization_invitations as successor',
      'successor.supersedes_invitation_id',
      'predecessor.id',
    )
    .innerJoin('organizations', 'organizations.id', 'predecessor.org_id')
    .innerJoin('users', 'users.id', 'successor.invited_by')
    .select([
      'predecessor.id as predecessorId',
      'predecessor.external_auth_id as predecessorExternalAuthId',
      'predecessor.status as predecessorStatus',
      'successor.id as successorId',
      'successor.org_id as orgId',
      'successor.email as email',
      'successor.role as role',
      'successor.status as successorStatus',
      'successor.created_at as successorCreatedAt',
      'organizations.external_auth_id as externalOrgId',
      'organizations.status as organizationStatus',
      'users.external_auth_id as inviterExternalUserId',
    ])
    .where('predecessor.id', '=', predecessorId)
    .executeTakeFirst();
}

export function findInvitationSuccessorForRecovery(
  executor: DatabaseExecutor,
  input: { orgId: string; predecessorId: string },
) {
  return executor
    .selectFrom('organization_invitations')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('supersedes_invitation_id', '=', input.predecessorId)
    .executeTakeFirst();
}
