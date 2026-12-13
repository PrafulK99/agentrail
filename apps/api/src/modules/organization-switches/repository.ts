import type { DatabaseExecutor } from '@agentrail/db';

export function findSwitchMembership(
  executor: DatabaseExecutor,
  input: { userId: string; targetOrgId: string },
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
      'organizations.external_auth_id as externalAuthOrgId',
      'organizations.name as orgName',
      'organization_memberships.role as role',
      'organization_memberships.journey_alert_emails as journeyAlertEmails',
    ])
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.org_id', '=', input.targetOrgId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}

export function findSwitchWorkspace(
  executor: DatabaseExecutor,
  input: { orgId: string; preferredWorkspaceId?: string },
) {
  let query = executor
    .selectFrom('workspaces')
    .select([
      'id',
      'org_id as orgId',
      'name',
      'website_url as websiteUrl',
      'normalized_domain as normalizedDomain',
      'created_at as createdAt',
    ])
    .where('org_id', '=', input.orgId)
    .where('deleted_at', 'is', null);
  if (input.preferredWorkspaceId) {
    query = query.where('id', '=', input.preferredWorkspaceId);
  }
  return query
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(1)
    .executeTakeFirst();
}

export function listContextWorkspaces(
  executor: DatabaseExecutor,
  input: { orgId: string; limit: number },
) {
  return executor
    .selectFrom('workspaces')
    .select([
      'id',
      'org_id as orgId',
      'name',
      'website_url as websiteUrl',
      'normalized_domain as normalizedDomain',
      'created_at as createdAt',
    ])
    .where('org_id', '=', input.orgId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}
