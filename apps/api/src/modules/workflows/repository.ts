import type {
  SimulationSurface,
  WorkflowAttentionReason,
  WorkflowBrowserSetup,
  WorkflowContent,
  WorkflowProductStart,
  WorkflowVersionBasis,
  WorkflowVersionStatus,
} from '@agentrail/contracts';
import { readWorkflowContent } from '@agentrail/contracts';
import type { DB, DatabaseExecutor, Json } from '@agentrail/db';
import { sql, type ExpressionBuilder } from '@agentrail/db';
import { removedKeyOf } from '../scenarios/mix-order.js';

/**
 * The workflows tables. Every read and write carries both scope ids; the
 * starters are platform data with no tenant. Sets are read in one query and
 * written in one statement per kind of row.
 */

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * The version in use of the workflow the outer query names `workflow`: its ready version, else its newest version that isn't
 * superseded, leaving out a generated version newer than a person's version
 * that is not superseded (decided 2026-11-21: a person's version is never
 * taken out of use by an attempt; generation writes beside it). `versionInUse` in `version-in-use.ts` is the same rule over
 * rows already read; the two are proven to agree on the same rows. Joined on
 * both scope ids and the workflow, as a lateral subquery or inside `exists`;
 * the caller selects the columns it needs.
 */
export function versionInUseOf<Tables, From extends keyof Tables>(
  eb: ExpressionBuilder<Tables, From>,
  workflow: 'workflows' | 'w',
) {
  // The outer workflow is named by alias, so its columns are raw references.
  return (eb as unknown as ExpressionBuilder<DB, never>)
    .selectFrom('workflow_versions as in_use')
    .where('in_use.org_id', '=', sql.ref<string>(`${workflow}.org_id`))
    .where(
      'in_use.workspace_id',
      '=',
      sql.ref<string>(`${workflow}.workspace_id`),
    )
    .where('in_use.workflow_id', '=', sql.ref<string>(`${workflow}.id`))
    .where('in_use.status', '<>', 'superseded')
    .where(
      sql<boolean>`not (in_use.created_by is null and exists (
        select 1 from workflow_versions as person
        where person.org_id = in_use.org_id
          and person.workspace_id = in_use.workspace_id
          and person.workflow_id = in_use.workflow_id
          and person.created_by is not null
          and person.status <> 'superseded'
          and person.version < in_use.version
      ))`,
    )
    .orderBy(sql`in_use.status = 'ready'`, 'desc')
    .orderBy('in_use.version', 'desc')
    .limit(1);
}

/**
 * The content of the version in use of the live workflow for this job: the
 * product, the capability and the surface. Nothing makes the three unique,
 * so the oldest such workflow answers, as `findWorkflowsForCapabilities`
 * orders them. Undefined when no live workflow has a version in use.
 */
export async function findJobContentInUse(
  executor: DatabaseExecutor,
  scope: Scope,
  job: {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surface: SimulationSurface;
  },
): Promise<unknown> {
  const row = await executor
    .selectFrom('workflows')
    .innerJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'workflows').select('in_use.content').as('in_use'),
      (join) => join.onTrue(),
    )
    .select('in_use.content')
    .where('workflows.org_id', '=', scope.orgId)
    .where('workflows.workspace_id', '=', scope.workspaceId)
    .where('workflows.deleted_at', 'is', null)
    .where('workflows.product_key', '=', job.productKey)
    .where('workflows.capability_key', '=', job.capabilityKey)
    .where('workflows.surface', '=', job.surface)
    .orderBy('workflows.created_at')
    .orderBy('workflows.id')
    .limit(1)
    .executeTakeFirst();
  return row?.content;
}

/** Rows per query when a job reads a whole workspace's set. */
export const PAGE_SIZE = 500;

/**
 * Reads a whole set in pages ordered by id, so every query is bounded:
 * `page` returns the rows after the given id, at most `PAGE_SIZE` of them.
 */
export async function readInPages<Row>(
  page: (afterId: string | undefined) => Promise<Row[]>,
  idOf: (row: Row) => string,
): Promise<Row[]> {
  const rows: Row[] = [];
  let afterId: string | undefined;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last one's final id
    const next = await page(afterId);
    rows.push(...next);
    const last = next.at(-1);
    if (next.length < PAGE_SIZE || last === undefined) return rows;
    afterId = idOf(last);
  }
}

/** Whether the workspace is undeleted and its organization active. */
export async function isLiveWorkspace(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces as w')
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select('w.id')
    .where('w.org_id', '=', scope.orgId)
    .where('w.id', '=', scope.workspaceId)
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Makes one workspace's workflow stores go one after another until the
 * transaction ends, so a store's check of what is already stored -- a
 * capability's workflow, a version from this vault version -- still holds
 * when it writes. Generation's per-workspace concurrency already keeps two
 * stores apart while Inngest waits on them; this holds when an attempt
 * Inngest gave up on is still running as its retry starts. Only workflow
 * stores take it: nothing else waits on it.
 */
export async function lockWorkflowStore(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`workflow-store:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    executor,
  );
}

/** New rows' ids, taken first so files can be written under them before the rows are. */
export async function takeWorkflowVersionIds(
  executor: DatabaseExecutor,
  count: number,
): Promise<string[]> {
  if (count === 0) return [];
  const rows = await executor
    .selectFrom(sql<{ n: number }>`generate_series(1, ${count})`.as('n'))
    .select(sql<string>`uuidv7()`.as('id'))
    .execute();
  return rows.map(({ id }) => id);
}

export interface WorkflowVersionRow {
  readonly workflowId: string;
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly archived: boolean;
  readonly versionId: string;
  readonly version: number;
  readonly status: WorkflowVersionStatus;
  readonly content: unknown;
  readonly brandVaultVersionId: string;
  /** Who wrote the version; null for generation. */
  readonly createdBy: string | null;
}

/**
 * Every workflow of the workspace, archived ones included, with its versions
 * that aren't superseded: a workflow's basis is its ready version or its
 * newest one still live, so superseded history is never read.
 */
export async function listWorkflowVersions(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<WorkflowVersionRow[]> {
  const rows = await readInPages(
    (afterId) => {
      let query = executor
        .selectFrom('workflows as w')
        .innerJoin('workflow_versions as v', (join) =>
          join
            .onRef('v.org_id', '=', 'w.org_id')
            .onRef('v.workspace_id', '=', 'w.workspace_id')
            .onRef('v.workflow_id', '=', 'w.id'),
        )
        .select([
          'w.id as workflow_id',
          'w.product_key',
          'w.capability_key',
          'w.deleted_at',
          'v.id as version_id',
          'v.version',
          'v.status',
          'v.content',
          'v.brand_vault_version_id',
          'v.created_by',
        ])
        .where('w.org_id', '=', scope.orgId)
        .where('w.workspace_id', '=', scope.workspaceId)
        .where('v.status', '<>', 'superseded');
      if (afterId !== undefined) query = query.where('v.id', '>', afterId);
      return query.orderBy('v.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.version_id,
  );
  return rows.map((row) => ({
    workflowId: row.workflow_id,
    productKey: row.product_key,
    capabilityKey: row.capability_key,
    archived: row.deleted_at !== null,
    versionId: row.version_id,
    version: row.version,
    status: row.status,
    content: row.content,
    brandVaultVersionId: row.brand_vault_version_id,
    createdBy: row.created_by,
  }));
}

/**
 * The content documents of these workflow versions, superseded ones
 * included, by version id, in one query: their step keys and order, read by
 * analytics and recommendations. A version of another workspace is not returned.
 */
export async function readVersionContents(
  executor: DatabaseExecutor,
  scope: Scope,
  versionIds: readonly string[],
): Promise<Map<string, WorkflowContent>> {
  if (versionIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('workflow_versions')
    .select(['id', 'content'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', versionIds)
    .execute();
  return new Map(
    rows.map(({ id, content }) => [id, readWorkflowContent(content)]),
  );
}

/**
 * These workflows' titles and capabilities, archived ones included, by id:
 * Recommendations words a use problem with the title and proves a find or
 * choose problem true from the capability. A workflow of another workspace is not returned.
 */
export async function readWorkflowHeads(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
): Promise<Map<string, { title: string; capabilityKey: string | null }>> {
  if (workflowIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('workflows')
    .select(['id', 'title', 'capability_key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', workflowIds)
    .execute();
  return new Map(
    rows.map((row) => [
      row.id,
      { title: row.title, capabilityKey: row.capability_key },
    ]),
  );
}

/** The workflows already stored for these capabilities, archived ones included, by `product\ncapability`. */
export async function findWorkflowsForCapabilities(
  executor: DatabaseExecutor,
  scope: Scope,
  capabilities: readonly {
    readonly productKey: string;
    readonly capabilityKey: string;
  }[],
): Promise<Map<string, string>> {
  if (capabilities.length === 0) return new Map();
  const rows = await executor
    .selectFrom('workflows')
    .select(['id', 'product_key', 'capability_key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where((eb) =>
      eb.or(
        capabilities.map(({ productKey, capabilityKey }) =>
          eb.and([
            eb('product_key', '=', productKey),
            eb('capability_key', '=', capabilityKey),
          ]),
        ),
      ),
    )
    .orderBy('created_at')
    .execute();
  const found = new Map<string, string>();
  for (const row of rows) {
    const key = `${row.product_key}\n${row.capability_key ?? ''}`;
    if (!found.has(key)) found.set(key, row.id);
  }
  return found;
}

/** Per workflow: its version from this vault version, if any, and its newest number. */
export async function readVersionState(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
  brandVaultVersionId: string,
): Promise<{
  fromVault: Map<string, { id: string; status: WorkflowVersionStatus }>;
  newest: Map<string, number>;
}> {
  if (workflowIds.length === 0)
    return { fromVault: new Map(), newest: new Map() };
  // The newest number per workflow, counted in SQL, and only the versions
  // from this vault version: never a workflow's whole history.
  const numbers = await executor
    .selectFrom('workflow_versions')
    .select(['workflow_id', (eb) => eb.fn.max('version').as('newest')])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', 'in', workflowIds)
    .groupBy('workflow_id')
    .execute();
  const matching = await executor
    .selectFrom('workflow_versions')
    .select(['id', 'workflow_id', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', 'in', workflowIds)
    .where('brand_vault_version_id', '=', brandVaultVersionId)
    // Only a version drafted from the docs: a goal or a version written
    // from an attempt under the same vault version is not this draft.
    .where((eb) =>
      eb.or([
        eb(sql`content -> 'writtenFrom'`, 'is', null),
        eb(sql`content -> 'writtenFrom' ->> 'kind'`, '=', 'docs'),
      ]),
    )
    .execute();
  const fromVault = new Map(
    matching.map((row) => [
      row.workflow_id,
      { id: row.id, status: row.status },
    ]),
  );
  const newest = new Map(numbers.map((row) => [row.workflow_id, row.newest]));
  return { fromVault, newest };
}

/** New generated workflows; returns each one's id by `product\ncapability`. */
export async function insertWorkflows(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly {
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly title: string;
  }[],
): Promise<Map<string, string>> {
  if (rows.length === 0) return new Map();
  const inserted = await executor
    .insertInto('workflows')
    .values(
      rows.map((row) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: row.productKey,
        capability_key: row.capabilityKey,
        title: row.title,
        created_by: null,
      })),
    )
    .returning(['id', 'product_key', 'capability_key'])
    .execute();
  return new Map(
    inserted.map((row) => [
      `${row.product_key}\n${row.capability_key ?? ''}`,
      row.id,
    ]),
  );
}

export interface NewWorkflowVersion {
  readonly id: string;
  readonly workflowId: string;
  readonly version: number;
  readonly content: Json;
  readonly brandVaultVersionId: string;
  readonly starterRepositoryId: string;
  readonly starterRevision: string;
  readonly overlayFilesKey: string | null;
  readonly productStart: WorkflowProductStart;
  readonly browserSetup: WorkflowBrowserSetup | null;
  readonly status: WorkflowVersionStatus;
  readonly attentionReason: WorkflowAttentionReason | null;
  readonly statusReason: string | null;
  readonly model: string;
  /** Set for a version 2 drafted from the docs (grounded); null before. */
  readonly basis: WorkflowVersionBasis | null;
}

export async function insertWorkflowVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly NewWorkflowVersion[],
  now: Date,
): Promise<void> {
  if (rows.length === 0) return;
  await executor
    .insertInto('workflow_versions')
    .values(
      rows.map((row) => ({
        id: row.id,
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        workflow_id: row.workflowId,
        version: row.version,
        content: JSON.stringify(row.content),
        brand_vault_version_id: row.brandVaultVersionId,
        starter_repository_id: row.starterRepositoryId,
        starter_revision: row.starterRevision,
        overlay_files_key: row.overlayFilesKey,
        product_start: row.productStart,
        browser_setup: row.browserSetup,
        status: row.status,
        attention_reason: row.attentionReason,
        status_reason: row.statusReason,
        basis: row.basis,
        status_changed_at: now,
        status_changed_by: null,
        model: row.model,
        created_by: null,
        created_at: now,
        updated_at: now,
      })),
    )
    .execute();
}

/** The live workflows' versions from this vault version still waiting for a gate. */
export async function listGatingVersionIds(
  executor: DatabaseExecutor,
  scope: Scope,
  brandVaultVersionId: string,
): Promise<string[]> {
  const rows = await executor
    .selectFrom('workflow_versions as v')
    .innerJoin('workflows as w', (join) =>
      join
        .onRef('w.org_id', '=', 'v.org_id')
        .onRef('w.workspace_id', '=', 'v.workspace_id')
        .onRef('w.id', '=', 'v.workflow_id'),
    )
    .select('v.id')
    .where('v.org_id', '=', scope.orgId)
    .where('v.workspace_id', '=', scope.workspaceId)
    .where('v.brand_vault_version_id', '=', brandVaultVersionId)
    .where('v.status', '=', 'gating')
    .where('w.deleted_at', 'is', null)
    .execute();
  return rows.map(({ id }) => id);
}

export interface StarterRow {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly ref: string;
  readonly frameworks: readonly string[];
  readonly tags: readonly string[];
  readonly isDefault: boolean;
}

/** Our starter repositories: platform data, the same for every workspace. */
export async function listStarters(
  executor: DatabaseExecutor,
): Promise<StarterRow[]> {
  const rows = await executor
    .selectFrom('simulation_starter_repositories')
    .select([
      'id',
      'name',
      'display_name',
      'ref',
      'frameworks',
      'tags',
      'is_default',
    ])
    .where('deleted_at', 'is', null)
    .orderBy('name')
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    displayName: row.display_name,
    ref: row.ref,
    frameworks: row.frameworks,
    tags: row.tags,
    isDefault: row.is_default,
  }));
}

/** The status fields of a verdict, from `buildStatusChange`, with its reason. */
export interface VersionStatusFields {
  readonly status: WorkflowVersionStatus;
  readonly status_changed_at: Date;
  readonly status_changed_by: string | null;
  readonly updated_at: Date;
  readonly attention_reason: WorkflowAttentionReason | null;
  readonly status_reason: string | null;
}

/** The version a gate verdict writes, locked for the verdict's transaction. */
export function lockVersionForVerdict(
  executor: DatabaseExecutor,
  scope: Scope,
  versionId: string,
) {
  return executor
    .selectFrom('workflow_versions')
    .select([
      'id',
      'workflow_id',
      'version',
      'status',
      'attention_reason',
      'status_reason',
      'created_by',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', versionId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Supersedes every older version of the workflow not already superseded,
 * before the newer one becomes ready (the one-ready index). Returns their ids.
 */
export async function supersedeOlderVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly workflowId: string;
    readonly olderThan: number;
    readonly fields: VersionStatusFields;
  },
): Promise<string[]> {
  const rows = await executor
    .updateTable('workflow_versions')
    .set(input.fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', input.workflowId)
    .where('version', '<', input.olderThan)
    .where('status', '<>', 'superseded')
    .returning('id')
    .execute();
  return rows.map(({ id }) => id);
}

/** Whether the workflow has a person's version that is not superseded. */
export async function hasLivePersonVersion(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowId: string,
) {
  const row = await executor
    .selectFrom('workflow_versions')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', workflowId)
    .where('created_by', 'is not', null)
    .where('status', '<>', 'superseded')
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

/** A verdict's status change, only while the version is still in `expected`. */
export function changeVersionStatus(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly versionId: string;
    readonly expected: WorkflowVersionStatus;
    readonly fields: VersionStatusFields;
  },
) {
  return executor
    .updateTable('workflow_versions')
    .set(input.fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.versionId)
    .where('status', '=', input.expected)
    .returning('id')
    .executeTakeFirst();
}

/** What a gate round launches from: the version, its live workflow and its vault version. */
export function readVersionForGate(
  executor: DatabaseExecutor,
  scope: Scope,
  versionId: string,
) {
  return (
    executor
      .selectFrom('workflow_versions as v')
      .innerJoin('workflows as f', (join) =>
        join
          .onRef('f.org_id', '=', 'v.org_id')
          .onRef('f.workspace_id', '=', 'v.workspace_id')
          .onRef('f.id', '=', 'v.workflow_id'),
      )
      .innerJoin('workspaces as w', (join) =>
        join
          .onRef('w.org_id', '=', 'v.org_id')
          .onRef('w.id', '=', 'v.workspace_id'),
      )
      .innerJoin('organizations as o', 'o.id', 'v.org_id')
      .select([
        'v.id',
        'v.status',
        'v.attention_reason',
        'v.content',
        'v.product_start',
        'v.brand_vault_version_id',
        'v.basis',
        'v.proven_attempt_id',
        'v.proven_run_id',
        'f.title',
        'f.product_key',
        'f.capability_key',
        'f.created_by',
      ])
      .where('v.org_id', '=', scope.orgId)
      .where('v.workspace_id', '=', scope.workspaceId)
      .where('v.id', '=', versionId)
      // An archived workflow, or a deleted workspace or suspended organization,
      // launches nothing.
      .where('f.deleted_at', 'is', null)
      .where('w.deleted_at', 'is', null)
      .where('o.status', '=', 'active')
      .executeTakeFirst()
  );
}

/** A catalogue agent model by its agent's and model's names; platform data, no tenant. */
export function findAgentModelByNames(
  executor: DatabaseExecutor,
  input: { readonly agent: string; readonly model: string },
) {
  return executor
    .selectFrom('simulation_agent_models as m')
    .innerJoin('simulation_agents as a', 'a.id', 'm.agent_id')
    .select('m.id')
    .where('a.name', '=', input.agent)
    .where('m.model', '=', input.model)
    .where('a.deleted_at', 'is', null)
    .where('m.deleted_at', 'is', null)
    .executeTakeFirst();
}

/** A gate run's latest judging pass's state, with its current outcome and step count. */
export async function readGateRunJudgment(
  executor: DatabaseExecutor,
  scope: Scope,
  runId: string,
) {
  const pass = await executor
    .selectFrom('simulation_judging_passes')
    .select(['id', 'state'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', runId)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (pass === undefined) return undefined;
  const points = await executor
    .selectFrom('simulation_data_points')
    .select(['kind', 'outcome', 'count'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', runId)
    // Current across passes: a backfill that asks again only some kinds
    // leaves the outcome and step count current in the earlier pass.
    .where('is_current', '=', true)
    .where('kind', 'in', ['outcome', 'product_touching_steps'])
    .execute();
  return {
    state: pass.state,
    outcome: points.find(({ kind }) => kind === 'outcome')?.outcome ?? null,
    productTouchingSteps:
      points.find(({ kind }) => kind === 'product_touching_steps')?.count ??
      null,
  };
}

/** A forced request replays through its reserved version id, not its vault version. */
export async function readIntendedVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  if (ids.length === 0)
    return new Map<string, { id: string; status: WorkflowVersionStatus }>();
  const rows = await executor
    .selectFrom('workflow_versions')
    .select(['id', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .execute();
  return new Map(rows.map((row) => [row.id, row]));
}

/** The jobs people removed from surfaces, as `removedKeyOf` keys. */
export async function listRemovedSurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<ReadonlySet<string>> {
  const rows = await executor
    .selectFrom('workflow_surfaces_removed')
    .select(['product_key', 'capability_key', 'surface'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .execute();
  return new Set(
    rows.map((row) =>
      removedKeyOf(row.product_key, row.capability_key, row.surface),
    ),
  );
}
