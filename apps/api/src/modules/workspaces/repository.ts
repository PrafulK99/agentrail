import type { DatabaseExecutor } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { NewWorkspaceStorage } from './storage-defaults.js';

export function lockActiveOrganizationForWorkspaceMutation(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .select(['id', 'status'])
    .where('id', '=', orgId)
    .where('status', '=', 'active')
    .forUpdate()
    .executeTakeFirst();
}

export function insertWorkspace(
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

export function listWorkspacesPage(
  executor: DatabaseExecutor,
  input: { orgId: string; cursor?: TimestampIdCursor; limit: number },
) {
  let query = executor
    .selectFrom('workspaces')
    .select([
      'id',
      'org_id',
      'name',
      'website_url',
      'normalized_domain',
      'created_at',
    ])
    .where('org_id', '=', input.orgId)
    .where('deleted_at', 'is', null);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('created_at', '>', cursor.createdAt),
        expression.and([
          expression('created_at', '=', cursor.createdAt),
          expression('id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}

export function findUndeletedWorkspace(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('workspaces')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

export function lockUndeletedWorkspace(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('workspaces')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

export function renameUndeletedWorkspace(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; name: string; now: Date },
) {
  return executor
    .updateTable('workspaces')
    .set({ name: input.name, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

export function countUndeletedWorkspaces(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('workspaces')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('org_id', '=', orgId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}

export function softDeleteWorkspace(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    fields: {
      deleted_at: Date;
      deleted_by: string;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('workspaces')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

export function findWorkspaceFallback(
  executor: DatabaseExecutor,
  input: { orgId: string; excludedWorkspaceId: string },
) {
  return executor
    .selectFrom('workspaces')
    .selectAll()
    .where('org_id', '=', input.orgId)
    .where('id', '!=', input.excludedWorkspaceId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(1)
    .executeTakeFirst();
}
