import type { DatabaseExecutor } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { NewWorkspaceStorage } from '../workspaces/storage-defaults.js';

export function lockUserForOrganizationSetup(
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

export function findOrganizationByCreator(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('created_by', '=', userId)
    .executeTakeFirst();
}

export function insertPendingOrganization(
  executor: DatabaseExecutor,
  input: { name: string; createdBy: string; now: Date },
) {
  return executor
    .insertInto('organizations')
    .values({
      name: input.name,
      created_by: input.createdBy,
      external_auth_id: null,
      status: 'pending_setup',
      status_changed_at: input.now,
      updated_at: input.now,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function insertInitialWorkspace(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    name: string;
    websiteUrl: string;
    normalizedDomain: string;
    ingestionKey: string;
    createdBy: string;
    now: Date;
    storage: NewWorkspaceStorage;
  },
) {
  return executor
    .insertInto('workspaces')
    .values({
      org_id: input.orgId,
      name: input.name,
      website_url: input.websiteUrl,
      normalized_domain: input.normalizedDomain,
      ingestion_key: input.ingestionKey,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
      deleted_at: null,
      deleted_by: null,
      ...input.storage,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export function lockOrganization(executor: DatabaseExecutor, orgId: string) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .forUpdate()
    .executeTakeFirst();
}

export function activateOrganization(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    externalAuthId: string;
    changedBy: string;
    now: Date;
  },
) {
  return executor
    .updateTable('organizations')
    .set({
      external_auth_id: input.externalAuthId,
      status: 'active',
      status_changed_at: input.now,
      status_changed_by: input.changedBy,
      updated_at: input.now,
    })
    .where('id', '=', input.orgId)
    .where('status', '=', 'pending_setup')
    .returningAll()
    .executeTakeFirst();
}

export function insertCreatorMembership(
  executor: DatabaseExecutor,
  input: {
    externalAuthId: string;
    orgId: string;
    userId: string;
    now: Date;
  },
) {
  return executor
    .insertInto('organization_memberships')
    .values({
      external_auth_id: input.externalAuthId,
      org_id: input.orgId,
      user_id: input.userId,
      role: 'admin',
      status: 'active',
      status_changed_at: input.now,
      status_changed_by: input.userId,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'user_id']).doNothing(),
    )
    .returningAll()
    .executeTakeFirst();
}

export function findOrganizationBootstrap(
  executor: DatabaseExecutor,
  input: { orgId: string; userId: string },
) {
  return executor
    .selectFrom('organizations')
    .innerJoin('workspaces', 'workspaces.org_id', 'organizations.id')
    .innerJoin(
      'organization_memberships',
      'organization_memberships.org_id',
      'organizations.id',
    )
    .select([
      'organizations.id as orgId',
      'organizations.name as orgName',
      'workspaces.id as workspaceId',
      'workspaces.name as workspaceName',
      'workspaces.website_url as websiteUrl',
      'workspaces.normalized_domain as normalizedDomain',
      'workspaces.ingestion_key as ingestionKey',
    ])
    .where('organizations.id', '=', input.orgId)
    .where('organizations.status', '=', 'active')
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('workspaces.deleted_at', 'is', null)
    .orderBy('workspaces.created_at', 'asc')
    .orderBy('workspaces.id', 'asc')
    .limit(1)
    .executeTakeFirst();
}

export function listCurrentUserOrganizationsPage(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    cursor?: TimestampIdCursor;
    limit: number;
  },
) {
  let query = executor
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
      'organization_memberships.role as role',
      'organization_memberships.created_at as membershipCreatedAt',
      'organization_memberships.id as membershipId',
    ])
    // One domain per organization. Joining workspaces would repeat a row for
    // every workspace and break this page's limit.
    .select((expression) =>
      expression
        .selectFrom('workspaces')
        .select('workspaces.normalized_domain')
        .whereRef('workspaces.org_id', '=', 'organizations.id')
        .where('workspaces.deleted_at', 'is', null)
        .orderBy('workspaces.created_at', 'asc')
        .orderBy('workspaces.id', 'asc')
        .limit(1)
        .as('normalizedDomain'),
    )
    .where('organization_memberships.user_id', '=', input.userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organizations.status', '=', 'active');
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression(
          'organization_memberships.created_at',
          '>',
          cursor.createdAt,
        ),
        expression.and([
          expression(
            'organization_memberships.created_at',
            '=',
            cursor.createdAt,
          ),
          expression('organization_memberships.id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('organization_memberships.created_at', 'asc')
    .orderBy('organization_memberships.id', 'asc')
    .limit(input.limit)
    .execute();
}

export function findActiveOrganizationById(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .where('status', '=', 'active')
    .executeTakeFirst();
}

export function renameActiveOrganization(
  executor: DatabaseExecutor,
  input: { orgId: string; name: string; now: Date },
) {
  return executor
    .updateTable('organizations')
    .set({ name: input.name, updated_at: input.now })
    .where('id', '=', input.orgId)
    .where('status', '=', 'active')
    .returningAll()
    .executeTakeFirst();
}

export function requestOrganizationLifecycleLock(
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
