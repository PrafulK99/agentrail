import { sql, type DatabaseExecutor } from '@agentrail/db';

export function findActiveUserByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthUserId: string,
) {
  return executor
    .selectFrom('users')
    .leftJoin('user_credentials', 'user_credentials.user_id', 'users.id')
    .select([
      'users.id as userId',
      'users.external_auth_id as externalAuthUserId',
      'user_credentials.user_id as credentialUserId',
      'user_credentials.email_verified_at as emailVerifiedAt',
    ])
    .where('users.external_auth_id', '=', externalAuthUserId)
    .where('users.status', '=', 'active')
    .executeTakeFirst();
}

export function lockActiveUserByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthUserId: string,
) {
  return executor
    .selectFrom('users')
    .leftJoin('user_credentials', 'user_credentials.user_id', 'users.id')
    .select([
      'users.id as userId',
      'users.external_auth_id as externalAuthUserId',
      'user_credentials.user_id as credentialUserId',
      'user_credentials.email_verified_at as emailVerifiedAt',
    ])
    .where('users.external_auth_id', '=', externalAuthUserId)
    .where('users.status', '=', 'active')
    .executeTakeFirst();
}

export function lockActiveOrganizationByExternalAuthId(
  executor: DatabaseExecutor,
  externalAuthOrgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalAuthOrgId',
      'organizations.agent_access_enabled as agentAccessEnabled',
    ])
    .where('organizations.external_auth_id', '=', externalAuthOrgId)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * An organization, by its own id, while it is active: the lock a Customer API
 * key's write holds, as a person's write holds it by the WorkOS id.
 */
export function lockActiveOrganizationById(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select(['organizations.id as orgId'])
    .where('organizations.id', '=', orgId)
    .where('organizations.status', '=', 'active')
    .where('organizations.deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * A workspace API key, by both tenant predicates and its id, while it is
 * live: not revoked and not expired. Held for share, so a revocation waits
 * for a write the key already started, and the next write sees it revoked.
 */
export function shareLiveApiKey(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; apiKeyId: string },
) {
  return executor
    .selectFrom('api_keys')
    .select(['api_keys.id'])
    .where('api_keys.org_id', '=', input.orgId)
    .where('api_keys.workspace_id', '=', input.workspaceId)
    .where('api_keys.id', '=', input.apiKeyId)
    .where('api_keys.revoked_at', 'is', null)
    .where((eb) =>
      eb.or([
        eb('api_keys.expires_at', 'is', null),
        eb('api_keys.expires_at', '>', sql<Date>`now()`),
      ]),
    )
    .forShare()
    .executeTakeFirst();
}

export function lockActiveMembershipForUser(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .select([
      'organization_memberships.id as membershipId',
      'organization_memberships.role as role',
    ])
    .where('organization_memberships.org_id', '=', input.orgId)
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .executeTakeFirst();
}

export function findActiveOrganizationAccess(
  executor: DatabaseExecutor,
  userId: string,
  externalAuthOrgId: string,
) {
  return executor
    .selectFrom('organizations')
    .innerJoin(
      'organization_memberships',
      'organization_memberships.org_id',
      'organizations.id',
    )
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalAuthOrgId',
      'organizations.agent_access_enabled as agentAccessEnabled',
      'organization_memberships.id as membershipId',
      'organization_memberships.role as role',
    ])
    .where('organizations.external_auth_id', '=', externalAuthOrgId)
    .where('organizations.status', '=', 'active')
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * A person's active membership in an active organization named by its own
 * id, for approving a connected app there or switching the CLI to it: the organization is the one
 * the person picked, not the one their session holds.
 */
export function findActiveOrganizationAccessById(
  executor: DatabaseExecutor,
  userId: string,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .innerJoin(
      'organization_memberships',
      'organization_memberships.org_id',
      'organizations.id',
    )
    .select([
      'organizations.id as orgId',
      'organizations.external_auth_id as externalAuthOrgId',
      'organizations.agent_access_enabled as agentAccessEnabled',
    ])
    .where('organizations.id', '=', orgId)
    .where('organizations.status', '=', 'active')
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * Holds the organization and then the workspace against deletion or a status
 * change until the transaction ends, and says whether both are live.
 *
 * Every workspace-scoped feature needs this before it writes: a soft-deleted
 * workspace still satisfies a foreign key, so nothing else catches a workspace
 * that disappeared between the route guard and the write. It lives here
 * because this directory owns tenant access resolution.
 *
 * A shared lock, never an exclusive one. Deleting a workspace or suspending
 * an organization is an update of its row, which a shared lock blocks; an
 * insert anywhere that names the workspace takes the lighter lock a foreign
 * key check takes, which a shared lock does not block and an exclusive one
 * does. When this took `for update`, one write holding Buildrunner's row made
 * every insert naming Buildrunner wait behind it, and 206 simulation runs that
 * night turned that into five-second lock timeouts in four jobs.
 *
 * It does not make writers take turns. A person's write already holds its
 * organization's row exclusively (`requireOrganizationForMutation`), which
 * this shared lock waits for; a job's runs take turns through its function's
 * per-workspace concurrency; and writes from different features that must
 * not both act on one read take an advisory lock named for what they share
 * (`lockTopicNames`).
 */
export async function shareLiveWorkspaceRow(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
) {
  const organization = await executor
    .selectFrom('organizations')
    .select(['id'])
    .where('id', '=', input.orgId)
    .where('status', '=', 'active')
    .forShare()
    .executeTakeFirst();
  if (!organization) return undefined;
  return executor
    .selectFrom('workspaces')
    .select(['id', 'org_id'])
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .forShare()
    .executeTakeFirst();
}

export function findActiveWorkspaceInOrganization(
  executor: DatabaseExecutor,
  orgId: string,
  workspaceId: string,
) {
  return executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select([
      'workspaces.id as workspaceId',
      'workspaces.org_id as orgId',
      'workspaces.name as name',
      'workspaces.website_url as websiteUrl',
      'workspaces.normalized_domain as normalizedDomain',
    ])
    .where('workspaces.org_id', '=', orgId)
    .where('workspaces.id', '=', workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

export function listActiveOrganizationsForUser(
  executor: DatabaseExecutor,
  input: { userId: string; limit: number },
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
      'organizations.name as name',
      'organizations.agent_access_enabled as agentAccessEnabled',
      'organization_memberships.id as membershipId',
      'organization_memberships.role as role',
      'organization_memberships.created_at as membershipCreatedAt',
    ])
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .orderBy('organization_memberships.created_at', 'asc')
    .orderBy('organization_memberships.id', 'asc')
    .limit(input.limit)
    .execute();
}

export function findDefaultSwitchCandidateForUser(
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
    .innerJoin('workspaces', 'workspaces.org_id', 'organizations.id')
    .select(['organizations.id as orgId', 'workspaces.id as workspaceId'])
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .where('workspaces.deleted_at', 'is', null)
    .orderBy(
      sql<number>`case when organizations.created_by = ${userId} then 0 else 1 end`,
      'asc',
    )
    .orderBy('organization_memberships.created_at', 'asc')
    .orderBy('organization_memberships.id', 'asc')
    .orderBy('workspaces.created_at', 'asc')
    .orderBy('workspaces.id', 'asc')
    .limit(1)
    .executeTakeFirst();
}

export function findActiveIngestionTarget(
  executor: DatabaseExecutor,
  ingestionKey: string,
) {
  return executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select(['workspaces.id as workspaceId', 'workspaces.org_id as orgId'])
    .where('workspaces.ingestion_key', '=', ingestionKey)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}
