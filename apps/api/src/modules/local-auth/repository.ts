import type { DatabaseExecutor, SessionCookiePolicy } from '@agentrail/db';

// Identity bootstrap and sign-in: no tenant exists yet, so these read a
// person by their own email, their own directory ID, or the hash of a secret
// they hold.

export function findUserWithCredentialsByEmail(
  executor: DatabaseExecutor,
  email: string,
) {
  return executor
    .selectFrom('users')
    .leftJoin('user_credentials', 'user_credentials.user_id', 'users.id')
    .select([
      'users.id',
      'users.email',
      'users.external_auth_id',
      'users.status',
      'user_credentials.password_hash',
      'user_credentials.password_changed_at',
      'user_credentials.email_verified_at',
    ])
    .where('users.email', '=', email)
    .executeTakeFirst();
}

/**
 * A person's password as it stands now, locked until the sign-in that
 * verified it has written its session: a reset that lands first changes
 * what this reads, and one that lands after waits, then ends the session.
 */
export function lockCredentialsForSignIn(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('user_credentials')
    .innerJoin('users', 'users.id', 'user_credentials.user_id')
    .select([
      'user_credentials.password_hash',
      'user_credentials.password_changed_at',
      'users.status',
    ])
    .where('user_credentials.user_id', '=', userId)
    .forUpdate('user_credentials')
    .executeTakeFirst();
}

export function findUserWithCredentialsByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('users')
    .leftJoin('user_credentials', 'user_credentials.user_id', 'users.id')
    .select([
      'users.id',
      'users.email',
      'users.external_auth_id',
      'users.status',
      'users.updated_at',
      'user_credentials.email_verified_at',
      'user_credentials.updated_at as credentials_updated_at',
    ])
    .where('users.external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function insertLocalUser(
  executor: DatabaseExecutor,
  input: { externalAuthId: string; email: string },
) {
  return executor
    .insertInto('users')
    .values({
      external_auth_id: input.externalAuthId,
      email: input.email,
      status: 'active',
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning(['id', 'email', 'external_auth_id'])
    .executeTakeFirst();
}

export function insertCredentials(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    passwordHash: string;
    verificationTokenHash: string;
    verificationExpiresAt: Date;
    now: Date;
  },
) {
  return executor
    .insertInto('user_credentials')
    .values({
      user_id: input.userId,
      password_hash: input.passwordHash,
      password_changed_at: input.now,
      email_verification_token_hash: input.verificationTokenHash,
      email_verification_expires_at: input.verificationExpiresAt,
      created_at: input.now,
      updated_at: input.now,
    })
    .executeTakeFirstOrThrow();
}

export function setVerificationToken(
  executor: DatabaseExecutor,
  input: { userId: string; tokenHash: string; expiresAt: Date; now: Date },
) {
  return executor
    .updateTable('user_credentials')
    .set({
      email_verification_token_hash: input.tokenHash,
      email_verification_expires_at: input.expiresAt,
      updated_at: input.now,
    })
    .where('user_id', '=', input.userId)
    .where('email_verified_at', 'is', null)
    .executeTakeFirst();
}

/** Uses a live verification token once; the person it verified, if any. */
export function consumeVerificationToken(
  executor: DatabaseExecutor,
  input: { tokenHash: string; now: Date },
) {
  return executor
    .updateTable('user_credentials')
    .set({
      email_verified_at: input.now,
      email_verification_token_hash: null,
      email_verification_expires_at: null,
      updated_at: input.now,
    })
    .where('email_verification_token_hash', '=', input.tokenHash)
    .where('email_verification_expires_at', '>', input.now)
    .returning('user_id')
    .executeTakeFirst();
}

export function setPasswordResetToken(
  executor: DatabaseExecutor,
  input: { userId: string; tokenHash: string; expiresAt: Date; now: Date },
) {
  return executor
    .updateTable('user_credentials')
    .set({
      password_reset_token_hash: input.tokenHash,
      password_reset_expires_at: input.expiresAt,
      updated_at: input.now,
    })
    .where('user_id', '=', input.userId)
    .executeTakeFirst();
}

/**
 * Uses a live reset token once, setting the new password. Following a reset
 * link proves the person reads that inbox, so it verifies the address too.
 */
export function consumePasswordResetToken(
  executor: DatabaseExecutor,
  input: { tokenHash: string; passwordHash: string; now: Date },
) {
  return executor
    .updateTable('user_credentials')
    .set((eb) => ({
      password_hash: input.passwordHash,
      password_changed_at: input.now,
      password_reset_token_hash: null,
      password_reset_expires_at: null,
      email_verified_at: eb.fn.coalesce('email_verified_at', eb.val(input.now)),
      email_verification_token_hash: null,
      email_verification_expires_at: null,
      updated_at: input.now,
    }))
    .where('password_reset_token_hash', '=', input.tokenHash)
    .where('password_reset_expires_at', '>', input.now)
    .returning('user_id')
    .executeTakeFirst();
}

export function insertSession(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    orgId: string | null;
    refreshTokenHash: string;
    csrfTokenHash: string;
    cookiePolicy: SessionCookiePolicy;
    userAgent: string | null;
    expiresAt: Date;
    now: Date;
  },
) {
  return executor
    .insertInto('user_sessions')
    .values({
      user_id: input.userId,
      org_id: input.orgId,
      refresh_token_hash: input.refreshTokenHash,
      csrf_token_hash: input.csrfTokenHash,
      cookie_policy: input.cookiePolicy,
      user_agent: input.userAgent,
      created_at: input.now,
      last_refreshed_at: input.now,
      membership_checked_at: input.now,
      expires_at: input.expiresAt,
    })
    .returning(['id', 'expires_at'])
    .executeTakeFirstOrThrow();
}

/** A live session by its refresh token's hash, locked for its rotation. */
export function lockLiveSessionByRefreshHash(
  executor: DatabaseExecutor,
  input: { refreshTokenHash: string; now: Date },
) {
  return executor
    .selectFrom('user_sessions')
    .innerJoin('users', 'users.id', 'user_sessions.user_id')
    .select([
      'user_sessions.id',
      'user_sessions.user_id',
      'user_sessions.org_id',
      'user_sessions.csrf_token_hash',
      'user_sessions.cookie_policy',
      'user_sessions.expires_at',
      'users.external_auth_id',
      'users.status as user_status',
    ])
    .where('user_sessions.refresh_token_hash', '=', input.refreshTokenHash)
    .where('user_sessions.revoked_at', 'is', null)
    .where('user_sessions.expires_at', '>', input.now)
    .forUpdate('user_sessions')
    .executeTakeFirst();
}

/**
 * Rotates a session's tokens, keeping the hash of the refresh token it
 * replaces so that presenting that token again is recognized as a replay.
 */
export async function rotateSession(
  executor: DatabaseExecutor,
  input: {
    sessionId: string;
    retiredRefreshTokenHash: string;
    refreshTokenHash: string;
    csrfTokenHash: string;
    orgId: string | null;
    now: Date;
  },
) {
  await executor
    .insertInto('user_session_retired_tokens')
    .values({
      token_hash: input.retiredRefreshTokenHash,
      session_id: input.sessionId,
      retired_at: input.now,
    })
    .execute();
  return executor
    .updateTable('user_sessions')
    .set({
      refresh_token_hash: input.refreshTokenHash,
      csrf_token_hash: input.csrfTokenHash,
      org_id: input.orgId,
      last_refreshed_at: input.now,
      membership_checked_at: input.now,
    })
    .where('id', '=', input.sessionId)
    .where('revoked_at', 'is', null)
    .executeTakeFirstOrThrow();
}

/** The session a replaced refresh token belonged to, by the token's hash. */
export function findRetiredRefreshToken(
  executor: DatabaseExecutor,
  tokenHash: string,
) {
  return executor
    .selectFrom('user_session_retired_tokens')
    .select('session_id')
    .where('token_hash', '=', tokenHash)
    .executeTakeFirst();
}

export function revokeSession(
  executor: DatabaseExecutor,
  input: { sessionId: string; now: Date },
) {
  return executor
    .updateTable('user_sessions')
    .set({ revoked_at: input.now })
    .where('id', '=', input.sessionId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
}

/** A password reset ends every session the old password opened. */
export function revokeUserSessions(
  executor: DatabaseExecutor,
  input: { userId: string; now: Date },
) {
  return executor
    .updateTable('user_sessions')
    .set({ revoked_at: input.now })
    .where('user_id', '=', input.userId)
    .where('revoked_at', 'is', null)
    .execute();
}

/**
 * Whether the session an access token names is still live and belongs to
 * the person it names, who is still active.
 */
export function findLiveSession(
  executor: DatabaseExecutor,
  input: { sessionId: string; externalUserId: string; now: Date },
) {
  return executor
    .selectFrom('user_sessions')
    .innerJoin('users', 'users.id', 'user_sessions.user_id')
    .select('user_sessions.id')
    .where('user_sessions.id', '=', input.sessionId)
    .where('users.external_auth_id', '=', input.externalUserId)
    .where('users.status', '=', 'active')
    .where('user_sessions.revoked_at', 'is', null)
    .where('user_sessions.expires_at', '>', input.now)
    .executeTakeFirst();
}

/**
 * The person's active membership of an active organization, by its own ID
 * (keyed by both the organization and the person, as the session holds
 * them).
 */
export function findActiveMembershipForSession(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .select([
      'organizations.id as org_id',
      'organizations.external_auth_id as org_external_auth_id',
    ])
    .where('organization_memberships.org_id', '=', input.orgId)
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .where('organizations.deleted_at', 'is', null)
    .executeTakeFirst();
}

/** The same, from the organization's directory ID a client names. */
export function findActiveMembershipByOrganizationExternalId(
  executor: DatabaseExecutor,
  input: { externalOrgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .select([
      'organizations.id as org_id',
      'organizations.external_auth_id as org_external_auth_id',
    ])
    .where('organizations.external_auth_id', '=', input.externalOrgId)
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .where('organizations.deleted_at', 'is', null)
    .executeTakeFirst();
}

// The directory's own reads. Each is keyed by a directory ID the caller
// already holds for the record (the reconciliation exception: exact
// external-auth IDs), or by an organization's own ID.

export function findOrganizationForDirectory(
  executor: DatabaseExecutor,
  input: { orgId: string } | { externalAuthId: string },
) {
  const query = executor
    .selectFrom('organizations')
    .select(['id', 'external_auth_id', 'name', 'updated_at']);
  return 'orgId' in input
    ? query.where('id', '=', input.orgId).executeTakeFirst()
    : query
        .where('external_auth_id', '=', input.externalAuthId)
        .executeTakeFirst();
}

export function findMembershipForDirectory(
  executor: DatabaseExecutor,
  input: { externalOrgId: string; externalUserId: string },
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
      'organization_memberships.external_auth_id',
      'organization_memberships.role',
      'organization_memberships.status',
      'organization_memberships.updated_at',
    ])
    .where('organizations.external_auth_id', '=', input.externalOrgId)
    .where('users.external_auth_id', '=', input.externalUserId)
    .executeTakeFirst();
}

export function findMembershipByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthId: string,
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
      'organization_memberships.external_auth_id',
      'organization_memberships.role',
      'organization_memberships.status',
      'organization_memberships.updated_at',
      'organizations.external_auth_id as org_external_auth_id',
      'users.external_auth_id as user_external_auth_id',
    ])
    .where('organization_memberships.external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

/**
 * The invitation of this person to this organization that the directory has
 * accepted and the invitation service has not yet finalized: between the
 * two, this is the membership the directory reports, as WorkOS reports the
 * membership its acceptance created. Only an accepted invitation projects
 * one; a pending or expired invitation never does.
 */
export function findInvitationAcceptedInDirectory(
  executor: DatabaseExecutor,
  input: { externalOrgId: string; externalUserId: string },
) {
  return executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .innerJoin('users', 'users.email', 'organization_invitations.email')
    .select(['organization_invitations.role'])
    .where('organizations.external_auth_id', '=', input.externalOrgId)
    .where('users.external_auth_id', '=', input.externalUserId)
    .where('organization_invitations.status', '=', 'pending')
    .where('organization_invitations.directory_accepted_at', 'is not', null)
    .orderBy('organization_invitations.directory_accepted_at', 'desc')
    .executeTakeFirst();
}

/**
 * Accepts an invitation in the directory, once: only a pending invitation
 * that has not expired, or one the directory already accepted (answered
 * again unchanged). The row's own status stays the invitation service's to
 * finalize. Nothing returned means the invitation cannot be accepted.
 */
export function acceptInvitationInDirectory(
  executor: DatabaseExecutor,
  input: { externalAuthId: string; now: Date },
) {
  return executor
    .updateTable('organization_invitations')
    .set((eb) => ({
      directory_accepted_at: eb.fn.coalesce(
        'directory_accepted_at',
        eb.val(input.now),
      ),
    }))
    .where('external_auth_id', '=', input.externalAuthId)
    .where((eb) =>
      eb.or([
        eb('directory_accepted_at', 'is not', null),
        eb.and([
          eb('status', '=', 'pending'),
          eb.or([
            eb('expires_at', 'is', null),
            eb('expires_at', '>', input.now),
          ]),
        ]),
      ]),
    )
    .returning('id')
    .executeTakeFirst();
}

const invitationColumns = [
  'organization_invitations.external_auth_id',
  'organization_invitations.email',
  'organization_invitations.role',
  'organization_invitations.status',
  'organization_invitations.created_at',
  'organization_invitations.expires_at',
  'organization_invitations.updated_at',
  'organization_invitations.directory_accepted_at',
  'organizations.external_auth_id as org_external_auth_id',
  'inviter.external_auth_id as inviter_external_auth_id',
  'invitee.external_auth_id as invitee_external_auth_id',
] as const;

export function findInvitationForDirectory(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .innerJoin(
      'users as inviter',
      'inviter.id',
      'organization_invitations.invited_by',
    )
    .leftJoin(
      'users as invitee',
      'invitee.email',
      'organization_invitations.email',
    )
    .select(invitationColumns)
    .where('organization_invitations.external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function listInvitationsForDirectory(
  executor: DatabaseExecutor,
  input: { externalOrgId: string; email?: string },
) {
  let query = executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .innerJoin(
      'users as inviter',
      'inviter.id',
      'organization_invitations.invited_by',
    )
    .leftJoin(
      'users as invitee',
      'invitee.email',
      'organization_invitations.email',
    )
    .select(invitationColumns)
    .where('organizations.external_auth_id', '=', input.externalOrgId)
    .where('organization_invitations.external_auth_id', 'is not', null);
  if (input.email !== undefined) {
    query = query.where('organization_invitations.email', '=', input.email);
  }
  return query.orderBy('organization_invitations.created_at').execute();
}
