import type { DatabaseExecutor } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';

export function findUser(executor: DatabaseExecutor, userId: string) {
  return executor
    .selectFrom('users')
    .select(['id', 'email', 'status'])
    .where('id', '=', userId)
    .executeTakeFirst();
}

export function lockActiveUser(executor: DatabaseExecutor, userId: string) {
  return executor
    .selectFrom('users')
    .select(['id', 'email', 'status'])
    .where('id', '=', userId)
    .where('status', '=', 'active')
    .forUpdate()
    .executeTakeFirst();
}

export function lockActiveOrganization(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .where('status', '=', 'active')
    .forUpdate()
    .executeTakeFirst();
}

export function expireElapsedInvitations(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    now: Date;
    lifecycle: {
      status: 'expired';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set(input.lifecycle)
    .where('org_id', '=', input.orgId)
    .where('status', '=', 'pending')
    .where('expires_at', '<=', input.now)
    .returning(['id'])
    .execute();
}

export function findElapsedInvitationCandidates(
  executor: DatabaseExecutor,
  input: { now: Date; limit: number },
) {
  return executor
    .selectFrom('organization_invitations')
    .select(['id', 'org_id as orgId'])
    .where('status', '=', 'pending')
    .where('expires_at', '<=', input.now)
    .orderBy('expires_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}

export function lockOrganizationForInvitationExpiry(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select('id')
    .where('id', '=', orgId)
    .forUpdate()
    .executeTakeFirst();
}

export function lockEligibleInvitationExpiryRows(
  executor: DatabaseExecutor,
  input: { orgId: string; invitationIds: string[]; now: Date },
) {
  return executor
    .selectFrom('organization_invitations')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('id', 'in', input.invitationIds)
    .where('status', '=', 'pending')
    .where('expires_at', '<=', input.now)
    .orderBy('id', 'asc')
    .forUpdate()
    .skipLocked()
    .execute();
}

export function expireLockedInvitation(
  executor: DatabaseExecutor,
  input: {
    invitationId: string;
    lifecycle: {
      status: 'expired';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set(input.lifecycle)
    .where('id', '=', input.invitationId)
    .where('status', '=', 'pending')
    .returning('id')
    .executeTakeFirst();
}

export function findActiveMemberByEmail(
  executor: DatabaseExecutor,
  input: { orgId: string; email: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select('organization_memberships.id')
    .where('organization_memberships.org_id', '=', input.orgId)
    .where('organization_memberships.status', '=', 'active')
    .where('users.status', '=', 'active')
    .where('users.email', '=', input.email)
    .executeTakeFirst();
}

export function findLiveInvitationByEmail(
  executor: DatabaseExecutor,
  input: { orgId: string; email: string },
) {
  return executor
    .selectFrom('organization_invitations')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('email', '=', input.email)
    .where('status', 'in', ['issuing', 'pending'])
    .executeTakeFirst();
}

export function insertIssuingInvitation(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    email: string;
    role: 'admin' | 'member';
    invitedBy: string;
    supersedesInvitationId?: string;
    now: Date;
  },
) {
  return executor
    .insertInto('organization_invitations')
    .values({
      external_auth_id: null,
      org_id: input.orgId,
      email: input.email,
      role: input.role,
      status: 'issuing',
      invited_by: input.invitedBy,
      expires_at: null,
      supersedes_invitation_id: input.supersedesInvitationId ?? null,
      status_changed_at: input.now,
      status_changed_by: input.invitedBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function finalizeInvitationPending(
  executor: DatabaseExecutor,
  input: {
    invitationId: string;
    externalAuthId: string;
    expiresAt: Date;
    issuedAt: Date;
    role: 'admin' | 'member';
    lifecycle: {
      status: 'pending';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set({
      external_auth_id: input.externalAuthId,
      expires_at: input.expiresAt,
      role: input.role,
      ...input.lifecycle,
    })
    .where('id', '=', input.invitationId)
    .where('status', '=', 'issuing')
    .returningAll()
    .executeTakeFirst();
}

export function markInvitationFailed(
  executor: DatabaseExecutor,
  input: {
    invitationId: string;
    lifecycle: {
      status: 'failed';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set(input.lifecycle)
    .where('id', '=', input.invitationId)
    .where('status', '=', 'issuing')
    .returningAll()
    .executeTakeFirst();
}

export function findPendingInvitationLink(
  executor: DatabaseExecutor,
  input: { orgId: string; invitationId: string; now: Date },
) {
  return executor
    .selectFrom('organization_invitations')
    .select('external_auth_id')
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.invitationId)
    .where('status', '=', 'pending')
    .where('expires_at', '>', input.now)
    .executeTakeFirst();
}

export function findInvitationById(
  executor: DatabaseExecutor,
  invitationId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('id', '=', invitationId)
    .executeTakeFirst();
}

/**
 * What an invitation's email says besides its link: the organization the
 * recipient is asked to join, and the email of the person who sent it.
 */
export function findInvitationEmailContext(
  executor: DatabaseExecutor,
  input: { orgId: string; invitationId: string },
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
      'organizations.name as organizationName',
      'users.email as inviterEmail',
    ])
    .where('organization_invitations.id', '=', input.invitationId)
    .where('organization_invitations.org_id', '=', input.orgId)
    .executeTakeFirst();
}

export function findInvitationByIdAndEmail(
  executor: DatabaseExecutor,
  input: { invitationId: string; email: string },
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('id', '=', input.invitationId)
    .where('email', '=', input.email)
    .executeTakeFirst();
}

export function findInvitationSuperseding(
  executor: DatabaseExecutor,
  invitationId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('supersedes_invitation_id', '=', invitationId)
    .executeTakeFirst();
}

export function lockInvitation(
  executor: DatabaseExecutor,
  input: { orgId: string; invitationId: string },
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.invitationId)
    .forUpdate()
    .executeTakeFirst();
}

export function findInvitationByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function transitionInvitation(
  executor: DatabaseExecutor,
  input: {
    invitationId: string;
    from: 'pending';
    lifecycle: {
      status: 'accepted' | 'declined' | 'revoked' | 'expired';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set(input.lifecycle)
    .where('id', '=', input.invitationId)
    .where('status', '=', input.from)
    .returningAll()
    .executeTakeFirst();
}

export function listPendingInvitationsPage(
  executor: DatabaseExecutor,
  input: {
    email: string;
    now: Date;
    cursor?: TimestampIdCursor;
    limit: number;
  },
) {
  let query = executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .select([
      'organization_invitations.id',
      'organization_invitations.org_id',
      'organization_invitations.email',
      'organization_invitations.role',
      'organization_invitations.status',
      'organization_invitations.expires_at',
      'organization_invitations.created_at',
      'organization_invitations.updated_at',
      'organizations.name as org_name',
    ])
    .where('organization_invitations.email', '=', input.email)
    .where('organization_invitations.status', '=', 'pending')
    .where('organization_invitations.expires_at', '>', input.now)
    .where('organizations.status', '=', 'active')
    // The expiry comparison above cannot hold for NULL, so every returned row
    // carries one. Narrowing here keeps callers from asserting it away.
    .$narrowType<{ expires_at: Date }>();
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression(
          'organization_invitations.expires_at',
          '>',
          cursor.createdAt,
        ),
        expression.and([
          expression(
            'organization_invitations.expires_at',
            '=',
            cursor.createdAt,
          ),
          expression('organization_invitations.id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('organization_invitations.expires_at', 'asc')
    .orderBy('organization_invitations.id', 'asc')
    .limit(input.limit)
    .execute();
}

export function listOrganizationInvitationsPage(
  executor: DatabaseExecutor,
  input: { orgId: string; cursor?: TimestampIdCursor; limit: number },
) {
  let query = executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('status', '!=', 'issuing')
    .where('status', '!=', 'failed');
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('created_at', '<', cursor.createdAt),
        expression.and([
          expression('created_at', '=', cursor.createdAt),
          expression('id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(input.limit)
    .execute();
}

export function upsertAcceptedMembership(
  executor: DatabaseExecutor,
  input: {
    externalAuthId: string;
    orgId: string;
    userId: string;
    role: 'admin' | 'member';
    now: Date;
    lifecycle: {
      status: 'active';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .insertInto('organization_memberships')
    .values({
      external_auth_id: input.externalAuthId,
      org_id: input.orgId,
      user_id: input.userId,
      role: input.role,
      ...input.lifecycle,
      created_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'user_id']).doUpdateSet({
        external_auth_id: input.externalAuthId,
        role: input.role,
        ...input.lifecycle,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function findActiveMembershipByUser(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('user_id', '=', input.userId)
    .where('status', '=', 'active')
    .executeTakeFirst();
}

export function lockMembershipByUser(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('user_id', '=', input.userId)
    .forUpdate()
    .executeTakeFirst();
}

export function findMembershipByUser(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('user_id', '=', input.userId)
    .executeTakeFirst();
}

export function findMemberResponse(
  executor: DatabaseExecutor,
  membershipId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select([
      'organization_memberships.id',
      'organization_memberships.org_id',
      'organization_memberships.user_id',
      'organization_memberships.role',
      'organization_memberships.status',
      'organization_memberships.created_at',
      'organization_memberships.updated_at',
      'users.email',
    ])
    .where('organization_memberships.id', '=', membershipId)
    .executeTakeFirst();
}

export function findAcceptanceContext(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organizations')
    .innerJoin(
      'organization_memberships',
      'organization_memberships.org_id',
      'organizations.id',
    )
    .innerJoin('workspaces', 'workspaces.org_id', 'organizations.id')
    .select([
      'organizations.id as org_id',
      'organizations.name as org_name',
      'organization_memberships.role',
      'organization_memberships.journey_alert_emails',
      'workspaces.id as workspace_id',
      'workspaces.name as workspace_name',
      'workspaces.website_url',
      'workspaces.normalized_domain',
    ])
    .where('organizations.id', '=', input.orgId)
    .where('organizations.status', '=', 'active')
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('workspaces.deleted_at', 'is', null)
    .orderBy('workspaces.created_at', 'asc')
    .orderBy('workspaces.id', 'asc')
    .executeTakeFirst();
}

export function listAcceptanceWorkspaces(
  executor: DatabaseExecutor,
  input: { orgId: string; limit: number },
) {
  return executor
    .selectFrom('workspaces')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}
