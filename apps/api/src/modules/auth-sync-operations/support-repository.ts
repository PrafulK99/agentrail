import { sql, type DatabaseExecutor } from '@agentrail/db';

type SupportAuditMetadata =
  | boolean
  | number
  | string
  | null
  | SupportAuditMetadata[]
  | { [key: string]: SupportAuditMetadata | undefined };

/**
 * The audit facts an operator's suspension of an organization opens and
 * closes with. Suspension has no column of its own: an organization is
 * suspended while the later of these two facts is the first.
 */
export const ORGANIZATION_SUSPENDED = 'support.organization_disabled';
export const ORGANIZATION_REACTIVATED = 'support.organization_reactivated';
export const ORGANIZATION_DELETED = 'support.organization_deleted';
export const USER_DELETED = 'support.user_deleted';

interface SupportExecutionAudit {
  action: string;
  resource_id: string;
  correlation_id: string | null;
  metadata: SupportAuditMetadata;
}

export function findSupportUser(executor: DatabaseExecutor, userId: string) {
  return executor
    .selectFrom('users')
    .select([
      'id',
      'external_auth_id',
      'email',
      'status',
      'deleted_at',
      'updated_at',
    ])
    .where('id', '=', userId)
    .executeTakeFirst();
}

export function findSupportOrganization(
  executor: DatabaseExecutor,
  organizationId: string,
) {
  return executor
    .selectFrom('organizations')
    .select('id')
    .where('id', '=', organizationId)
    .executeTakeFirst();
}

export async function findSupportExecutionAudit(
  executor: DatabaseExecutor,
  input: { operatorRef: string; executionId: string },
): Promise<SupportExecutionAudit | undefined> {
  return await executor
    .selectFrom('audit_events')
    .select(['action', 'resource_id', 'correlation_id', 'metadata'])
    .where('actor_type', '=', 'support')
    .where('actor_ref', '=', input.operatorRef)
    .where('resource_id', 'is not', null)
    .where(sql<boolean>`metadata ->> 'executionId' = ${input.executionId}`)
    .orderBy('created_at', 'asc')
    .$narrowType<{ resource_id: string }>()
    .executeTakeFirst();
}

export function lockSupportUser(executor: DatabaseExecutor, userId: string) {
  return executor
    .selectFrom('users')
    .select([
      'id',
      'external_auth_id',
      'email',
      'status',
      'deleted_at',
      'updated_at',
    ])
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
}

export function lockSupportUsers(
  executor: DatabaseExecutor,
  userIds: string[],
) {
  if (userIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('users')
    .select(['id', 'status', 'deleted_at'])
    .where('id', 'in', userIds)
    .orderBy('id', 'asc')
    .forUpdate()
    .execute();
}

export function lockSupportMemberships(
  executor: DatabaseExecutor,
  input: { organizationId: string; membershipIds: string[] },
) {
  if (input.membershipIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('organization_memberships')
    .select(['id', 'user_id', 'role', 'status', 'external_auth_id'])
    .where('org_id', '=', input.organizationId)
    .where('id', 'in', input.membershipIds)
    .orderBy('id', 'asc')
    .forUpdate()
    .execute();
}

export function lockSupportMembershipRows(
  executor: DatabaseExecutor,
  membershipIds: string[],
) {
  if (membershipIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('organization_memberships')
    .select(['id', 'org_id', 'user_id', 'role', 'status', 'external_auth_id'])
    .where('id', 'in', membershipIds)
    .orderBy('id', 'asc')
    .forUpdate()
    .execute();
}

export function listActiveAdminOrganizationIdsForUser(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .select('organizations.id')
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('organizations.status', '=', 'active')
    .orderBy('organizations.id', 'asc')
    .execute();
}

export async function countEffectiveAdminsForSupport(
  executor: DatabaseExecutor,
  organizationId: string,
): Promise<number> {
  const row = await executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('organization_memberships.org_id', '=', organizationId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('users.status', '=', 'active')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export function lockSupportOrganizations(
  executor: DatabaseExecutor,
  organizationIds: string[],
) {
  if (organizationIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('organizations')
    .select(['id', 'status', 'deleted_at', 'updated_at'])
    .where('id', 'in', organizationIds)
    .orderBy('id', 'asc')
    .forUpdate()
    .execute();
}

export function disableSupportUser(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    expectedUpdatedAt: Date;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return (
    executor
      .updateTable('users')
      .set(input.lifecycle)
      .where('id', '=', input.userId)
      .where('status', '=', 'active')
      // Public RFC 3339 timestamps and JavaScript Date preserve milliseconds,
      // while PostgreSQL defaults may contain additional microseconds.
      .where(
        sql<boolean>`date_trunc('milliseconds', updated_at) = ${input.expectedUpdatedAt}`,
      )
      .returningAll()
      .executeTakeFirst()
  );
}

export function disableSupportOrganization(
  executor: DatabaseExecutor,
  input: {
    organizationId: string;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organizations')
    .set(input.lifecycle)
    .where('id', '=', input.organizationId)
    .where('status', '=', 'active')
    .returningAll()
    .executeTakeFirst();
}

export function softDeleteSupportOrganization(
  executor: DatabaseExecutor,
  input: {
    organizationId: string;
    deletedAt: Date;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organizations')
    .set({ ...input.lifecycle, deleted_at: input.deletedAt })
    .where('id', '=', input.organizationId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

export function softDeleteSupportUser(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    expectedUpdatedAt: Date;
    deletedAt: Date;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('users')
    .set({ ...input.lifecycle, deleted_at: input.deletedAt })
    .where('id', '=', input.userId)
    .where('deleted_at', 'is', null)
    .where(
      sql<boolean>`date_trunc('milliseconds', updated_at) = ${input.expectedUpdatedAt}`,
    )
    .returningAll()
    .executeTakeFirst();
}

export function findAuthEventClosedThrough(executor: DatabaseExecutor) {
  return executor
    .selectFrom('auth_sync_checkpoints')
    .select('closed_through_at')
    .where('stream_name', '=', 'auth_events')
    .executeTakeFirst();
}

export async function countInvitationEventReceiptsInWindow(
  executor: DatabaseExecutor,
  input: { windowStart: Date; windowEnd: Date },
): Promise<number> {
  const row = await executor
    .selectFrom('auth_event_receipts')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('event_type', 'in', [
      'invitation_created',
      'invitation_resent',
      'invitation_accepted',
      'invitation_revoked',
    ])
    .where('event_created_at', '>=', input.windowStart)
    .where('event_created_at', '<=', input.windowEnd)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export function findSupportUserByEmail(
  executor: DatabaseExecutor,
  email: string,
) {
  return executor
    .selectFrom('users')
    .select('id')
    .where('email', '=', email)
    .executeTakeFirst();
}

/**
 * Disabled organizations the user is an active admin of, which re-enabling
 * them may restore. Not one an operator suspended: re-enabling a person does
 * not overrule that, and only reactivating the organization ends it.
 */
export function listDisabledAdminOrganizationsForUser(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalOrgId',
      'organizations.updated_at as organizationUpdatedAt',
      'organization_memberships.id as membershipId',
      'organization_memberships.external_auth_id as externalMembershipId',
    ])
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('organizations.status', '=', 'disabled')
    .where('organizations.deleted_at', 'is', null)
    .where(
      sql<boolean>`(
        select audit_events.action
        from audit_events
        where audit_events.resource_type = 'organization'
          and audit_events.resource_id = organizations.id
          and audit_events.action in (${ORGANIZATION_SUSPENDED}, ${ORGANIZATION_REACTIVATED})
        order by audit_events.created_at desc, audit_events.id desc
        limit 1
      ) is distinct from ${ORGANIZATION_SUSPENDED}`,
    )
    .orderBy('organizations.id', 'asc')
    .execute();
}

export function reactivateSupportUser(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    expectedUpdatedAt: Date;
    email: string;
    lifecycle: {
      status: 'active';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('users')
    .set({ email: input.email, ...input.lifecycle })
    .where('id', '=', input.userId)
    .where('status', '=', 'disabled')
    .where('deleted_at', 'is', null)
    .where(
      sql<boolean>`date_trunc('milliseconds', updated_at) = ${input.expectedUpdatedAt}`,
    )
    .returningAll()
    .executeTakeFirst();
}

export function reactivateSupportOrganization(
  executor: DatabaseExecutor,
  input: {
    organizationId: string;
    expectedUpdatedAt: Date;
    lifecycle: {
      status: 'active';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organizations')
    .set(input.lifecycle)
    .where('id', '=', input.organizationId)
    .where('status', '=', 'disabled')
    .where('deleted_at', 'is', null)
    .where(
      sql<boolean>`date_trunc('milliseconds', updated_at) = ${input.expectedUpdatedAt}`,
    )
    .returningAll()
    .executeTakeFirst();
}

export function findDisabledOrganizationWithActiveAdmins(
  executor: DatabaseExecutor,
  organizationId: string,
) {
  return executor
    .selectFrom('organizations')
    .innerJoin(
      'organization_memberships',
      'organization_memberships.org_id',
      'organizations.id',
    )
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalOrgId',
      'organizations.status as organizationStatus',
      'organizations.updated_at as organizationUpdatedAt',
      'organization_memberships.id as membershipId',
      'organization_memberships.external_auth_id as externalMembershipId',
      'organization_memberships.user_id as userId',
      'users.external_auth_id as externalUserId',
    ])
    .where('organizations.id', '=', organizationId)
    .where('organizations.status', '=', 'disabled')
    .where('organizations.deleted_at', 'is', null)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('users.status', '=', 'active')
    .orderBy('organization_memberships.id', 'asc')
    .execute();
}

export function findSupportOrganizationState(
  executor: DatabaseExecutor,
  organizationId: string,
) {
  return executor
    .selectFrom('organizations')
    .select(['id', 'status', 'deleted_at', 'updated_at'])
    .where('id', '=', organizationId)
    .executeTakeFirst();
}

/** Active members whose own account is active: who an organization serves. */
export async function countActiveMembersForSupport(
  executor: DatabaseExecutor,
  organizationId: string,
): Promise<number> {
  const row = await executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('organization_memberships.org_id', '=', organizationId)
    .where('organization_memberships.status', '=', 'active')
    .where('users.status', '=', 'active')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}
