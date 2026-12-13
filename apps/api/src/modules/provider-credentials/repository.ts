import type { OrganizationByokProvider } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

export function listLiveOrganizationProviderCredentials(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organization_provider_credentials')
    .select(['id', 'provider', 'base_url', 'created_at', 'updated_at'])
    .where('org_id', '=', orgId)
    .where('deleted_at', 'is', null)
    .orderBy('provider', 'asc')
    .execute();
}

export function findLiveOrganizationProviderCredentialsByProviders(
  executor: DatabaseExecutor,
  orgId: string,
  providers: readonly string[],
) {
  if (providers.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('organization_provider_credentials')
    .select(['id', 'provider'])
    .where('org_id', '=', orgId)
    .where('provider', 'in', [...new Set(providers)])
    .where('deleted_at', 'is', null)
    .execute();
}

export function findLiveOrganizationProviderCredentialForUpdate(
  executor: DatabaseExecutor,
  orgId: string,
  provider: OrganizationByokProvider,
) {
  return executor
    .selectFrom('organization_provider_credentials')
    .selectAll()
    .where('org_id', '=', orgId)
    .where('provider', '=', provider)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

export function insertOrganizationProviderCredential(
  executor: DatabaseExecutor,
  row: {
    readonly id: string;
    readonly org_id: string;
    readonly provider: OrganizationByokProvider;
    readonly base_url: string | null;
    readonly secret: string;
    readonly created_by: string | null;
    readonly created_at: Date;
    readonly updated_at: Date;
  },
) {
  return executor
    .insertInto('organization_provider_credentials')
    .values(row)
    .returning(['id', 'provider', 'base_url', 'created_at', 'updated_at'])
    .executeTakeFirstOrThrow();
}

export function updateOrganizationProviderCredential(
  executor: DatabaseExecutor,
  orgId: string,
  id: string,
  fields: {
    readonly base_url: string | null;
    readonly secret: string;
    readonly updated_at: Date;
  },
) {
  return executor
    .updateTable('organization_provider_credentials')
    .set(fields)
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .returning(['id', 'provider', 'base_url', 'created_at', 'updated_at'])
    .executeTakeFirstOrThrow();
}

export function softDeleteOrganizationProviderCredential(
  executor: DatabaseExecutor,
  orgId: string,
  provider: OrganizationByokProvider,
  fields: {
    readonly deleted_at: Date;
    readonly deleted_by: string | null;
    readonly updated_at: Date;
  },
) {
  return executor
    .updateTable('organization_provider_credentials')
    .set({
      secret: null,
      base_url: null,
      deleted_at: fields.deleted_at,
      deleted_by: fields.deleted_by,
      updated_at: fields.updated_at,
    })
    .where('org_id', '=', orgId)
    .where('provider', '=', provider)
    .where('deleted_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}

/**
 * Unscoped internal gateway lookup: resolves the exact frozen BYOK credential
 * bound to a run at launch, verified against the execution's `org_id`,
 * `run.byok_provider_credential_id`, and `provider`.
 * Documented in `the design`.
 */
export function findFrozenByokCredentialForExecution(
  executor: DatabaseExecutor,
  executionId: string,
  credentialId: string,
  provider: string,
) {
  return executor
    .selectFrom('simulation_executions as e')
    .innerJoin('simulation_runs as r', (join) =>
      join
        .onRef('r.org_id', '=', 'e.org_id')
        .onRef('r.workspace_id', '=', 'e.workspace_id')
        .onRef('r.id', '=', 'e.run_id'),
    )
    .innerJoin('organization_provider_credentials as c', (join) =>
      join
        .onRef('c.org_id', '=', 'e.org_id')
        .onRef('c.id', '=', 'r.byok_provider_credential_id')
        .on('c.provider', '=', provider)
        .on('c.deleted_at', 'is', null),
    )
    .select(['c.id', 'c.org_id', 'c.provider', 'c.base_url', 'c.secret'])
    .where('e.id', '=', executionId)
    .where('c.id', '=', credentialId)
    .executeTakeFirst();
}
