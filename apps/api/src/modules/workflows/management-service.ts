import { createTrackingService } from '../plugin-performance/index.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  gettingInReportSchema,
  jobReportSchema,
  parseWorkflowContentV1,
  readWorkflowContent,
  slugKey,
  workflowContentView,
  writtenWorkflowContent,
  type BrandVaultSnapshot,
  type SimulationSurface,
  type WorkflowCurrentVersion,
  type WorkflowDefinitionRequest,
  type WorkflowSurfaceRequest,
  type WorkflowDetail,
  type WorkflowJobRequest,
  type WorkflowLastAttempt,
  type WorkflowLastAttemptDetail,
  type WorkflowListQuery,
  type WorkflowSummary,
  type WorkflowPauseRequest,
  type WorkflowVersion,
  type WorkflowUpdateRequest,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
  type WorkspaceReader,
  type WorkspaceWriter,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { gettingStartedSignUps } from '../scenarios/service.js';
import { auditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import {
  buildSoftDelete,
  buildStatusChange,
} from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  InvariantViolationError,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
  recordNotFound,
} from '../../errors/index.js';
import { spendFor, type SpendAttribution } from '../../ports/model-spend.js';
import type { SetupGenerationModel } from '../../ports/setup-generation.js';
import { ModelProviderError } from '../../ports/model-client.js';
import { GOAL_WRITER_MODEL } from '../../prompts/setup-generation/goal-writer.js';
import {
  attemptReportOf,
  newestJobAttempts,
  gettingInAttempts,
  surfacesWithLogin,
} from './attempt-evidence-repository.js';
import {
  GATES_REQUESTED,
  GENERATION_REQUESTED,
  WORKFLOW_VERSION_READY,
} from './generation-events.js';
import {
  goalContent,
  goalLine,
  goalWriterQuestion,
  readGoalReply,
} from './goal-writing.js';
import {
  listStarters,
  lockWorkflowStore,
  supersedeOlderVersions,
} from './repository.js';
import { isGettingStartedKey } from '../scenarios/mix-order.js';
import { starterChoices } from './starting-state.js';
import { askWithRetries } from './workflow-drafting.js';
import { versionInUse } from './version-in-use.js';
import * as repository from './management-repository.js';
import type { Scope } from './repository.js';

const WORKFLOW_PAUSED = 'workflow.paused';
const WORKFLOW_RESUMED = 'workflow.resumed';

/** Asks discovery to attempt a job (`brand-vault/attempts.requested`), once the change commits. */
export interface JobAttemptPublisher {
  attemptRequested(request: {
    /** Inngest's event id: a second send with it within 24 hours is dropped. */
    readonly id?: string;
    readonly orgId: string;
    readonly workspaceId: string;
    readonly reason: 'workflow_added' | 'regenerate';
    readonly scope:
      | { readonly kind: 'everything_due' }
      | {
          readonly kind: 'job';
          readonly productKey: string;
          readonly capabilityKey: string;
          readonly surface: SimulationSurface;
        };
  }): Promise<void>;
}

export interface WorkflowRequestPublisher {
  publish(event: {
    /** Inngest's event id: a second send with it within 24 hours is dropped. */
    id?: string;
    name:
      | typeof GATES_REQUESTED
      | typeof GENERATION_REQUESTED
      | typeof WORKFLOW_VERSION_READY;
    data: {
      schemaVersion: 1;
      orgId: string;
      workspaceId: string;
      workflowVersionId?: string;
      workflowId?: string;
    };
  }): Promise<void>;
}
type VersionRow = Awaited<
  ReturnType<typeof repository.managedVersions>
>[number];
/**
 * The current Brand Vault version's snapshot as a write read it before its
 * transaction: undefined before research has published a version.
 */
interface Current {
  readonly snapshot: BrandVaultSnapshot | undefined;
}

/** Catalogue keys OR'd with a title search. A key has no comma. */
function productKeysOf(value: string | undefined): string[] {
  if (value === undefined) return [];
  return [
    ...new Set(
      value
        .split(',')
        .map((key) => key.trim())
        .filter((key) => key.length > 0 && key.length <= 200),
    ),
  ].slice(0, 50);
}
function versionView(
  row: VersionRow,
  inUseId: string | undefined,
): WorkflowVersion {
  const content = readWorkflowContent(row.content);
  return {
    id: row.id,
    version: row.version,
    inUse: row.id === inUseId,
    job: content.job?.text ?? null,
    outcome: content.job?.outcome ?? null,
    content: workflowContentView(content),
    brandVaultVersionId: row.brand_vault_version_id,
    starterRepositoryId: row.starter_repository_id,
    starterRevision: row.starter_revision,
    starterRepositoryName: row.starter_repository_name,
    productStart: row.product_start,
    browser: row.browser_setup !== null,
  };
}
type ReadinessRow = Awaited<
  ReturnType<typeof repository.managedVersionsForList>
>[number];
function currentView(row: ReadinessRow): WorkflowCurrentVersion {
  return { id: row.id, version: row.version, productStart: row.product_start };
}
function summaryView(
  row: {
    id: string;
    title: string;
    product_key: string;
    capability_key: string | null;
    surface: SimulationSurface | null;
    paused_at: Date | null;
  },
  versions: readonly ReadinessRow[],
  count: number,
  lastAttempt: WorkflowLastAttempt | null,
  signUp: string | null,
): WorkflowSummary {
  const inUse = versionInUse(withCreatedBy(versions));
  return {
    id: row.id,
    title: row.title,
    productKey: row.product_key,
    capabilityKey: row.capability_key,
    surface: row.surface,
    paused: row.paused_at !== null,
    currentVersion: inUse === undefined ? null : currentView(inUse),
    lastAttempt,
    scenarioCount: count,
    signUp,
  };
}

/** Rows as the version-in-use rule reads who wrote each. */
function withCreatedBy<Row extends { readonly created_by: string | null }>(
  rows: readonly Row[],
): (Row & { readonly createdBy: string | null })[] {
  return rows.map((row) => ({ ...row, createdBy: row.created_by }));
}

/** A sentence's job could not be given a goal: the person says it another way. */
export class GoalNotWrittenError extends TerminalThirdPartyError {
  override readonly name = 'GoalNotWrittenError';
  /** What the goal writer's last answer still had wrong, for the logs. */
  constructor(readonly reasons: readonly string[]) {
    super(
      'The job could not be given a goal from that sentence. Say the job another way.',
    );
  }
}

/**
 * A workflow's last attempt has no stored report, or one with no surface.
 * The ids are fields, which the report carries, never in the message, so
 * every occurrence groups as one issue.
 */
class LastAttemptSurfaceMissingError extends InvariantViolationError {
  constructor(
    readonly attemptId: string,
    readonly workflowId: string,
  ) {
    super(
      "Reading a workflow's last attempt failed: it has no stored surface.",
    );
  }
}

export function createWorkflowManagementService(input: {
  database: DatabaseRuntime['db'];
  publisher: WorkflowRequestPublisher;
  snapshots: SnapshotReader | undefined;
  /** Discovery's attempts, asked for a workflow added in a sentence and for regenerate. */
  attempts?: JobAttemptPublisher;
  /**
   * The goal writer's model (GPT-6 Luna on Azure), for a workflow added in a
   * sentence, recording its spend against `spend`.
   */
  goalModelFor?: (spend: SpendAttribution) => SetupGenerationModel;
  now?: () => Date;
}) {
  const { database, publisher, snapshots, now = () => new Date() } = input;

  /** Each workflow's newest attempt with a result, by workflow id; ours are never shown. */
  async function lastAttemptRowsOf(
    scope: Scope,
    workflows: readonly {
      id: string;
      product_key: string;
      capability_key: string | null;
      surface: SimulationSurface | null;
    }[],
  ): Promise<
    Map<
      string,
      {
        readonly id: string;
        readonly kind: 'job' | 'getting_in';
        readonly result: WorkflowLastAttempt['result'];
        readonly stoppedBy: string | null;
      }
    >
  > {
    const [jobs, gettingIn] = await Promise.all([
      newestJobAttempts(database, scope),
      gettingInAttempts(database, scope),
    ]);
    const found = new Map<
      string,
      {
        id: string;
        kind: 'job' | 'getting_in';
        result: WorkflowLastAttempt['result'];
        stoppedBy: string | null;
      }
    >();
    for (const workflow of workflows) {
      if (workflow.capability_key === null || workflow.surface === null)
        continue;
      const job = jobs.find(
        (each) =>
          each.productKey === workflow.product_key &&
          each.capabilityKey === workflow.capability_key &&
          each.surface === workflow.surface,
      );
      if (job !== undefined) {
        found.set(workflow.id, { ...job, kind: 'job' });
        continue;
      }
      // Getting started's attempt is getting in, on the account's surface.
      const gettingInAttempt = isGettingStartedKey(workflow.capability_key)
        ? gettingIn.find(
            (each) =>
              each.surface === workflow.surface &&
              (each.productKey === null ||
                each.productKey === workflow.product_key),
          )
        : undefined;
      if (gettingInAttempt !== undefined)
        found.set(workflow.id, { ...gettingInAttempt, kind: 'getting_in' });
    }
    return found;
  }

  /** What each workflow's newest attempt met, by workflow id; ours are never shown. */
  async function lastAttemptsOf(
    scope: Scope,
    workflows: Parameters<typeof lastAttemptRowsOf>[1],
  ): Promise<Map<string, WorkflowLastAttempt>> {
    const rows = await lastAttemptRowsOf(scope, workflows);
    return new Map(
      [...rows].map(([workflowId, row]) => [
        workflowId,
        {
          result: row.result,
          stoppedBy: row.result === 'stopped' ? row.stoppedBy : null,
        },
      ]),
    );
  }
  async function scopeOf(context: WorkspaceReader, workspaceId: string) {
    return accessContextService.requireWorkspace(
      database,
      context,
      workspaceId,
    );
  }
  // An Admin's write, or a Customer API key's where its route allows one
  // (adding a job); `admin` is whichever wrote.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: WorkspaceWriter,
    workspaceId: string,
  ) {
    const admin = accessContextService.requireWriter(
      await accessContextService.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      ),
    );
    const workspace = await accessContextService.shareWorkspaceFor(
      tx,
      admin,
      workspaceId,
    );
    if (!workspace) throw recordNotFound('workspace');
    return { orgId: admin.orgId, workspaceId: workspace.id, admin };
  }
  async function requireWorkflow(
    executor: DatabaseRuntime['db'],
    scope: Scope,
    workflowId: string,
  ) {
    const row = await repository.findManagedWorkflow(
      executor,
      scope,
      workflowId,
    );
    if (!row) throw recordNotFound('workflow');
    return row;
  }
  /**
   * The sign-up of each of these workflows that is a getting started sharing
   * its title with another workflow (`gettingStartedTitleTwins`), from the current
   * Brand Vault version (`gettingStartedSignUps`): the only case the list
   * shows it. Anything else reads nothing more and gets null, so the list
   * never depends on the vault to show a lone Get started. None before
   * research has published a version, and none where the API runs without
   * the snapshot reader (no simulations), as nothing reads the vault there.
   *
   * A write passes the current version's snapshot it read before its
   * transaction (`Current`), so a vault read that fails can never answer a
   * write that has already committed; a read reads it here, only for twins.
   */
  async function signUpsOf(
    scope: Scope,
    workflowIds: readonly string[],
    current?: Current,
  ): Promise<ReadonlyMap<string, string>> {
    if (snapshots === undefined) return new Map();
    const twins = await repository.gettingStartedTitleTwins(database, scope);
    if (!workflowIds.some((id) => twins.has(id))) return new Map();
    const snapshot =
      current === undefined ? await currentSnapshotOf(scope) : current.snapshot;
    if (snapshot === undefined) return new Map();
    const signUps = await gettingStartedSignUps(database, scope, snapshot);
    // Every getting started is mapped; only twins carry it.
    return new Map([...signUps].filter(([id]) => twins.has(id)));
  }
  /**
   * The current Brand Vault version's snapshot: none before research has
   * published one, or where the API runs without the snapshot reader.
   */
  async function currentSnapshotOf(
    scope: Scope,
  ): Promise<BrandVaultSnapshot | undefined> {
    if (snapshots === undefined) return undefined;
    const versionId = await snapshots.currentVersionId(scope);
    if (versionId === undefined) return undefined;
    return snapshots.readVaultSnapshot(scope, versionId);
  }
  /** A write's answer: `current` is the snapshot it read before it committed. */
  async function detail(
    scope: Scope,
    workflowId: string,
    current?: Current,
  ): Promise<WorkflowDetail> {
    const workflow = await requireWorkflow(database, scope, workflowId);
    const [versions, scenarios, lastAttempts, signUps] = await Promise.all([
      repository.managedVersions(database, scope, [workflowId]),
      repository.managedScenarios(database, scope, workflowId),
      lastAttemptsOf(scope, [workflow]),
      signUpsOf(scope, [workflowId], current),
    ]);
    const inUse = versionInUse(withCreatedBy(versions));
    return {
      ...summaryView(
        workflow,
        versions,
        scenarios.length,
        lastAttempts.get(workflow.id) ?? null,
        signUps.get(workflow.id) ?? null,
      ),
      // The version in use and the earlier ones; a version still being
      // checked, or one whose check failed, is ours until it is in use.
      versions: versions
        .filter(({ id, status }) => id === inUse?.id || status === 'superseded')
        .toSorted((a, b) => b.version - a.version)
        .map((row) => versionView(row, inUse?.id)),
      scenarios: scenarios.map((s) => ({
        id: s.id,
        kind: s.kind,
        ask: s.ask_text,
        persona: s.persona,
        version: s.version,
        heldOut: s.held_out,
        paused: s.paused_at !== null,
      })),
    };
  }
  /**
   * A job's workflow still waiting for its first work: its version in use is
   * the goal writer's, with no steps, and no attempt of its job on its
   * surface has ended. Its version id, else undefined. A retry of a write
   * whose follow-up sends failed after its commit finds the rows that write
   * left, and asks for that work again (`requestJobWork`).
   */
  async function steplessVersionOf(
    tx: DatabaseRuntime['db'],
    scope: Scope,
    workflowId: string,
  ): Promise<string | undefined> {
    const inUse = versionInUse(
      withCreatedBy(await repository.managedVersions(tx, scope, [workflowId])),
    );
    return inUse !== undefined &&
      readWorkflowContent(inUse.content).steps.length === 0
      ? inUse.id
      : undefined;
  }
  /** Whether an attempt of the job on the surface has ended. */
  async function jobTried(
    scope: Scope,
    job: {
      readonly workflowId: string;
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly surface: SimulationSurface;
    },
  ): Promise<boolean> {
    const tried = await lastAttemptRowsOf(scope, [
      {
        id: job.workflowId,
        product_key: job.productKey,
        capability_key: job.capabilityKey,
        surface: job.surface,
      },
    ]);
    return tried.has(job.workflowId);
  }
  /**
   * After the commit: discovery is asked to attempt the job, generation to
   * write its asks, and the stepless version is ready. Each event's id is
   * the version's, so sending them again on a retry (the first send failed
   * after the commit) starts nothing twice.
   */
  async function requestJobWork(
    scope: Scope,
    job: {
      readonly workflowId: string;
      readonly productKey: string;
      readonly capabilityKey: string;
      readonly surface: SimulationSurface;
    },
    versionId: string,
  ) {
    if (input.attempts !== undefined)
      await input.attempts.attemptRequested({
        id: `attempts-job-${versionId}`,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        reason: 'workflow_added',
        scope: {
          kind: 'job',
          productKey: job.productKey,
          capabilityKey: job.capabilityKey,
          surface: job.surface,
        },
      });
    await publisher.publish({
      id: `generation-job-${versionId}`,
      name: GENERATION_REQUESTED,
      data: {
        schemaVersion: 1,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        workflowId: job.workflowId,
      },
    });
    await publisher.publish({
      id: `version-ready-${versionId}`,
      name: WORKFLOW_VERSION_READY,
      data: {
        schemaVersion: 1,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        workflowVersionId: versionId,
      },
    });
  }
  async function audit(
    tx: DatabaseRuntime['db'],
    scope: Awaited<ReturnType<typeof lockedScope>>,
    workflowId: string,
    action: string,
    metadata: Record<string, string> = {},
  ) {
    await auditWriter.append(tx, {
      orgId: scope.orgId,
      attribution: scope.admin.attribution,
      action,
      resourceType: 'workflow',
      resourceId: workflowId,
      metadata: { workspaceId: scope.workspaceId, ...metadata },
      correlationId: null,
    });
  }
  /**
   * A person removed the job from these surfaces: the record writing from
   * attempts skips, and who removed it, in the audit log.
   */
  async function removeSurfaces(
    tx: DatabaseRuntime['db'],
    scope: Awaited<ReturnType<typeof lockedScope>>,
    job: { productKey: string; capabilityKey: string },
    surfaces: readonly SimulationSurface[],
  ) {
    await repository.removeJobSurfaces(tx, scope, { ...job, surfaces });
    await auditWriter.appendMany(
      tx,
      surfaces.map((surface) => ({
        orgId: scope.orgId,
        attribution: scope.admin.attribution,
        action: 'workflow.surface_removed',
        resourceType: 'workflow_job',
        resourceRef: job.capabilityKey,
        metadata: {
          workspaceId: scope.workspaceId,
          productKey: job.productKey,
          surface,
        },
        correlationId: null,
      })),
    );
  }
  async function write(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: WorkflowDefinitionRequest,
    editing?: { workflowId: string; baseVersionId: string },
  ) {
    const scope = await scopeOf(context, workspaceId);
    if (
      !(await repository.managedVaultVersion(
        database,
        scope,
        request.brandVaultVersionId,
      ))
    )
      throw recordNotFound('Brand Vault version');
    if (snapshots === undefined)
      throw new InvariantViolationError(
        'Workflow writes require the Brand Vault snapshot reader.',
      );
    const snapshot = await snapshots.readVaultSnapshot(
      scope,
      request.brandVaultVersionId,
    );
    // Read before the write commits, for its answer's sign-ups (`signUpsOf`).
    const currentVersionId = await snapshots.currentVersionId(scope);
    const current: Current = {
      snapshot:
        currentVersionId === undefined
          ? undefined
          : currentVersionId === request.brandVaultVersionId
            ? snapshot
            : await snapshots.readVaultSnapshot(scope, currentVersionId),
    };
    const selectedProduct = snapshot.products.find(
      (product) => product.key === request.productKey,
    );
    if (selectedProduct === undefined) throw recordNotFound('product');
    if (request.content.seed.length > 0) {
      const operations = new Set(
        [...selectedProduct.surfaces, ...snapshot.company.surfaces].flatMap(
          (surface) =>
            (surface.facts.api_operation ?? []).map(
              (operation) => operation.id,
            ),
        ),
      );
      if (request.content.seed.some((seed) => !operations.has(seed.operation)))
        throw new ConflictError(
          'Prepared data uses an operation outside the selected product and Brand Vault version. Select its preparation operations again.',
        );
    }
    const result = await database.transaction().execute(async (tx) => {
      const scope = await lockedScope(tx, context, workspaceId);
      const at = now();
      const vault = await repository.managedVaultVersion(
        tx,
        scope,
        request.brandVaultVersionId,
      );
      if (!vault) throw recordNotFound('Brand Vault version');
      const product = await repository.managedProduct(
        tx,
        scope,
        request.productKey,
      );
      if (!product) throw recordNotFound('product');
      const starter =
        request.starterRepositoryId === null
          ? null
          : await repository.managedStarter(tx, request.starterRepositoryId);
      if (starter === undefined) throw recordNotFound('starter repository');
      const workflow = editing
        ? await requireWorkflow(tx, scope, editing.workflowId)
        : await repository.insertManagedWorkflow(tx, scope, {
            title: request.title,
            productKey: request.productKey,
            userId: scope.admin.userId,
            now: at,
          });
      const versions = await repository.managedVersions(tx, scope, [
        workflow.id,
      ]);
      const latest = versions.toSorted((a, b) => b.version - a.version)[0];
      const shown = versionInUse(withCreatedBy(versions));
      // An edit is made from the version the person sees: the one in use.
      // A version still being checked is not shown, so it is not a newer one.
      if (editing && shown?.id !== editing.baseVersionId)
        throw new ConflictError(
          'This workflow has a newer definition. Open it again before saving your changes.',
        );
      if (workflow.product_key !== request.productKey)
        throw new ConflictError(
          'A workflow stays with its product. Create a workflow for the other product.',
        );
      if (editing)
        await repository.renameManagedWorkflow(
          tx,
          scope,
          workflow.id,
          request.title,
          at,
        );
      const version = await repository.insertManagedVersion(tx, {
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        workflow_id: workflow.id,
        version: (latest?.version ?? 0) + 1,
        content: JSON.stringify(personContent(request, shown?.content)),
        brand_vault_version_id: request.brandVaultVersionId,
        starter_repository_id: starter?.id ?? null,
        starter_revision: starter?.ref ?? null,
        // The starting files of the definition the edit was made from: the
        // one the screen shows (the ready one, else the newest), as the
        // newest may be a version whose check failed, which is internal
        // (2026-11-16). The newest is still the conflict check above.
        overlay_files_key:
          shown?.starter_repository_id === request.starterRepositoryId
            ? shown.overlay_files_key
            : null,
        product_start: request.productStart,
        browser_setup: request.browser ? 'playwright_mcp' : null,
        ...buildStatusChange({
          status: 'gating',
          changedBy: scope.admin.userId,
          now: at,
        }),
        attention_reason: null,
        status_reason: null,
        model: null,
        created_by: scope.admin.userId,
        created_at: at,
      });
      await audit(
        tx,
        scope,
        workflow.id,
        editing ? 'workflow.updated' : 'workflow.created',
      );
      return { scope, workflowId: workflow.id, versionId: version.id };
    });
    await publisher.publish({
      name: GATES_REQUESTED,
      data: {
        schemaVersion: 1,
        orgId: result.scope.orgId,
        workspaceId,
        workflowVersionId: result.versionId,
      },
    });
    return detail(result.scope, result.workflowId, current);
  }
  /**
   * A workflow added in one sentence: the goal writer gives
   * its title and outcome (and its line when there are several), one
   * transaction stores the workflow with a version that has no steps, and
   * after the commit discovery is asked to attempt the job and generation
   * to write its asks. The same job on the same surface returns the workflow
   * that exists.
   */
  async function addJob(
    context: WorkspaceWriter,
    workspaceId: string,
    request: WorkflowJobRequest,
  ) {
    const scope = await scopeOf(context, workspaceId);
    if (snapshots === undefined)
      throw new InvariantViolationError(
        'Adding a workflow requires the snapshot reader.',
      );
    const versionId = await snapshots.currentVersionId(scope);
    if (versionId === undefined)
      throw new ConflictError(
        'The Brand Vault has no version yet. Add a workflow once research has published one.',
      );
    const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
    if (
      request.productKey !== undefined &&
      !snapshot.products.some(({ key }) => key === request.productKey)
    )
      throw recordNotFound('product');
    const allStarters = await listStarters(database);
    const starters = starterChoices(allStarters);
    const lines =
      request.productKey === undefined && snapshot.products.length > 1
        ? snapshot.products.map((product) => ({
            id: product.key,
            name: product.facts.name?.[0]?.value.text ?? product.key,
            need: product.facts.category?.[0]?.value.need ?? null,
            category: product.facts.category?.[0]?.value.category ?? null,
          }))
        : undefined;
    const company = snapshot.company.facts.name?.[0]?.value.text;
    // One line, or the one asked for: its name, need and category, as
    // generation gives them, so the goal spells the product as it does.
    const named =
      lines === undefined
        ? snapshot.products.find(
            ({ key }) =>
              key === (request.productKey ?? snapshot.products[0]?.key),
          )
        : undefined;
    const line = named === undefined ? undefined : goalLine(named);

    let goal: {
      title: string;
      outcome: string;
      line: string | undefined;
      starter: string | null;
      model: string | null;
    };
    if (request.outcome !== undefined) {
      goal = {
        title: request.title ?? request.job,
        outcome: request.outcome,
        line: undefined,
        starter: null,
        model: null,
      };
    } else if (input.goalModelFor !== undefined) {
      const written = await writeGoal(
        input.goalModelFor(spendFor.generation(scope)),
        {
          job: request.job,
          ...(company === undefined ? {} : { company }),
          ...(line === undefined ? {} : { line }),
          gettingStarted: false,
          ...(lines === undefined ? {} : { lines }),
          starters,
          problems: [],
        },
      );
      goal = {
        title: request.title ?? written.title,
        outcome: written.outcome,
        line: written.line ?? undefined,
        starter: written.starter,
        model: GOAL_WRITER_MODEL.id,
      };
    } else {
      throw new InvariantViolationError(
        'Adding a workflow without an explicit outcome requires the goal model.',
      );
    }

    const productKey =
      request.productKey ?? goal.line ?? snapshot.products[0]?.key;
    const product = snapshot.products.find(({ key }) => key === productKey);
    if (product === undefined || productKey === undefined)
      throw new ConflictError(
        'The Brand Vault has no product to add this workflow to.',
      );
    const offered = jobSurfaces(snapshot, product);
    const chosen: { kind: SimulationSurface; key: string | undefined }[] =
      request.surfaces !== undefined
        ? request.surfaces.map((kind) => ({
            kind,
            key: offered.find((surface) => surface.kind === kind)?.key,
          }))
        : offered.map(({ kind, key }) => ({ kind, key }));
    if (chosen.length === 0)
      throw new ConflictError(
        'This product has no surface in its Brand Vault yet. Pass surfaces explicitly (for example ["api"] or ["cli"]) to create the workflow anyway.',
      );
    const logins = await surfacesWithLogin(database, scope);
    const capabilityKey = personJobKey(productKey, request.job);
    let starter: (typeof allStarters)[number] | undefined;
    if (request.starterRepositoryId !== undefined) {
      if (request.starterRepositoryId !== null) {
        starter = allStarters.find(
          ({ id }) => id === request.starterRepositoryId,
        );
        if (starter === undefined) throw recordNotFound('starter repository');
      }
    } else if (goal.starter !== null) {
      starter = allStarters.find(({ name }) => name === goal.starter);
    }
    const stored = await database.transaction().execute(async (tx) => {
      const locked = await lockedScope(tx, context, workspaceId);
      await lockWorkflowStore(tx, locked);
      const each: {
        surface: SimulationSurface;
        workflowId: string;
        /** The version this request added; null when the workflow was there. */
        versionId: string | null;
        /** The stepless version of a workflow that was there, whose work may be undone. */
        stepless: string | undefined;
      }[] = [];
      for (const { kind: surface, key: surfaceKey } of chosen) {
        const existing = await repository.findManagedWorkflowForJob(
          tx,
          locked,
          { productKey, capabilityKey, surface },
        );
        if (existing !== undefined) {
          each.push({
            surface,
            workflowId: existing.id,
            versionId: null,
            stepless: await steplessVersionOf(tx, locked, existing.id),
          });
          continue;
        }
        const at = now();
        const workflow = await repository.insertManagedWorkflow(tx, locked, {
          title: goal.title,
          productKey,
          userId: locked.admin.userId,
          now: at,
          capabilityKey,
          surface,
        });
        const version = await repository.insertManagedVersion(tx, {
          org_id: locked.orgId,
          workspace_id: locked.workspaceId,
          workflow_id: workflow.id,
          version: 1,
          content: JSON.stringify(
            goalContent({ text: request.job, outcome: goal.outcome }),
          ),
          brand_vault_version_id: versionId,
          starter_repository_id: starter?.id ?? null,
          starter_revision: starter?.ref ?? null,
          overlay_files_key: null,
          product_start:
            surfaceKey !== undefined && logins.has(`${surface}:${surfaceKey}`)
              ? 'test_account'
              : 'none',
          browser_setup: 'playwright_mcp',
          ...buildStatusChange({
            status: 'not_gated',
            changedBy: locked.admin.userId,
            now: at,
          }),
          basis: 'goal_only',
          attention_reason: null,
          status_reason: null,
          model: goal.model,
          // The goal writer wrote it; who added the job is on the workflow
          // and in the audit log. A person-written version would keep the
          // attempt's steps out of use.
          created_by: null,
          created_at: at,
        });
        await audit(tx, locked, workflow.id, 'workflow.created');
        each.push({
          surface,
          workflowId: workflow.id,
          versionId: version.id,
          stepless: undefined,
        });
      }
      // The surfaces the person unticked stay without the job: writing from
      // attempts does not add it back there. Adding it by hand clears that.
      const job = { productKey, capabilityKey };
      await repository.restoreJobSurfaces(tx, locked, {
        ...job,
        surfaces: chosen.map(({ kind }) => kind),
      });
      if (request.surfaces !== undefined) {
        // An unticked surface where the job already has a workflow keeps
        // it: unticking declines a new one, it does not remove that one.
        const unticked: SimulationSurface[] = [];
        for (const { kind } of offered) {
          if (request.surfaces.includes(kind)) continue;
          const there = await repository.findManagedWorkflowForJob(tx, locked, {
            productKey,
            capabilityKey,
            surface: kind,
          });
          if (there === undefined) unticked.push(kind);
        }
        await removeSurfaces(tx, locked, job, unticked);
      }
      return { scope: locked, each };
    });
    const { scope: added } = stored;
    for (const { surface, workflowId, versionId, stepless } of stored.each) {
      const job = { workflowId, productKey, capabilityKey, surface };
      if (versionId !== null) await requestJobWork(added, job, versionId);
      // A workflow already there whose work is still undone: a retry of an
      // add whose sends failed after its commit asks for that work again.
      else if (stepless !== undefined && !(await jobTried(added, job)))
        await requestJobWork(added, job, stepless);
    }
    return {
      items: await Promise.all(
        stored.each.map(async ({ workflowId, versionId: addedVersion }) => ({
          workflow: await detail(added, workflowId, { snapshot }),
          added: addedVersion !== null,
        })),
      ),
    };
  }
  return {
    tracking: createTrackingService({ database, now }),
    async options(
      context: OrganizationAccessContext,
      workspaceId: string,
      brandVaultVersionId?: string,
    ) {
      const scope = await scopeOf(context, workspaceId);
      if (snapshots === undefined)
        throw new InvariantViolationError(
          'Workflow editor choices require the Brand Vault snapshot reader.',
        );
      const versionId =
        brandVaultVersionId ?? (await snapshots.currentVersionId(scope));
      if (versionId === undefined)
        return {
          brandVaultVersionId: null,
          products: [],
          facts: [],
          preparationOperations: [],
        };
      if (!(await repository.managedVaultVersion(database, scope, versionId)))
        throw recordNotFound('Brand Vault version');
      const snapshot = await snapshots.readVaultSnapshot(scope, versionId);
      return {
        brandVaultVersionId: versionId,
        products: snapshot.products.flatMap((product) => {
          const [name] = product.facts.name ?? [];
          return name === undefined
            ? []
            : [
                {
                  key: product.key,
                  name: name.value.text,
                  surfaces: jobSurfaces(snapshot, product).map(
                    ({ kind }) => kind,
                  ),
                },
              ];
        }),
        facts: snapshot.products.flatMap((product) =>
          product.capabilities.flatMap((capability) => [
            ...(capability.facts.operation ?? [])
              .filter((fact) => fact.status === 'accepted')
              .map((fact) => ({
                id: fact.id,
                label: JSON.stringify(fact.value),
              })),
            // A docs workflow's steps cite its documented steps.
            ...(capability.facts.documented_step ?? [])
              .filter((fact) => fact.status === 'accepted')
              .map((fact) => ({
                id: fact.id,
                label: `${fact.value.kind}: ${fact.value.action}`,
              })),
          ]),
        ),
        preparationOperations: snapshot.products.flatMap((product) =>
          [...product.surfaces, ...snapshot.company.surfaces].flatMap(
            (surface) =>
              (surface.facts.api_operation ?? []).map((fact) => ({
                productKey: product.key,
                id: fact.id,
                label: `${fact.value.method} ${fact.value.path}`,
              })),
          ),
        ),
      };
    },
    async list(
      context: WorkspaceReader,
      workspaceId: string,
      query: WorkflowListQuery,
    ) {
      const scope = await scopeOf(context, workspaceId);
      const candidates = await repository.managedWorkflowCandidates(
        database,
        scope,
        {
          cursor: decodeTimestampIdCursor('workflows', query.cursor),
          ...(query.q === undefined
            ? {}
            : { q: query.q, productKeys: productKeysOf(query.productKey) }),
        },
      );
      const lastAttempts = await lastAttemptsOf(scope, candidates);
      const product = query.product?.split(',');
      const surface = query.surface?.split(',');
      const attempt = query.lastAttempt?.split(',');
      const status = query.status?.split(',');
      const productCounts = new Map<string, number>();
      const surfaceCounts = new Map<SimulationSurface, number>();
      const attemptCounts = {
        done: 0,
        located: 0,
        stopped: 0,
        not_made: 0,
        none: 0,
      };
      const statusCounts = { active: 0, paused: 0 };
      const rows = candidates.filter((row) => {
        const lastAttempt = lastAttempts.get(row.id)?.result ?? 'none';
        const state = row.paused_at === null ? 'active' : 'paused';
        const matchesProduct = product?.includes(row.product_key) ?? true;
        const matchesSurface =
          surface === undefined ||
          (row.surface !== null && surface.includes(row.surface));
        const matchesAttempt = attempt?.includes(lastAttempt) ?? true;
        const matchesStatus = status?.includes(state) ?? true;
        if (matchesSurface && matchesAttempt && matchesStatus)
          productCounts.set(
            row.product_key,
            (productCounts.get(row.product_key) ?? 0) + 1,
          );
        if (
          matchesProduct &&
          matchesAttempt &&
          matchesStatus &&
          row.surface !== null
        )
          surfaceCounts.set(
            row.surface,
            (surfaceCounts.get(row.surface) ?? 0) + 1,
          );
        if (matchesProduct && matchesSurface && matchesStatus)
          attemptCounts[lastAttempt] += 1;
        if (matchesProduct && matchesSurface && matchesAttempt)
          statusCounts[state] += 1;
        return (
          matchesProduct &&
          matchesSurface &&
          matchesAttempt &&
          matchesStatus &&
          row.after_cursor
        );
      });
      const page = rows.slice(0, query.limit);
      const ids = page.map((row) => row.id);
      const [versions, counts, signUps] = await Promise.all([
        repository.managedVersionsForList(database, scope, ids),
        repository.scenarioCounts(database, scope, ids),
        signUpsOf(scope, ids),
      ]);
      const byWorkflow = Map.groupBy(versions, (v) => v.workflow_id);
      const countByWorkflow = new Map(
        counts.map((row) => [row.workflow_id, Number(row.count)]),
      );
      const last = page.at(-1);
      return {
        items: page.map((row) =>
          summaryView(
            row,
            byWorkflow.get(row.id) ?? [],
            countByWorkflow.get(row.id) ?? 0,
            lastAttempts.get(row.id) ?? null,
            signUps.get(row.id) ?? null,
          ),
        ),
        counts: {
          product: Object.fromEntries(productCounts),
          surface: Object.fromEntries(surfaceCounts),
          lastAttempt: attemptCounts,
          status: statusCounts,
        },
        nextCursor:
          rows.length > query.limit && last
            ? encodeTimestampIdCursor('workflows', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },
    async get(
      context: WorkspaceReader,
      params: { workspaceId: string; workflowId: string },
    ) {
      return detail(
        await scopeOf(context, params.workspaceId),
        params.workflowId,
      );
    },
    create(
      context: OrganizationAdminContext,
      workspaceId: string,
      request: WorkflowDefinitionRequest,
    ) {
      return write(context, workspaceId, request);
    },
    /**
     * A job added in one sentence: its workflow on each surface, and whether
     * each was added or already there. By an Admin, or by a Customer API key
     * with `workflows:write`.
     */
    addJob(
      context: WorkspaceWriter,
      workspaceId: string,
      request: WorkflowJobRequest,
    ) {
      return addJob(context, workspaceId, request);
    },
    update(
      context: OrganizationAdminContext,
      params: { workspaceId: string; workflowId: string },
      request: WorkflowUpdateRequest,
    ) {
      return write(context, params.workspaceId, request, {
        workflowId: params.workflowId,
        baseVersionId: request.baseVersionId,
      });
    },
    async pause(
      context: OrganizationAccessContext,
      workspaceId: string,
      input: WorkflowPauseRequest,
    ) {
      return database.transaction().execute(async (tx) => {
        const person =
          await accessContextService.requireOrganizationForMutation(
            tx,
            context.principal,
            context.orgId,
          );
        const scope = { orgId: person.orgId, workspaceId };
        if (!(await accessContextService.shareLiveWorkspace(tx, scope)))
          throw recordNotFound('workspace');
        const { workflowIds, paused } = input;
        const selected = await repository.selectedWorkflowIds(
          tx,
          scope,
          workflowIds,
        );
        if (selected.length !== workflowIds.length)
          throw recordNotFound('workflow');
        const changed = await repository.updateWorkflowPause(
          tx,
          scope,
          workflowIds,
          paused,
          now(),
        );
        const updated = new Set(changed.map(({ id }) => id));
        await auditWriter.appendMany(
          tx,
          changed.map(({ id }) => ({
            orgId: scope.orgId,
            attribution: person.attribution,
            action: paused ? WORKFLOW_PAUSED : WORKFLOW_RESUMED,
            resourceType: 'workflow',
            resourceId: id,
            metadata: { workspaceId },
            correlationId: null,
          })),
        );
        return {
          paused,
          updatedWorkflowIds: workflowIds.filter((id) => updated.has(id)),
          unchangedWorkflowIds: workflowIds.filter((id) => !updated.has(id)),
        };
      });
    },
    async archive(
      context: OrganizationAdminContext,
      params: { workspaceId: string; workflowId: string },
    ) {
      await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        await lockWorkflowStore(tx, scope);
        const workflow = await requireWorkflow(tx, scope, params.workflowId);
        // Archiving removes the job from its surface, as unticking does, so
        // the mix neither places nor attempts it there and generation does
        // not write it again (decided 2026-11-21). Adding the job there by
        // hand clears it.
        if (workflow.capability_key !== null && workflow.surface !== null)
          await removeSurfaces(
            tx,
            scope,
            {
              productKey: workflow.product_key,
              capabilityKey: workflow.capability_key,
            },
            [workflow.surface],
          );
        await repository.archiveManagedWorkflow(
          tx,
          scope,
          params.workflowId,
          buildSoftDelete({ deletedBy: scope.admin.userId, now: now() }),
        );
        await audit(tx, scope, params.workflowId, 'workflow.archived');
      });
      return { archivedWorkflowId: params.workflowId };
    },
    /**
     * Asks for the job to be attempted again on its surface; a new version
     * is written when that attempt settles, only if it finds more than the
     * workflow stands on. A workflow from before workflows had a surface is
     * drafted again from the docs, as it always was.
     */
    async regenerate(
      context: OrganizationAdminContext,
      params: { workspaceId: string; workflowId: string },
    ) {
      const { scope, workflow } = await database
        .transaction()
        .execute(async (tx) => {
          const scope = await lockedScope(tx, context, params.workspaceId);
          const workflow = await requireWorkflow(tx, scope, params.workflowId);
          if (workflow.capability_key === null)
            throw new ConflictError(
              'This workflow names no job to try again. Edit its definition instead.',
            );
          await audit(
            tx,
            scope,
            params.workflowId,
            'workflow.regeneration_requested',
          );
          return { scope, workflow };
        });
      if (
        workflow.surface !== null &&
        workflow.capability_key !== null &&
        input.attempts !== undefined
      ) {
        await input.attempts.attemptRequested({
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          reason: 'regenerate',
          scope: isGettingStartedKey(workflow.capability_key)
            ? { kind: 'everything_due' }
            : {
                kind: 'job',
                productKey: workflow.product_key,
                capabilityKey: workflow.capability_key,
                surface: workflow.surface,
              },
        });
        return { requested: true as const };
      }
      await publisher.publish({
        name: GENERATION_REQUESTED,
        data: {
          schemaVersion: 1,
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          workflowId: params.workflowId,
          workflowVersionId: randomUUID(),
        },
      });
      return { requested: true as const };
    },
    /**
     * Moves a workflow's job to another of its product's surfaces (decided
     * 2026-11-21). Its versions are the old surface's, so all are superseded
     * and a goal on the new surface is stored, the goal writer's (no author),
     * so the new surface's attempt can bring its steps into use; who moved
     * it is in the audit log. The last attempt follows the surface, so it
     * reads "Not tried yet" until the new attempt ends. The old surface is
     * remembered as removed, so writing from attempts does not add the job
     * back there. The same job already on the new surface is refused.
     */
    async changeSurface(
      context: OrganizationAdminContext,
      params: { workspaceId: string; workflowId: string },
      request: WorkflowSurfaceRequest,
    ) {
      const scope = await scopeOf(context, params.workspaceId);
      if (snapshots === undefined)
        throw new InvariantViolationError(
          "Changing a workflow's surface requires the snapshot reader.",
        );
      const vaultVersionId = await snapshots.currentVersionId(scope);
      if (vaultVersionId === undefined)
        throw new ConflictError(
          'The Brand Vault has no version yet. Change the surface once research has published one.',
        );
      const snapshot = await snapshots.readVaultSnapshot(scope, vaultVersionId);
      const logins = await surfacesWithLogin(database, scope);
      const moved = await database.transaction().execute(async (tx) => {
        const locked = await lockedScope(tx, context, params.workspaceId);
        await lockWorkflowStore(tx, locked);
        const workflow = await requireWorkflow(tx, locked, params.workflowId);
        const capabilityKey = workflow.capability_key;
        if (capabilityKey === null || workflow.surface === null)
          throw new ConflictError(
            'This workflow names no job on a surface. Edit its definition instead.',
          );
        // Getting started is the sign-up on its account's own surface.
        if (isGettingStartedKey(capabilityKey))
          throw new ConflictError(
            'Getting started is tried on the surface its account is made on, so it cannot be moved. Add the job you want on another surface in a sentence instead.',
          );
        if (workflow.surface === request.surface) {
          // Already there: a retry of a move whose sends failed after its
          // commit asks again for the work still undone (`requestJobWork`).
          const stepless = await steplessVersionOf(tx, locked, workflow.id);
          return stepless === undefined
            ? undefined
            : {
                scope: locked,
                productKey: workflow.product_key,
                capabilityKey,
                versionId: stepless,
                moved: false,
              };
        }
        const product = snapshot.products.find(
          ({ key }) => key === workflow.product_key,
        );
        const offered =
          product === undefined ? [] : jobSurfaces(snapshot, product);
        const target = offered.find(({ kind }) => kind === request.surface);
        if (target === undefined)
          throw new ConflictError(
            `This product has no ${request.surface} surface in its Brand Vault. Choose from its surfaces: ${offered.map(({ kind }) => kind).join(', ') || 'none yet'}.`,
          );
        const taken = await repository.findManagedWorkflowForJob(tx, locked, {
          productKey: workflow.product_key,
          capabilityKey,
          surface: request.surface,
        });
        if (taken !== undefined)
          throw new ConflictError(
            `This job already has a workflow on ${request.surface}. Open that workflow instead of moving this one.`,
          );
        const versions = await repository.managedVersions(tx, locked, [
          workflow.id,
        ]);
        const inUse = versionInUse(withCreatedBy(versions));
        const job =
          inUse === undefined ? null : readWorkflowContent(inUse.content).job;
        if (inUse === undefined || job === null)
          throw new ConflictError(
            'This workflow has no job sentence to try on another surface. Add the job again in a sentence on that surface instead.',
          );
        const at = now();
        const nextVersion =
          Math.max(...versions.map(({ version }) => version)) + 1;
        const superseded = await supersedeOlderVersions(tx, locked, {
          workflowId: workflow.id,
          olderThan: nextVersion,
          fields: {
            ...buildStatusChange({
              status: 'superseded',
              changedBy: locked.admin.userId,
              now: at,
            }),
            attention_reason: null,
            status_reason: null,
          },
        });
        await repository.moveManagedWorkflow(tx, locked, {
          workflowId: workflow.id,
          surface: request.surface,
          // The Admin this route admitted, whom the lock above found still
          // an Admin: moving a workflow makes it a person's.
          movedBy: context.userId,
          now: at,
        });
        // Generation's asks were worded for the surface it left: deleted, so
        // it writes them again for the new one. A person's asks stay.
        const deletedAsks = await repository.deleteWorkflowScenarios(
          tx,
          locked,
          workflow.id,
          buildSoftDelete({ deletedBy: locked.admin.userId, now: at }),
          { onlyUntouchedGenerated: true },
        );
        await auditWriter.appendMany(
          tx,
          deletedAsks.map((id) => ({
            orgId: locked.orgId,
            attribution: locked.admin.attribution,
            action: 'scenario.deleted',
            resourceType: 'scenario',
            resourceId: id,
            metadata: { workspaceId: locked.workspaceId },
            correlationId: null,
          })),
        );
        const version = await repository.insertManagedVersion(tx, {
          org_id: locked.orgId,
          workspace_id: locked.workspaceId,
          workflow_id: workflow.id,
          version: nextVersion,
          content: JSON.stringify(
            goalContent({ text: job.text, outcome: job.outcome }),
          ),
          brand_vault_version_id: vaultVersionId,
          starter_repository_id: inUse.starter_repository_id,
          starter_revision: inUse.starter_revision,
          overlay_files_key: null,
          product_start: logins.has(`${request.surface}:${target.key}`)
            ? 'test_account'
            : 'none',
          browser_setup: 'playwright_mcp',
          ...buildStatusChange({
            status: 'not_gated',
            changedBy: locked.admin.userId,
            now: at,
          }),
          basis: 'goal_only',
          attention_reason: null,
          status_reason: null,
          model: GOAL_WRITER_MODEL.id,
          created_by: null,
          created_at: at,
        });
        const pair = { productKey: workflow.product_key, capabilityKey };
        await removeSurfaces(tx, locked, pair, [workflow.surface]);
        await repository.restoreJobSurfaces(tx, locked, {
          ...pair,
          surfaces: [request.surface],
        });
        await audit(tx, locked, workflow.id, 'workflow.surface_changed', {
          from: workflow.surface,
          to: request.surface,
        });
        await auditWriter.appendMany(
          tx,
          superseded.map((id) => ({
            orgId: locked.orgId,
            attribution: locked.admin.attribution,
            action: 'workflow_version.status_changed',
            resourceType: 'workflow_version',
            resourceId: id,
            metadata: { workspaceId: locked.workspaceId, status: 'superseded' },
            correlationId: null,
          })),
        );
        return { scope: locked, ...pair, versionId: version.id, moved: true };
      });
      if (moved !== undefined) {
        const job = {
          workflowId: params.workflowId,
          productKey: moved.productKey,
          capabilityKey: moved.capabilityKey,
          surface: request.surface,
        };
        if (moved.moved || !(await jobTried(moved.scope, job)))
          await requestJobWork(moved.scope, job, moved.versionId);
      }
      return detail(scope, params.workflowId, { snapshot });
    },
    /**
     * What the workflow's last attempt did and met, in the agent's own
     * words: the read Ask Agentrail explains "Why?" from.
     */
    async lastAttemptDetail(
      context: OrganizationAccessContext,
      params: { workspaceId: string; workflowId: string },
    ): Promise<WorkflowLastAttemptDetail> {
      const scope = await scopeOf(context, params.workspaceId);
      const workflow = await requireWorkflow(
        database,
        scope,
        params.workflowId,
      );
      const last = (await lastAttemptRowsOf(scope, [workflow])).get(
        workflow.id,
      );
      if (last === undefined) return { attempt: null };
      const stored = await attemptReportOf(database, scope, last.id);
      if (stored === undefined || stored.surface === null)
        throw new LastAttemptSurfaceMissingError(last.id, workflow.id);
      // Every stored report was parsed with its kind's schema when it ended.
      if (last.kind === 'getting_in') {
        const report = gettingInReportSchema.parse(stored.agent);
        return {
          attempt: {
            result: report.result,
            surface: stored.surface,
            stoppedReason: report.stoppedReason,
            stoppedBy: report.stoppedBy,
            notMadeReason: report.notMadeReason,
            notMadeBecause: null,
            neededFirst: null,
            steps: report.steps.map(({ action, where, saw }) => ({
              action,
              where,
              saw,
            })),
          },
        };
      }
      const report = jobReportSchema.parse(stored.agent);
      return {
        attempt: {
          result: report.result,
          surface: stored.surface,
          stoppedReason: report.stoppedReason,
          stoppedBy: report.stoppedBy,
          notMadeReason: report.notMadeReason,
          notMadeBecause: report.notMadeBecause,
          neededFirst: report.neededFirst,
          steps: report.steps.map(({ action, where, saw }) => ({
            action,
            where,
            saw,
          })),
        },
      };
    },
    /** What the workflow's last attempt met. Starts nothing: a gate's verdict is ours. */
    async readiness(
      context: OrganizationAccessContext,
      params: {
        workspaceId: string;
        workflowId: string;
        workflowVersionId: string;
      },
    ) {
      const scope = await scopeOf(context, params.workspaceId);
      const workflow = await requireWorkflow(
        database,
        scope,
        params.workflowId,
      );
      const versions = await repository.managedVersions(database, scope, [
        params.workflowId,
      ]);
      if (!versions.some((v) => v.id === params.workflowVersionId))
        throw recordNotFound('workflow version');
      const lastAttempts = await lastAttemptsOf(scope, [workflow]);
      return { lastAttempt: lastAttempts.get(workflow.id) ?? null };
    },
  };
}
export type WorkflowManagementService = ReturnType<
  typeof createWorkflowManagementService
>;

/** The goal of a person's sentence, asked again with what was wrong; refused, the request fails. */
async function writeGoal(
  model: SetupGenerationModel,
  question: Parameters<typeof goalWriterQuestion>[0],
) {
  const { outcome, reasons } = await askWithRetries(
    async (_n, problems) => {
      const asked = { ...question, problems };
      try {
        return readGoalReply(
          await model.ask(goalWriterQuestion(asked, GOAL_WRITER_MODEL.id)),
          asked,
        );
      } catch (error: unknown) {
        if (error instanceof ModelProviderError)
          throw error.retriable
            ? new RetryableThirdPartyError(
                "Writing this workflow's goal is not available right now. Try again in a moment.",
                { cause: error },
              )
            : new TerminalThirdPartyError(
                "Writing this workflow's goal was refused. Try again later.",
                { cause: error },
              );
        throw error;
      }
    },
    (each) => (each.kind === 'goal' ? [] : each.problems),
  );
  if (outcome.kind !== 'goal') throw new GoalNotWrittenError(reasons);
  return outcome.goal;
}

const MAX_JOB_KEY_LENGTH = 255;
const JOB_KEY_HASH_LENGTH = 24;

function trimHighSurrogate(value: string): string {
  return value.replace(/[\uD800-\uDBFF]$/u, '');
}

function jobKeyHash(value: string): string {
  return createHash('sha256')
    .update(value)
    .digest('hex')
    .slice(0, JOB_KEY_HASH_LENGTH);
}

/**
 * A person's job key: `<line>/<slug of the sentence>`, never in Getting
 * started's names (`<line>/getting-started…`), which every reader takes for
 * the sign-up job (decided 2026-11-21). "getting started with webhooks"
 * becomes `<line>/job-getting-started-with-webhooks`.
 */
export function personJobKey(productKey: string, job: string) {
  const rawSlug = slugKey(job);
  const slug = rawSlug === '' ? `job-${jobKeyHash(job.trim())}` : rawSlug;
  const natural = `${productKey}/${slug}`;
  const key = isGettingStartedKey(natural)
    ? `${productKey}/job-${slug}`
    : natural;
  if (key.length <= MAX_JOB_KEY_LENGTH) return key;

  const suffix = jobKeyHash(key);
  const slugBudget = MAX_JOB_KEY_LENGTH - productKey.length - 1;
  if (slugBudget < JOB_KEY_HASH_LENGTH) {
    const productPrefix = trimHighSurrogate(
      productKey.slice(0, MAX_JOB_KEY_LENGTH - JOB_KEY_HASH_LENGTH - 1),
    );
    return `${productPrefix}/${suffix}`;
  }

  const jobPart = key.slice(productKey.length + 1);
  const prefixBudget = slugBudget - JOB_KEY_HASH_LENGTH - 1;
  if (prefixBudget <= 0) return `${productKey}/${suffix}`;

  // Slugs allow Unicode letters. Drop a partial surrogate pair and trailing
  // hyphens at the cut; re-check Getting started in case the cut landed on
  // `getting-started` inside a longer word.
  const buildBounded = (source: string) => {
    const slugPrefix = trimHighSurrogate(source.slice(0, prefixBudget)).replace(
      /-+$/,
      '',
    );
    return slugPrefix === ''
      ? `${productKey}/${suffix}`
      : `${productKey}/${slugPrefix}-${suffix}`;
  };
  const bounded = buildBounded(jobPart);
  return isGettingStartedKey(bounded)
    ? buildBounded(`job-${jobPart}`)
    : bounded;
}

/**
 * The surfaces a job can be tried on for a line: its own and the company's
 * in the Brand Vault, one per kind (a workflow is one job on one kind of
 * surface), in the Brand Vault's order.
 */
export function jobSurfaces(
  snapshot: BrandVaultSnapshot,
  product: BrandVaultSnapshot['products'][number],
): { kind: SimulationSurface; key: string }[] {
  const byKind = new Map<SimulationSurface, string>();
  for (const { kind, key } of [
    ...product.surfaces,
    ...snapshot.company.surfaces,
  ]) {
    const surface = JOB_SURFACES.find((each) => each === kind);
    if (surface !== undefined && !byKind.has(surface)) byKind.set(surface, key);
  }
  return [...byKind].map(([kind, key]) => ({ kind, key }));
}
const JOB_SURFACES: readonly SimulationSurface[] = [
  'web_app',
  'api',
  'cli',
  'mcp_server',
];

/**
 * A person's definition as stored. With the job and its outcome (in the
 * content sent, else on the version they edited), version 2 with
 * `writtenFrom: person`, so one job keeps one outcome on every version;
 * without, version 1 as it always was.
 */
function personContent(request: WorkflowDefinitionRequest, edited: unknown) {
  const editedJob =
    edited === undefined ? null : readWorkflowContent(edited).job;
  if ('schemaVersion' in request.content) {
    const v1 = request.content;
    return editedJob === null
      ? v1
      : writtenWorkflowContent({
          ...v1,
          schemaVersion: 2,
          job: editedJob,
          writtenFrom: { kind: 'person' },
        });
  }
  const { job, ...rest } = request.content;
  const kept = job ?? editedJob;
  return kept === null
    ? parseWorkflowContentV1({ ...rest, schemaVersion: 1 })
    : writtenWorkflowContent({
        ...rest,
        schemaVersion: 2,
        job: kept,
        writtenFrom: { kind: 'person' },
      });
}
