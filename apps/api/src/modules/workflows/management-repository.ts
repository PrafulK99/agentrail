import type { SimulationSurface } from '@agentrail/contracts';
import { sql } from '@agentrail/db';
import type { DatabaseExecutor, Insertable, DB } from '@agentrail/db';
import { containing } from '../../domain/containing.js';
import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import {
  PAGE_SIZE,
  readInPages,
  versionInUseOf,
  type Scope,
} from './repository.js';

/**
 * The live getting-started workflows whose title another live workflow
 * shares, ignoring case (JobBoard's "Get Started with JobBoard" and "Get
 * started with JobBoard", or a person's workflow of the same title, as the
 * list groups any two rows of one title): the only rows the Workflows list
 * tells apart by their sign-up. The key test is `isGettingStartedKey`'s, in SQL. A workspace
 * holds a getting started per account, so the set is a handful of rows.
 */
export async function gettingStartedTitleTwins(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<ReadonlySet<string>> {
  const rows = await executor
    .selectFrom('workflows')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where(sql<boolean>`capability_key ~ '^[^/]+/getting-started(-|$)'`)
    .where((eb) =>
      eb(
        sql<string>`lower(title)`,
        'in',
        eb
          .selectFrom('workflows as twin')
          .select(sql<string>`lower(twin.title)`.as('title'))
          .where('twin.org_id', '=', scope.orgId)
          .where('twin.workspace_id', '=', scope.workspaceId)
          .where('twin.deleted_at', 'is', null)
          .groupBy(sql`lower(twin.title)`)
          .having((having) => having.fn.countAll(), '>', 1),
      ),
    )
    .execute();
  return new Set(rows.map(({ id }) => id));
}

export function managedWorkflowCandidates(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    cursor: TimestampIdCursor | undefined;
    q?: string;
    productKeys?: readonly string[];
  },
) {
  let query = executor
    .selectFrom('workflows')
    .select([
      'id',
      'title',
      'product_key',
      'capability_key',
      'surface',
      'created_at',
      'paused_at',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    // Listed once it has a version in use: the ready
    // version, else the newest one not superseded, so a workflow being
    // checked, or whose check failed, is listed with it.
    .where((eb) =>
      eb.exists(versionInUseOf(eb, 'workflows').select('in_use.id')),
    );
  if (input.q !== undefined) {
    const pattern = containing(input.q);
    const productKeys = input.productKeys ?? [];
    query = query.where((eb) =>
      eb.or([
        eb('title', 'ilike', pattern),
        eb('product_key', 'ilike', pattern),
        ...(productKeys.length > 0
          ? [eb('product_key', 'in', productKeys)]
          : []),
      ]),
    );
  }
  const cursor = input.cursor;
  // PostgreSQL preserves microseconds that Date drops. Archived workflows
  // retain their row, so the scoped boundary remains available after archive.
  const boundary =
    cursor &&
    executor
      .selectFrom('workflows as boundary')
      .select('boundary.created_at')
      .where('boundary.org_id', '=', scope.orgId)
      .where('boundary.workspace_id', '=', scope.workspaceId)
      .where('boundary.id', '=', cursor.id);
  return query
    .select(
      (cursor && boundary
        ? sql<
            boolean | null
          >`(created_at, id) > (${boundary}, ${cursor.id}::uuid)`
        : sql<boolean>`true`
      ).as('after_cursor'),
    )
    .orderBy('created_at')
    .orderBy('id')
    .execute();
}
export function findManagedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
) {
  return executor
    .selectFrom('workflows')
    .select([
      'id',
      'title',
      'product_key',
      'capability_key',
      'surface',
      'paused_at',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', workflowId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
/** The live workflow of one job on one surface, the oldest when there are two. */
export function findManagedWorkflowForJob(
  executor: DatabaseExecutor,
  scope: Scope,
  job: {
    productKey: string;
    capabilityKey: string;
    surface: SimulationSurface;
  },
) {
  return executor
    .selectFrom('workflows')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('product_key', '=', job.productKey)
    .where('capability_key', '=', job.capabilityKey)
    .where('surface', '=', job.surface)
    .where('deleted_at', 'is', null)
    .orderBy('created_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst();
}
export function managedVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
) {
  if (workflowIds.length === 0) return Promise.resolve([]);
  return readInPages(
    (after) => {
      let query = executor
        .selectFrom('workflow_versions')
        .leftJoin(
          'simulation_starter_repositories',
          'simulation_starter_repositories.id',
          'workflow_versions.starter_repository_id',
        )
        .select([
          'workflow_versions.id',
          'workflow_versions.workflow_id',
          'workflow_versions.version',
          'workflow_versions.status',
          'workflow_versions.attention_reason',
          'workflow_versions.status_reason',
          'workflow_versions.content',
          'workflow_versions.brand_vault_version_id',
          'workflow_versions.starter_repository_id',
          'workflow_versions.starter_revision',
          'workflow_versions.product_start',
          'workflow_versions.browser_setup',
          'workflow_versions.overlay_files_key',
          'workflow_versions.created_by',
        ])
        .select(
          'simulation_starter_repositories.name as starter_repository_name',
        )
        .where('workflow_versions.org_id', '=', scope.orgId)
        .where('workflow_versions.workspace_id', '=', scope.workspaceId)
        .where('workflow_versions.workflow_id', 'in', workflowIds);
      if (after !== undefined)
        query = query.where('workflow_versions.id', '>', after);
      return query.orderBy('workflow_versions.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
}
export function scenarioCounts(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
) {
  if (workflowIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('scenarios')
    .select(['workflow_id', (eb) => eb.fn.countAll<number>().as('count')])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', 'in', workflowIds)
    .where('deleted_at', 'is', null)
    .groupBy('workflow_id')
    .execute();
}
export function managedScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
) {
  return readInPages(
    (after) => {
      let query = executor
        .selectFrom('scenarios as s')
        .innerJoinLateral(
          (eb) =>
            eb
              .selectFrom('scenario_versions as v')
              .select(['v.ask_text', 'v.persona', 'v.version'])
              .whereRef('v.org_id', '=', 's.org_id')
              .whereRef('v.workspace_id', '=', 's.workspace_id')
              .whereRef('v.scenario_id', '=', 's.id')
              .orderBy('v.version', 'desc')
              .limit(1)
              .as('v'),
          (join) => join.onTrue(),
        )
        .select([
          's.id',
          's.kind',
          's.held_out',
          's.paused_at',
          'v.ask_text',
          'v.persona',
          'v.version',
        ])
        .where('s.org_id', '=', scope.orgId)
        .where('s.workspace_id', '=', scope.workspaceId)
        .where('s.workflow_id', '=', workflowId)
        .where('s.deleted_at', 'is', null);
      if (after !== undefined) query = query.where('s.id', '>', after);
      return query.orderBy('s.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
}
export function insertManagedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    title: string;
    productKey: string;
    /** Null when a Customer API key adds it: a key is no person. */
    userId: string | null;
    now: Date;
    /** A workflow added in a sentence names its job and surface. */
    capabilityKey?: string;
    surface?: SimulationSurface;
  },
) {
  return executor
    .insertInto('workflows')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      title: input.title,
      product_key: input.productKey,
      capability_key: input.capabilityKey ?? null,
      surface: input.surface ?? null,
      created_by: input.userId,
      created_at: input.now,
      updated_at: input.now,
    })
    .returning(['id', 'title', 'product_key', 'capability_key', 'surface'])
    .executeTakeFirstOrThrow();
}
export function renameManagedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
  title: string,
  now: Date,
) {
  return executor
    .updateTable('workflows')
    .set({ title, updated_at: now })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', workflowId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
export function insertManagedVersion(
  executor: DatabaseExecutor,
  row: Insertable<DB['workflow_versions']>,
) {
  return executor
    .insertInto('workflow_versions')
    .values(row)
    .returning('id')
    .executeTakeFirstOrThrow();
}
export async function archiveManagedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
  fields: ReturnType<typeof buildSoftDelete>,
) {
  await deleteWorkflowScenarios(executor, scope, workflowId, fields, {
    onlyUntouchedGenerated: false,
  });
  return executor
    .updateTable('workflows')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', workflowId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
/** Soft-deletes the workflow's live scenarios; returns their ids. */
export async function deleteWorkflowScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
  fields: ReturnType<typeof buildSoftDelete>,
  options: {
    /**
     * Only asks generation wrote that no person changed: not created by a
     * person, and never saved by one or for one (every save is a
     * `scenario.updated` fact naming the person as its authority, also when
     * an agent or Ask Agentrail saved it for them; generation's and the
     * catalogue's name none). A person's ask is never rewritten.
     */
    readonly onlyUntouchedGenerated: boolean;
  },
) {
  let query = executor
    .updateTable('scenarios')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', workflowId)
    .where('deleted_at', 'is', null);
  if (options.onlyUntouchedGenerated)
    query = query
      .where('created_by', 'is', null)
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom('audit_events')
              .select('audit_events.id')
              .where('audit_events.org_id', '=', scope.orgId)
              .where('audit_events.action', '=', 'scenario.updated')
              .where('audit_events.resource_type', '=', 'scenario')
              .whereRef('audit_events.resource_id', '=', 'scenarios.id')
              .where('audit_events.authority_user_id', 'is not', null),
          ),
        ),
      );
  const rows = await query.returning('id').execute();
  return rows.map(({ id }) => id);
}
export function managedStarter(executor: DatabaseExecutor, id: string) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['id', 'ref'])
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
export function managedVaultVersion(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('brand_vault_versions')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .executeTakeFirst();
}

export function managedProduct(
  executor: DatabaseExecutor,
  scope: Scope,
  key: string,
) {
  return executor
    .selectFrom('brand_entities')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', 'product')
    .where('key', '=', key)
    .executeTakeFirst();
}

/** Only the active definition's readiness, selected in SQL for each list row. */
export function managedVersionsForList(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
) {
  if (workflowIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('workflows as w')
    .innerJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'w')
          .select([
            'in_use.id',
            'in_use.workflow_id',
            'in_use.version',
            'in_use.status',
            'in_use.product_start',
            'in_use.created_by',
          ])
          .as('v'),
      (join) => join.onTrue(),
    )
    .select([
      'v.id',
      'v.workflow_id',
      'v.version',
      'v.status',
      'v.product_start',
      'v.created_by',
    ])
    .where('w.org_id', '=', scope.orgId)
    .where('w.workspace_id', '=', scope.workspaceId)
    .where('w.id', 'in', workflowIds)
    .execute();
}

/**
 * Moves a live workflow to another surface. The person who moved it becomes
 * its person (decided 2026-11-21): a moved workflow is a person's, attempted
 * and placed as one; who moved it is also in the audit log.
 */
export function moveManagedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly workflowId: string;
    readonly surface: SimulationSurface;
    readonly movedBy: string;
    readonly now: Date;
  },
) {
  return executor
    .updateTable('workflows')
    .set({
      surface: input.surface,
      created_by: input.movedBy,
      updated_at: input.now,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.workflowId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/** A job a person removed from these surfaces; writing from attempts skips them. */
export async function removeJobSurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
  job: {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surfaces: readonly SimulationSurface[];
  },
) {
  if (job.surfaces.length === 0) return;
  await executor
    .insertInto('workflow_surfaces_removed')
    .values(
      job.surfaces.map((surface) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: job.productKey,
        capability_key: job.capabilityKey,
        surface,
      })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/** A person added the job on these surfaces by hand: they are no longer removed. */
export async function restoreJobSurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
  job: {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surfaces: readonly SimulationSurface[];
  },
) {
  if (job.surfaces.length === 0) return;
  await executor
    .deleteFrom('workflow_surfaces_removed')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('product_key', '=', job.productKey)
    .where('capability_key', '=', job.capabilityKey)
    .where('surface', 'in', job.surfaces)
    .execute();
}

export function updateWorkflowPause(
  db: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
  paused: boolean,
  at: Date,
) {
  return db
    .updateTable('workflows')
    .set({ paused_at: paused ? at : null })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', ids)
    .where('paused_at', paused ? 'is' : 'is not', null)
    .returning('id')
    .execute();
}

export function selectedWorkflowIds(
  db: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
  lock = true,
) {
  const query = db
    .selectFrom('workflows')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', ids);
  return (lock ? query.forNoKeyUpdate() : query).execute();
}
