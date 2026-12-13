import type { DatabaseExecutor } from '@agentrail/db';

export function findUserByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('users')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .forUpdate()
    .executeTakeFirst();
}

export function findUserByEmail(executor: DatabaseExecutor, email: string) {
  return executor
    .selectFrom('users')
    .selectAll()
    .where('email', '=', email)
    .forUpdate()
    .executeTakeFirst();
}

export function insertUser(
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
    .returningAll()
    .executeTakeFirst();
}

export function updateUserStatus(
  executor: DatabaseExecutor,
  userId: string,
  values: {
    status: 'disabled';
    status_changed_at: Date;
    status_changed_by: string | null;
    updated_at: Date;
  },
) {
  return executor
    .updateTable('users')
    .set(values)
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();
}

export function listActiveAdminOrganizationsForUser(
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
    .select('organizations.id as orgId')
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.role', '=', 'admin')
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .orderBy('organizations.id', 'asc')
    .forUpdate('organizations')
    .execute();
}

export async function countOtherActiveAdmins(
  executor: DatabaseExecutor,
  orgId: string,
  excludedUserId: string,
): Promise<number> {
  const row = await executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('organization_memberships.org_id', '=', orgId)
    .where('organization_memberships.user_id', '!=', excludedUserId)
    .where('organization_memberships.role', '=', 'admin')
    .where('organization_memberships.status', '=', 'active')
    .where('users.status', '=', 'active')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export function updateOrganizationStatus(
  executor: DatabaseExecutor,
  orgId: string,
  values: {
    status: 'disabled';
    status_changed_at: Date;
    status_changed_by: string | null;
    updated_at: Date;
  },
) {
  return executor
    .updateTable('organizations')
    .set(values)
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
}

export async function hasOrganizationCreationReservation(
  executor: DatabaseExecutor,
  userId: string,
): Promise<boolean> {
  const row = await executor
    .selectFrom('organizations')
    .select('id')
    .where('created_by', '=', userId)
    .executeTakeFirst();
  return row !== undefined;
}

export async function countPendingInvitations(
  executor: DatabaseExecutor,
  input: { email: string; now: Date },
): Promise<number> {
  const row = await executor
    .selectFrom('organization_invitations')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_invitations.org_id',
    )
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('organization_invitations.email', '=', input.email)
    .where('organization_invitations.status', '=', 'pending')
    .where('organization_invitations.expires_at', '>', input.now)
    .where('organizations.status', '=', 'active')
    .executeTakeFirstOrThrow();
  return Number(row.count);
}
