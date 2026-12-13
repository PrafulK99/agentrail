import {
  readWorkflowContent,
  writtenWorkflowContent,
  type SimulationSurface,
  type WorkflowContent,
  type WorkflowProductStart,
  type WorkflowVersionBasis,
  type WorkflowVersionStatus,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import {
  buildStatusChange,
  type buildSoftDelete,
} from '../../domain/lifecycle-fields.js';
import {
  readInPages,
  PAGE_SIZE,
  supersedeOlderVersions,
  type Scope,
} from './repository.js';
import { versionInUse } from './version-in-use.js';

/**
 * The workflows tables as workflows from attempts reads and writes them:
 * a workflow is one job on one surface, found by (line, job,
 * surface) under the store's lock.
 */

export interface PairVersionRow {
  readonly workflowId: string;
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
  readonly archived: boolean;
  readonly byPerson: boolean;
  readonly versionId: string;
  readonly version: number;
  readonly status: WorkflowVersionStatus;
  readonly basis: WorkflowVersionBasis | null;
  readonly content: unknown;
  /** Who wrote the version; null for generation. */
  readonly createdBy: string | null;
}

/** Every workflow with its versions that are not superseded, archived ones included. */
export async function listPairVersions(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<PairVersionRow[]> {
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
          'w.surface',
          'w.deleted_at',
          'w.created_by',
          'v.id as version_id',
          'v.version',
          'v.status',
          'v.basis',
          'v.content',
          'v.created_by as version_created_by',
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
    surface: row.surface,
    archived: row.deleted_at !== null,
    byPerson: row.created_by !== null,
    versionId: row.version_id,
    version: row.version,
    status: row.status,
    basis: row.basis,
    content: row.content,
    createdBy: row.version_created_by,
  }));
}

interface Pair {
  readonly productKey: string;
  readonly capabilityKey: string;
  readonly surface: SimulationSurface;
}

const pairKey = (pair: {
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
}) => `${pair.productKey}\n${pair.capabilityKey ?? ''}\n${pair.surface ?? ''}`;

/** The live workflow of each pair, the oldest when there are two; by `line\njob\nsurface`. */
export async function findPairWorkflows(
  executor: DatabaseExecutor,
  scope: Scope,
  pairs: readonly Pair[],
): Promise<Map<string, string>> {
  if (pairs.length === 0) return new Map();
  const rows = await executor
    .selectFrom('workflows')
    .select(['id', 'product_key', 'capability_key', 'surface'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where((eb) =>
      eb.or(
        pairs.map((pair) =>
          eb.and([
            eb('product_key', '=', pair.productKey),
            eb('capability_key', '=', pair.capabilityKey),
            eb('surface', '=', pair.surface),
          ]),
        ),
      ),
    )
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const found = new Map<string, string>();
  for (const row of rows) {
    const key = pairKey({
      productKey: row.product_key,
      capabilityKey: row.capability_key,
      surface: row.surface,
    });
    if (!found.has(key)) found.set(key, row.id);
  }
  return found;
}

/** New generated workflows, one per pair; each one's id by `line\njob\nsurface`. */
export async function insertPairWorkflows(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly (Pair & { readonly title: string })[],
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
        surface: row.surface,
        title: row.title,
        created_by: null,
      })),
    )
    .returning(['id', 'product_key', 'capability_key', 'surface'])
    .execute();
  return new Map(
    inserted.map((row) => [
      pairKey({
        productKey: row.product_key,
        capabilityKey: row.capability_key,
        surface: row.surface,
      }),
      row.id,
    ]),
  );
}

/** The versions whose starter an attempt's version keeps (`attemptStarter`). */
const ATTEMPT_STARTER_FROM: ReadonlySet<string> = new Set([
  'job',
  'attempt',
  'person',
]);

/**
 * Per workflow: its newest number, whether it has any version, the
 * attempts its versions (superseded ones included) were written from, its
 * newest version's starter (a run's version copies it) and the starter a
 * version written from an attempt carries (`attemptStarter`).
 */
export async function readWritingState(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
): Promise<{
  readonly newest: Map<string, number>;
  readonly hasVersion: Set<string>;
  /** `<workflow>\n<attempt>` or `<workflow>\n<run>`: what each version was written from. */
  readonly writtenFrom: Set<string>;
  readonly starter: Map<string, { id: string; revision: string | null }>;
  /**
   * The starter a version written from an attempt carries: the newest
   * goal's, attempt's or person's version's. An attempt uses no starter, so
   * it keeps the goal's pick (or a person's), never one a docs draft chose,
   * directly or through a run of the draft (JobBoard's API apply took the
   * docs draft's `nextjs` over its goal's none).
   */
  readonly attemptStarter: Map<string, { id: string; revision: string | null }>;
}> {
  if (workflowIds.length === 0)
    return {
      newest: new Map(),
      hasVersion: new Set(),
      writtenFrom: new Set(),
      starter: new Map(),
      attemptStarter: new Map(),
    };
  const rows = await executor
    .selectFrom('workflow_versions')
    .select([
      'workflow_id',
      'version',
      'starter_repository_id',
      'starter_revision',
      sql<string | null>`content -> 'writtenFrom' ->> 'attemptId'`.as(
        'attempt_id',
      ),
      sql<string | null>`content -> 'writtenFrom' ->> 'runId'`.as('run_id'),
      sql<string | null>`content -> 'writtenFrom' ->> 'kind'`.as(
        'written_from',
      ),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', 'in', workflowIds)
    .orderBy('version', 'desc')
    .execute();
  const newest = new Map<string, number>();
  const writtenFrom = new Set<string>();
  const starter = new Map<string, { id: string; revision: string | null }>();
  const attemptStarter = new Map<
    string,
    { id: string; revision: string | null }
  >();
  const kept = new Set<string>();
  for (const row of rows) {
    if (
      !kept.has(row.workflow_id) &&
      row.written_from !== null &&
      ATTEMPT_STARTER_FROM.has(row.written_from)
    ) {
      kept.add(row.workflow_id);
      if (row.starter_repository_id !== null)
        attemptStarter.set(row.workflow_id, {
          id: row.starter_repository_id,
          revision: row.starter_revision,
        });
    }
    if (!newest.has(row.workflow_id)) {
      newest.set(row.workflow_id, row.version);
      if (row.starter_repository_id !== null)
        starter.set(row.workflow_id, {
          id: row.starter_repository_id,
          revision: row.starter_revision,
        });
    }
    if (row.attempt_id !== null)
      writtenFrom.add(`${row.workflow_id}\n${row.attempt_id}`);
    if (row.run_id !== null)
      writtenFrom.add(`${row.workflow_id}\n${row.run_id}`);
  }
  return {
    newest,
    hasVersion: new Set(newest.keys()),
    writtenFrom,
    starter,
    attemptStarter,
  };
}

export interface WrittenVersionRow {
  readonly id: string;
  readonly workflowId: string;
  readonly version: number;
  readonly content: WorkflowContent;
  readonly brandVaultVersionId: string;
  readonly starterRepositoryId: string | null;
  readonly starterRevision: string | null;
  readonly productStart: WorkflowProductStart;
  readonly status: Extract<WorkflowVersionStatus, 'gating' | 'not_gated'>;
  readonly basis: WorkflowVersionBasis;
  readonly provenAttemptId: string | null;
  /** The run whose record proved it, when moving up wrote it. */
  readonly provenRunId: string | null;
  readonly model: string;
}

export async function insertWrittenVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly WrittenVersionRow[],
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
        overlay_files_key: null,
        product_start: row.productStart,
        browser_setup: 'playwright_mcp' as const,
        status: row.status,
        attention_reason: null,
        status_reason: null,
        basis: row.basis,
        proven_attempt_id: row.provenAttemptId,
        proven_run_id: row.provenRunId,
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

/**
 * Soft-deletes the live workflows among these that generation added
 * (`created_by` null); answers the ids archived. Whether a person wrote a
 * version is the caller's decision, read under the same lock.
 */
export async function archiveGeneratedWorkflows(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
  fields: ReturnType<typeof buildSoftDelete<null>>,
): Promise<string[]> {
  if (workflowIds.length === 0) return [];
  const rows = await executor
    .updateTable('workflows')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', workflowIds)
    .where('created_by', 'is', null)
    .where('deleted_at', 'is', null)
    .returning('id')
    .execute();
  return rows.map(({ id }) => id);
}

/**
 * Soft-deletes the generated workflows among these whose every version
 * not superseded has no steps (a person's workflow, or one with steps, is
 * never archived by an attempt); answers the ids archived.
 */
export async function archiveGeneratedGoals(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
  fields: ReturnType<typeof buildSoftDelete<null>>,
): Promise<string[]> {
  if (workflowIds.length === 0) return [];
  const rows = await executor
    .updateTable('workflows as w')
    .set(fields)
    .where('w.org_id', '=', scope.orgId)
    .where('w.workspace_id', '=', scope.workspaceId)
    .where('w.id', 'in', workflowIds)
    .where('w.created_by', 'is', null)
    .where('w.deleted_at', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('workflow_versions as v')
            .select('v.id')
            .whereRef('v.org_id', '=', 'w.org_id')
            .whereRef('v.workspace_id', '=', 'w.workspace_id')
            .whereRef('v.workflow_id', '=', 'w.id')
            .where('v.status', '<>', 'superseded')
            .where((eb) =>
              eb.or([
                eb('v.basis', 'is', null),
                eb('v.basis', '<>', 'goal_only'),
              ]),
            ),
        ),
      ),
    )
    .returning('w.id')
    .execute();
  return rows.map(({ id }) => id);
}

/** The workflow moving up writes for, and the run it writes from. */
export interface RunWritingSource {
  readonly workflow: {
    readonly id: string;
    readonly productKey: string;
    readonly capabilityKey: string | null;
    readonly surface: SimulationSurface | null;
    readonly archived: boolean;
  };
  /** The run's own workflow version. */
  readonly runVersionId: string | null;
  readonly versions: readonly {
    readonly id: string;
    readonly version: number;
    readonly status: WorkflowVersionStatus;
    readonly basis: WorkflowVersionBasis | null;
    readonly content: unknown;
    readonly createdBy: string | null;
    readonly productStart: WorkflowProductStart;
  }[];
}

/**
 * The workflow, its versions that are not superseded, and the run's version. Undefined when the workspace has no such workflow
 * or run.
 */
export async function findRunWritingSource(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: { readonly workflowId: string; readonly runId: string },
): Promise<RunWritingSource | undefined> {
  // One after another: the store calls this on its transaction, whose one
  // connection must never be given queries in parallel.
  const workflow = await executor
    .selectFrom('workflows')
    .select(['id', 'product_key', 'capability_key', 'surface', 'deleted_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', ids.workflowId)
    .executeTakeFirst();
  const run = await executor
    .selectFrom('simulation_runs')
    .select('workflow_version_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', ids.runId)
    .executeTakeFirst();
  const versions = await executor
    .selectFrom('workflow_versions')
    .select([
      'id',
      'version',
      'status',
      'basis',
      'content',
      'created_by',
      'product_start',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', ids.workflowId)
    .where('status', '<>', 'superseded')
    .execute();
  if (workflow === undefined || run === undefined) return undefined;
  return {
    workflow: {
      id: workflow.id,
      productKey: workflow.product_key,
      capabilityKey: workflow.capability_key,
      surface: workflow.surface,
      archived: workflow.deleted_at !== null,
    },
    runVersionId: run.workflow_version_id,
    versions: versions.map((row) => ({
      id: row.id,
      version: row.version,
      status: row.status,
      basis: row.basis,
      content: row.content,
      createdBy: row.created_by,
      productStart: row.product_start,
    })),
  };
}

/**
 * Moves a generated workflow to another line and job key, keeping its id,
 * so its versions move with it, and its scenarios to the line too, with its
 * title named for the new line (its versions stay as written: the next one
 * is written in the new line's words); a
 * workflow a person added,
 * moved or wrote a version of is left where it is. True when it moved.
 */
export async function moveGeneratedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  move: {
    readonly workflowId: string;
    readonly productKey: string;
    readonly capabilityKey: string;
    /** Its title, in the name of the line it moves to. */
    readonly title: string;
  },
  at: Date,
): Promise<boolean> {
  // Locked first, in its own statement: a person's save of a version waits
  // on the row, so the check below reads after it commits.
  await executor
    .selectFrom('workflows')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', move.workflowId)
    .forUpdate()
    .execute();
  const movable = await executor
    .selectFrom('workflows as w')
    .select('w.id')
    .where('w.org_id', '=', scope.orgId)
    .where('w.workspace_id', '=', scope.workspaceId)
    .where('w.id', '=', move.workflowId)
    .where('w.created_by', 'is', null)
    .where('w.deleted_at', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('workflow_versions as v')
            .select('v.id')
            .whereRef('v.org_id', '=', 'w.org_id')
            .whereRef('v.workspace_id', '=', 'w.workspace_id')
            .whereRef('v.workflow_id', '=', 'w.id')
            .where('v.created_by', 'is not', null),
        ),
      ),
    )
    .executeTakeFirst();
  if (movable === undefined) return false;
  // A scenario's line is its workflow's (`scenarios_workflow_fkey`), and a
  // run takes its line from its scenario: both move in one statement, as
  // the key is checked when the statement ends.
  await executor
    .with('moved_scenarios', (db) =>
      db
        .updateTable('scenarios')
        .set({ product_key: move.productKey, updated_at: at })
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('workflow_id', '=', move.workflowId)
        .returning('id'),
    )
    .updateTable('workflows')
    .set({
      product_key: move.productKey,
      capability_key: move.capabilityKey,
      title: move.title,
      updated_at: at,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', move.workflowId)
    .execute();
  return true;
}

/**
 * A moved workflow's next version: a copy of its version in use with its
 * content worded for the new line (`reword`), and every other column as
 * that version has it. The version in use is never edited (versions are
 * immutable). The copy has the same steps and record, so it stands where
 * its source stood: a ready source is superseded (with every older
 * version) and the copy is ready at once; otherwise the copy, the newest
 * version, is in use at once and is gated when it has steps. Undefined
 * when no version is in use or the content has nothing to reword (a
 * version written before versions had a job).
 */
export async function insertRewordedVersion(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly workflowId: string;
    readonly brandVaultVersionId: string;
    readonly reword: (content: WorkflowContent) => WorkflowContent | undefined;
  },
  at: Date,
): Promise<
  | {
      readonly id: string;
      readonly status: 'ready' | 'gating' | 'not_gated';
      readonly superseded: readonly string[];
    }
  | undefined
> {
  const versions = await executor
    .selectFrom('workflow_versions')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', '=', input.workflowId)
    .execute();
  const inUse = versionInUse(
    versions.map((row) => ({ ...row, createdBy: row.created_by })),
  );
  if (inUse === undefined) return undefined;
  const reworded = input.reword(readWorkflowContent(inUse.content));
  if (reworded === undefined) return undefined;
  // Through the one way a writer builds content.
  const content = writtenWorkflowContent(reworded);
  const version = Math.max(...versions.map((row) => row.version)) + 1;
  const status =
    inUse.status === 'ready'
      ? ('ready' as const)
      : content.steps.length > 0
        ? ('gating' as const)
        : ('not_gated' as const);
  // The one-ready index: older versions leave use before the copy is ready.
  const superseded =
    status === 'ready'
      ? await supersedeOlderVersions(executor, scope, {
          workflowId: input.workflowId,
          olderThan: version,
          fields: {
            ...buildStatusChange({
              status: 'superseded',
              changedBy: null,
              now: at,
            }),
            attention_reason: null,
            status_reason: null,
          },
        })
      : [];
  const id = crypto.randomUUID();
  await executor
    .insertInto('workflow_versions')
    .values({
      id,
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      workflow_id: input.workflowId,
      version,
      content: JSON.stringify(content),
      brand_vault_version_id: input.brandVaultVersionId,
      starter_repository_id: inUse.starter_repository_id,
      starter_revision: inUse.starter_revision,
      overlay_files_key: inUse.overlay_files_key,
      product_start: inUse.product_start,
      browser_setup: inUse.browser_setup,
      status,
      attention_reason: null,
      status_reason: null,
      basis: inUse.basis,
      proven_attempt_id: inUse.proven_attempt_id,
      proven_run_id: inUse.proven_run_id,
      status_changed_at: at,
      status_changed_by: null,
      // The model that wrote the steps it copies; no model wrote the copy.
      model: inUse.model,
      created_by: null,
      created_at: at,
      updated_at: at,
    })
    .execute();
  return { id, status, superseded };
}
