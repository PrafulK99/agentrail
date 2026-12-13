import {
  sql,
  type DatabaseExecutor,
  type SdkSetupDiscoveryFailure,
  type SdkSetupDiscoveryStatus,
  type SdkSetupHostsFrom,
  type SdkSetupSdkPackage,
  type SdkSetupServiceKind,
  type SdkSetupServiceRuntime,
} from '@agentrail/db';

/**
 * SDK setup's plans, plan repositories and services. Every read and
 * write filters by the resolved `org_id` and `workspace_id`; the discovery
 * job takes both from its event. `integration_connections` has no
 * `(org_id, workspace_id, id)` key, so a plan's connection is read by its
 * id with both predicates too.
 */

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** The workspace's live GitHub connection, paused or connected, if it has one. */
export function findLiveGithubConnection(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  return executor
    .selectFrom('integration_connections')
    .select(['id', 'external_id', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('provider', '=', 'github')
    .where('status', '<>', 'disconnected')
    .executeTakeFirst();
}

export function findPlanOfConnection(
  executor: DatabaseExecutor,
  scope: Scope,
  connectionId: string,
) {
  return executor
    .selectFrom('sdk_setup_plans')
    .select(['id', 'connection_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('connection_id', '=', connectionId)
    .executeTakeFirst();
}

/**
 * The plan of the workspace's connection, locked: a tick waits on another
 * tick of the same plan, so the plan's repository cap and its one row per
 * repository hold under concurrent ticks.
 */
export function lockPlanOfConnection(
  executor: DatabaseExecutor,
  scope: Scope,
  connectionId: string,
) {
  return executor
    .selectFrom('sdk_setup_plans')
    .select(['id', 'connection_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('connection_id', '=', connectionId)
    .forUpdate()
    .executeTakeFirst();
}

/** How many repositories are still in the plan. */
export async function countLivePlanRepositories(
  executor: DatabaseExecutor,
  scope: Scope,
  planId: string,
): Promise<number> {
  const row = await executor
    .selectFrom('sdk_setup_plan_repositories')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', planId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/** One plan per workspace and connection: a second insert of it changes nothing. */
export async function insertPlan(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly connectionId: string;
    readonly createdBy: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .insertInto('sdk_setup_plans')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      connection_id: input.connectionId,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict.constraint('sdk_setup_plans_connection_unique').doNothing(),
    )
    .execute();
}

/** A plan of the workspace, with its connection's state and installation. */
export function findPlanWithConnection(
  executor: DatabaseExecutor,
  scope: Scope,
  planId: string,
) {
  return executor
    .selectFrom('sdk_setup_plans as plan')
    .innerJoin('integration_connections as connection', (join) =>
      join
        .onRef('connection.id', '=', 'plan.connection_id')
        .onRef('connection.org_id', '=', 'plan.org_id')
        .onRef('connection.workspace_id', '=', 'plan.workspace_id'),
    )
    .select([
      'plan.id',
      'plan.connection_id',
      'connection.status as connection_status',
      'connection.external_id as installation_id',
    ])
    .where('plan.org_id', '=', scope.orgId)
    .where('plan.workspace_id', '=', scope.workspaceId)
    .where('plan.id', '=', planId)
    .executeTakeFirst();
}

const repositoryColumns = [
  'id',
  'plan_id',
  'github_repository_id',
  'full_name',
  'default_branch',
  'status',
  'status_changed_at',
  'discovery_failure',
  'discovered_commit',
  'unsupported_manifests',
  'deleted_at',
  'discovery_run_id',
] as const;

/** The plan's repositories still in it, by full name. */
export function listPlanRepositories(
  executor: DatabaseExecutor,
  scope: Scope,
  planId: string,
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', planId)
    .where('deleted_at', 'is', null)
    .orderBy('full_name')
    .orderBy('id')
    .execute();
}

/** A repository of the plan by GitHub's id, unticked too, locked for its change. */
export function lockPlanRepositoryByGithubId(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly githubRepositoryId: string },
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', input.planId)
    .where('github_repository_id', '=', input.githubRepositoryId)
    .forUpdate()
    .executeTakeFirst();
}

/** A repository still in the plan, locked for its change. */
export function lockLivePlanRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly planRepositoryId: string },
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', input.planId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** A repository still in some plan of the workspace, by its own id, locked. */
export function lockLivePlanRepositoryById(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryId: string,
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', planRepositoryId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** A repository still in the plan, by its own id. */
export function findLivePlanRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly planRepositoryId: string },
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', input.planId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * The plan's repositories still in it named `owner/name`, ignoring case as
 * GitHub does: `agentrail setup apply --repo` names one so. Two rows can
 * answer only when one was renamed on GitHub and another took its old name,
 * which the caller refuses rather than guess.
 */
export function listLivePlanRepositoriesNamed(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly fullName: string },
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(repositoryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', input.planId)
    .where(sql<string>`lower(full_name)`, '=', input.fullName.toLowerCase())
    .where('deleted_at', 'is', null)
    .limit(2)
    .execute();
}

/**
 * Adds a repository to the plan, `pending` under the ask `requestId` its
 * event carries; undefined when a concurrent tick of it added it first,
 * whose row the caller then locks.
 */
export async function insertPlanRepository(
  executor: DatabaseExecutor,
  input: Scope & {
    readonly planId: string;
    readonly githubRepositoryId: string;
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly requestId: string;
    readonly createdBy: string;
    readonly now: Date;
  },
): Promise<string | undefined> {
  const row = await executor
    .insertInto('sdk_setup_plan_repositories')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      plan_id: input.planId,
      github_repository_id: input.githubRepositoryId,
      full_name: input.fullName,
      default_branch: input.defaultBranch,
      status: 'pending',
      discovery_request_id: input.requestId,
      status_changed_at: input.now,
      status_changed_by: input.createdBy,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) =>
      conflict
        .constraint('sdk_setup_plan_repositories_repository_unique')
        .doNothing(),
    )
    .returning('id')
    .executeTakeFirst();
  return row?.id;
}

/**
 * Ticks an unticked repository again: the same row, so its attempts, their
 * numbering and its pull requests carry on (database design §2.2). Its
 * discovery starts over; its last services and commit stay until it ends.
 */
export async function restorePlanRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly fullName: string;
    readonly defaultBranch: string;
    /** The new ask, which its event carries. */
    readonly requestId: string;
    readonly change: {
      readonly status: 'pending';
      readonly status_changed_at: Date;
      readonly status_changed_by: string | null;
      readonly updated_at: Date;
    };
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({
      ...input.change,
      full_name: input.fullName,
      default_branch: input.defaultBranch,
      discovery_failure: null,
      discovery_request_id: input.requestId,
      discovery_run_id: null,
      deleted_at: null,
      deleted_by: null,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is not', null)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Unticks a repository: `buildSoftDelete`'s fields, only from a live row. */
export async function softDeletePlanRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly deletion: {
      readonly deleted_at: Date;
      readonly deleted_by: string;
      readonly updated_at: Date;
    };
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set(input.deletion)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Whether a Cloud attempt of the repository is queued, running or publishing. */
export async function hasLiveCloudAttempt(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryId: string,
): Promise<boolean> {
  const row = await executor
    .selectFrom('sdk_setup_attempts')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', planRepositoryId)
    .where('mode', '=', 'cloud')
    .where('status', 'in', ['queued', 'running', 'publishing'])
    .executeTakeFirst();
  return row !== undefined;
}

interface StatusChange<Status extends SdkSetupDiscoveryStatus> {
  readonly status: Status;
  readonly status_changed_at: Date;
  readonly status_changed_by: string | null;
  readonly updated_at: Date;
}

/**
 * Asks for a repository's discovery again (Scan again, or a tick resending a
 * lost ask), from any status: `buildStatusChange`'s fields, its reason
 * cleared, the new ask `requestId` its event carries, and no run owning it,
 * so a run still running, retrying or not yet begun for an older ask can no
 * longer begin, write or end it.
 */
export async function requestDiscovery(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly requestId: string;
    readonly change: StatusChange<'pending'>;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({
      ...input.change,
      discovery_failure: null,
      discovery_request_id: input.requestId,
      discovery_run_id: null,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Starts the discovery the ask `requestId` asked for `running`, owned by the
 * Inngest run `runId`: from `pending`, or again from `running` when that run
 * began it already (its `begin` step retried after it committed). Every ask
 * writes a new `requestId`, so a run of an older ask, cancelled or delayed,
 * never matches, and no run takes over another's.
 */
export async function beginDiscovery(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly requestId: string;
    readonly runId: string;
    readonly change: StatusChange<'running'>;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({ ...input.change, discovery_run_id: input.runId })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .where('discovery_request_id', '=', input.requestId)
    .where((eb) =>
      eb.or([
        eb('status', '=', 'pending'),
        eb.and([
          eb('status', '=', 'running'),
          eb('discovery_run_id', '=', input.runId),
        ]),
      ]),
    )
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Ends a discovery `failed` with its reason, only for the run of the ask
 * `requestId`: `running` and owned by `runId`, or still `pending` under that
 * ask (the run failed before it began). False when a newer ask or another
 * run owns the row now, or it moved on.
 */
export async function failDiscovery(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly requestId: string;
    readonly runId: string;
    readonly change: StatusChange<'failed'>;
    readonly failure: SdkSetupDiscoveryFailure;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({
      ...input.change,
      discovery_failure: input.failure,
      discovery_run_id: null,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .where('discovery_request_id', '=', input.requestId)
    .where((eb) =>
      eb.or([
        eb('status', '=', 'pending'),
        eb.and([
          eb('status', '=', 'running'),
          eb('discovery_run_id', '=', input.runId),
        ]),
      ]),
    )
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** A plan repository the discovery job reads: live, with its plan's connection. */
export function findRepositoryForDiscovery(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryId: string,
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories as repository')
    .innerJoin('sdk_setup_plans as plan', (join) =>
      join
        .onRef('plan.id', '=', 'repository.plan_id')
        .onRef('plan.org_id', '=', 'repository.org_id')
        .onRef('plan.workspace_id', '=', 'repository.workspace_id'),
    )
    .innerJoin('integration_connections as connection', (join) =>
      join
        .onRef('connection.id', '=', 'plan.connection_id')
        .onRef('connection.org_id', '=', 'plan.org_id')
        .onRef('connection.workspace_id', '=', 'plan.workspace_id'),
    )
    .select([
      'repository.id',
      'repository.github_repository_id',
      'repository.full_name',
      'repository.status',
      'repository.discovered_commit',
      'connection.status as connection_status',
      'connection.external_id as installation_id',
    ])
    .where('repository.org_id', '=', scope.orgId)
    .where('repository.workspace_id', '=', scope.workspaceId)
    .where('repository.id', '=', planRepositoryId)
    .where('repository.deleted_at', 'is', null)
    .executeTakeFirst();
}

export interface DiscoveredServiceRow {
  readonly appPath: string;
  readonly kind: SdkSetupServiceKind;
  readonly runtime: SdkSetupServiceRuntime;
  readonly framework: string | null;
  readonly manifestPath: string;
  readonly existingSdk: SdkSetupSdkPackage | null;
  readonly existingSdkRange: string | null;
  readonly serviceName: string;
  readonly hosts: readonly string[];
  readonly hostsFrom: SdkSetupHostsFrom | null;
}

/**
 * Writes what discovery found, by (plan repository, folder, kind): a
 * service found again keeps the Admin's tick, name and source, and the
 * hosts the Admin typed; hosts discovery proposed are proposed again.
 */
export async function upsertDiscoveredServices(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly services: readonly DiscoveredServiceRow[];
    readonly now: Date;
  },
): Promise<void> {
  if (input.services.length === 0) return;
  await executor
    .insertInto('sdk_setup_services')
    .values(
      input.services.map((service) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        plan_repository_id: input.planRepositoryId,
        app_path: service.appPath,
        kind: service.kind,
        runtime: service.runtime,
        framework: service.framework,
        manifest_path: service.manifestPath,
        existing_sdk: service.existingSdk,
        existing_sdk_range: service.existingSdkRange,
        service_name: service.serviceName,
        hosts: [...service.hosts],
        hosts_from: service.hostsFrom,
        created_at: input.now,
        updated_at: input.now,
      })),
    )
    .onConflict((conflict) =>
      conflict.constraint('sdk_setup_services_folder_kind_unique').doUpdateSet({
        runtime: (eb) => eb.ref('excluded.runtime'),
        framework: (eb) => eb.ref('excluded.framework'),
        manifest_path: (eb) => eb.ref('excluded.manifest_path'),
        existing_sdk: (eb) => eb.ref('excluded.existing_sdk'),
        existing_sdk_range: (eb) => eb.ref('excluded.existing_sdk_range'),
        hosts: sql<
          string[]
        >`case when sdk_setup_services.hosts_from = 'admin' then sdk_setup_services.hosts else excluded.hosts end`,
        hosts_from: sql<SdkSetupHostsFrom | null>`case when sdk_setup_services.hosts_from = 'admin' then sdk_setup_services.hosts_from else excluded.hosts_from end`,
        updated_at: input.now,
      }),
    )
    .execute();
}

/** Deletes the repository's services discovery no longer found. */
export async function deleteServicesNotFound(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly found: readonly { appPath: string; kind: SdkSetupServiceKind }[];
  },
): Promise<void> {
  let query = executor
    .deleteFrom('sdk_setup_services')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', input.planRepositoryId);
  if (input.found.length > 0)
    query = query.where(
      sql<boolean>`(app_path, kind::text) not in (${sql.join(
        input.found.map(
          (service) => sql`(${service.appPath}, ${service.kind})`,
        ),
      )})`,
    );
  await query.execute();
}

/**
 * Ends a running discovery `discovered`, only for the run that owns it. A
 * discovery at a new commit names
 * it and the manifests with no SDK; one that found the commit already read
 * keeps both, and only follows a rename.
 */
export async function recordDiscovered(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly runId: string;
    readonly fullName: string;
    readonly defaultBranch: string;
    readonly read: {
      readonly discoveredCommit: string;
      readonly unsupportedManifests: readonly string[];
    } | null;
    readonly change: {
      readonly status: 'discovered';
      readonly status_changed_at: Date;
      readonly status_changed_by: string | null;
      readonly updated_at: Date;
    };
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({
      ...input.change,
      full_name: input.fullName,
      default_branch: input.defaultBranch,
      discovery_failure: null,
      discovery_run_id: null,
      ...(input.read === null
        ? {}
        : {
            discovered_commit: input.read.discoveredCommit,
            unsupported_manifests: [...input.read.unsupportedManifests],
          }),
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.planRepositoryId)
    .where('deleted_at', 'is', null)
    .where('status', '=', 'running')
    .where('discovery_run_id', '=', input.runId)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

const serviceColumns = [
  'id',
  'plan_repository_id',
  'app_path',
  'kind',
  'runtime',
  'framework',
  'manifest_path',
  'existing_sdk',
  'existing_sdk_range',
  'selected',
  'service_name',
  'hosts',
  'hosts_from',
  'journey_source_id',
] as const;

/** The services of the given repositories of the workspace. */
export function listServices(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryIds: readonly string[],
) {
  if (planRepositoryIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('sdk_setup_services')
    .select(serviceColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', 'in', planRepositoryIds)
    .orderBy('app_path')
    .orderBy('kind')
    .execute();
}

/** A service of a repository still in the plan, locked for its change. */
export function lockService(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly serviceId: string },
) {
  return executor
    .selectFrom('sdk_setup_services as service')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'service.plan_repository_id')
        .onRef('repository.org_id', '=', 'service.org_id')
        .onRef('repository.workspace_id', '=', 'service.workspace_id'),
    )
    .select([
      'service.id',
      'service.kind',
      'service.hosts',
      'service.hosts_from',
    ])
    .where('service.org_id', '=', scope.orgId)
    .where('service.workspace_id', '=', scope.workspaceId)
    .where('service.id', '=', input.serviceId)
    .where('repository.plan_id', '=', input.planId)
    .where('repository.deleted_at', 'is', null)
    .forUpdate('service')
    .executeTakeFirst();
}

export async function updateService(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly serviceId: string;
    readonly set: {
      readonly selected?: boolean;
      readonly service_name?: string;
      readonly hosts?: string[];
      readonly hosts_from?: SdkSetupHostsFrom | null;
      readonly journey_source_id?: string | null;
      readonly updated_at: Date;
    };
  },
): Promise<void> {
  await executor
    .updateTable('sdk_setup_services')
    .set(input.set)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.serviceId)
    .execute();
}

/** The workspace's live sources a service can send through, with a browser source's public key. */
export function listLiveSources(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('journey_sources')
    .select(['id', 'kind', 'label', 'public_key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('revoked_at', 'is', null)
    .where('kind', 'in', ['edge', 'browser', 'node'])
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}
