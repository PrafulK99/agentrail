import { createHash, randomUUID } from 'node:crypto';
import { simulationBulkRunResponseSchema } from '@agentrail/contracts';
import type { WakeRunner } from './work-events.js';
import type {
  SimulationBulkRunRequest,
  SimulationBulkRunResponse,
  SimulationKeyPlacement,
  SimulationMcpSetting,
  SimulationScenarioRunResponse,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type WorkspaceReader,
} from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import {
  ConflictError,
  InvariantViolationError,
  recordNotFound,
} from '../../errors/index.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { findLiveOrganizationProviderCredentialsByProviders } from '../provider-credentials/index.js';
import { listPreparedStarters } from '../repositories/repository-lookup-repository.js';
import { selectedScenarioIds } from '../scenarios/bulk-repository.js';
import { selectedWorkflowIds } from '../workflows/management-repository.js';
import { productOf, type McpPreinstallProblem } from './assignment-building.js';
import { starterForLanguages } from './prompt-schedule-policy.js';
import {
  AgentModelNotSelectableError,
  StarterNotPreparedError,
  launchRun,
  launchRuns,
  type RunToLaunch,
} from './run-launch.js';
import {
  findOfferedAgentModel,
  findRunBatch,
  findScenarioToRun,
  listBulkScenarioAgentModels,
  listBulkScenariosToRun,
  listOfferedAgentModelsByIds,
  storeRunBatch,
  type ScenarioAgentModel,
  type ScenarioToRun,
} from './run-now-repository.js';
import {
  keyPlacementOf,
  mcpPreinstallProblemOf,
  productLanguages,
} from './scenario-vault.js';
import { refusalMessage } from './run-now-refusal.js';
import { lockScenarioRunLaunches } from './run-repository.js';
import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';
import { lockOrganizationExecutionQuota } from './execution-quota-repository.js';
import { recordRunsLaunched } from './run-ledger.js';
import { listHeldKeySurfaces } from './held-keys-repository.js';

/**
 * Running one scenario now: exactly
 * one run, on the agent model the person names, which must be one the
 * scenario runs on, started at once and attributed to them. A scenario runs
 * now even while paused. Its workflow must have a version in use (or it has
 * no workflow) and its starter must be prepared.
 *
 * The run's MCP setting is the request's: `found`, as every scheduled run, or
 * `preinstalled`, the product's MCP servers in the agent's configuration
 * before it starts. A `found` run counts toward the period's samples, as a
 * scheduled run does; a `preinstalled` one does not, because the schedule's
 * samples are all `found`.
 */

/** Why a scenario cannot be run now; each is said to the person in words. */
export type RunNowRefusal =
  | { readonly kind: 'not_found' }
  /** Held out of scheduling for the judging benchmark. */
  | { readonly kind: 'held_out' }
  /** Its workflow has no version in use: none that isn't superseded. */
  | { readonly kind: 'not_ready' }
  /** Its starter has no prepared image yet; it can be run once it has. */
  | { readonly kind: 'starter_not_prepared' }
  /**
   * The agent model named is not one the scenario runs on, or can no longer
   * be launched.
   */
  | { readonly kind: 'agent_model_not_offered'; readonly agentModelId: string }
  /** The vault's current version no longer holds the scenario's product. */
  | { readonly kind: 'product_missing' }
  | { readonly kind: 'vault_not_ready' }
  /**
   * Preinstalled was asked for, and the product's MCP servers cannot be: the
   * claim would refuse to build them by the same rule.
   */
  | {
      readonly kind: 'mcp_not_preinstallable';
      readonly problem: McpPreinstallProblem;
    }
  /** The scenario or its workflow changed while it started. */
  | { readonly kind: 'changed' }
  | {
      readonly kind: 'quota_exceeded';
      readonly used: number;
      readonly limit: number;
      readonly needed?: number;
      readonly resetsAt: string;
      readonly bookingUrl: string | null;
    };

export type RunNowPreview =
  | RunNowRefusal
  | {
      readonly kind: 'ready';
      /** The scenario's current ask, which names it on a run-now card. */
      readonly ask: string;
      readonly agentModel: ScenarioAgentModel;
    };

export type RunNowOutcome =
  | RunNowRefusal
  | {
      readonly kind: 'launched';
      readonly value: SimulationScenarioRunResponse;
    };

export interface RunNowInput {
  readonly scenarioId: string;
  readonly agentModelId: string;
  readonly mcpSetting: SimulationMcpSetting;
}

export type BulkRunOutcome =
  | { readonly kind: 'launched'; readonly value: SimulationBulkRunResponse }
  | {
      readonly kind: 'none_runnable';
      readonly message: string;
      /** Each scenario named and why it cannot run, as the message joins them. */
      readonly skipped: SimulationBulkRunResponse['skipped'];
    }
  | Extract<RunNowRefusal, { kind: 'quota_exceeded' }>;

const NO_RUNNABLE_MODELS =
  'This scenario has no runnable agent models. Choose at least one agent model or pass agentModelIds in the launch request.';

type Scope = { readonly orgId: string; readonly workspaceId: string };

function bulkOutcome(value: SimulationBulkRunResponse): BulkRunOutcome {
  if (value.runs.length > 0) return { kind: 'launched', value };
  const reasons = [...new Set(value.skipped.map(({ reason }) => reason))];
  return {
    kind: 'none_runnable',
    skipped: value.skipped,
    message:
      reasons.length > 0
        ? reasons.join(' ')
        : 'No visible scenarios were found. Select a workflow with scenarios or choose visible scenarios directly.',
  };
}

async function requireBulkSelection(
  executor: DatabaseExecutor,
  scope: Scope,
  input: SimulationBulkRunRequest,
  lock: boolean,
) {
  if (input.workflowIds !== undefined) {
    const selected = await selectedWorkflowIds(
      executor,
      scope,
      input.workflowIds,
      lock,
    );
    if (selected.length !== input.workflowIds.length)
      throw recordNotFound('workflow');
  } else if (input.scenarioIds !== undefined) {
    const selected = await selectedScenarioIds(
      executor,
      scope,
      input.scenarioIds,
      lock,
    );
    if (selected.length !== input.scenarioIds.length)
      throw recordNotFound('scenario');
  }
}

function launchStateChanged(
  before: ScenarioToRun,
  after: ScenarioToRun,
): boolean {
  return (
    before.scenario_version_id !== after.scenario_version_id ||
    before.workflow_version_id !== after.workflow_version_id ||
    before.product_key !== after.product_key ||
    before.starter_mode !== after.starter_mode ||
    before.starter_repository_id !== after.starter_repository_id
  );
}

/**
 * A single launch's request key: a retry with the same key and request
 * answers the first launch's runs and starts nothing; the same key with
 * another request is refused. Kept with bulk runs' keys, in the workspace.
 */
export interface RunNowKey {
  readonly key: string;
}

export interface SimulationRunNowService {
  launchBulk(
    context: WorkspaceReader,
    workspaceId: string,
    key: string,
    input: SimulationBulkRunRequest,
  ): Promise<BulkRunOutcome>;
  /** What running the scenario now would start, without starting it. */
  preview(
    context: WorkspaceReader,
    workspaceId: string,
    input: RunNowInput,
  ): Promise<RunNowPreview>;
  launch(
    context: WorkspaceReader,
    workspaceId: string,
    input: RunNowInput,
    idempotency?: RunNowKey,
  ): Promise<RunNowOutcome>;
}

/** What a single launch with a request key is matched by on a retry. */
function singleLaunchHash(input: RunNowInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        scenarioId: input.scenarioId,
        agentModelId: input.agentModelId,
        mcpSetting: input.mcpSetting,
      }),
    )
    .digest('hex');
}

export function createSimulationRunNowService(deps: {
  readonly wakeRunner?: WakeRunner | undefined;
  readonly database: DatabaseRuntime['db'];
  /** Absent where readiness is not configured; no run can be launched there. */
  readonly snapshots: SnapshotReader | undefined;
  readonly timeBudgetSeconds: number;
  /** How many runs each organization may still start (`ExecutionQuotaPort`). */
  readonly quota: ExecutionQuotaPort;
  readonly access?: AccessContextService;
  readonly audit?: BulkAuditWriter;
  readonly now?: () => Date;
}): SimulationRunNowService {
  const access = deps.access ?? accessContextService;
  const audit = deps.audit ?? auditWriter;
  const now = deps.now ?? (() => new Date());

  function readStartingInputs(scope: Scope) {
    const snapshots = deps.snapshots;
    if (snapshots === undefined)
      throw new InvariantViolationError(
        'Running a scenario now failed: no vault snapshot reader is configured',
      );
    const readVault = async () => {
      const versionId = await snapshots.currentVersionId(scope);
      if (versionId === undefined) return undefined;
      return {
        versionId,
        snapshot: await snapshots.readVaultSnapshot(scope, versionId),
      };
    };
    let vault: ReturnType<typeof readVault> | undefined;
    let starters: ReturnType<typeof listPreparedStarters> | undefined;
    let heldKeys: ReturnType<typeof listHeldKeySurfaces> | undefined;

    return {
      vault: () => (vault ??= readVault()),
      starters: () => (starters ??= listPreparedStarters(deps.database)),
      heldKeys: () => (heldKeys ??= listHeldKeySurfaces(deps.database, scope)),
    };
  }

  function scenarioRefusal(scenario: ScenarioToRun): RunNowRefusal | undefined {
    if (scenario.held_out) return { kind: 'held_out' };
    if (scenario.workflow_id !== null && scenario.workflow_version_id === null)
      return { kind: 'not_ready' };
    if (!scenario.starter_prepared) return { kind: 'starter_not_prepared' };
    return undefined;
  }

  async function quotaRefusal(
    executor: DatabaseExecutor,
    orgId: string,
    at: Date,
    needed = 1,
  ): Promise<Extract<RunNowRefusal, { kind: 'quota_exceeded' }> | undefined> {
    const { used, limit, resetsAt, bookingUrl } = await deps.quota.read(
      executor,
      orgId,
      at,
    );
    if (limit !== null && used + needed > limit) {
      return {
        kind: 'quota_exceeded',
        used,
        limit,
        ...(needed > 1 ? { needed } : {}),
        resetsAt,
        bookingUrl,
      };
    }
    return undefined;
  }

  /** The scenario and any active offered agent model named, or why it cannot run. */
  async function resolve(
    executor: DatabaseExecutor,
    scope: { orgId: string; workspaceId: string },
    input: RunNowInput,
  ) {
    const key = { ...scope, scenarioId: input.scenarioId };
    const scenario = await findScenarioToRun(executor, key);
    if (!scenario) return { kind: 'not_found' } as const;
    const refusal = scenarioRefusal(scenario);
    if (refusal !== undefined) return refusal;

    const agentModel = await findOfferedAgentModel(
      executor,
      input.agentModelId,
    );
    if (agentModel === undefined)
      return {
        kind: 'agent_model_not_offered',
        agentModelId: input.agentModelId,
      } as const;
    return { kind: 'ready', scenario, agentModel } as const;
  }

  /**
   * What the run starts from, read before any transaction as the schedule
   * reads it: the workspace's current vault version (which a scenario run
   * stamps), and the workflow's version in use with its key placement, or for
   * a scenario with no workflow its explicit `starter_mode` (`empty`,
   * `selected`, or `auto` picking from the product's languages).
   */
  async function startOf(
    inputs: ReturnType<typeof readStartingInputs>,
    mcpSetting: SimulationMcpSetting,
    scenario: ScenarioToRun,
  ): Promise<
    | Extract<
        RunNowRefusal,
        {
          kind:
            | 'starter_not_prepared'
            | 'product_missing'
            | 'vault_not_ready'
            | 'mcp_not_preinstallable';
        }
      >
    | {
        readonly kind: 'ready';
        readonly versionId: string;
        readonly start:
          | { readonly workflowVersionId: string }
          | { readonly starterRepositoryId?: string };
        readonly placement: SimulationKeyPlacement | null;
      }
  > {
    const vault = await inputs.vault();
    if (vault === undefined) return { kind: 'vault_not_ready' };
    const { versionId, snapshot } = vault;
    if (scenario.workflow_version_id === null) {
      let start: { readonly starterRepositoryId?: string };
      if (scenario.starter_mode === 'empty') {
        start = {};
      } else if (scenario.starter_mode === 'selected') {
        const prepared = await inputs.starters();
        const found = prepared.find(
          (s) => s.id === scenario.starter_repository_id,
        );
        if (found === undefined) return { kind: 'starter_not_prepared' };
        start = { starterRepositoryId: found.id };
      } else {
        const starter = starterForLanguages(
          await inputs.starters(),
          productLanguages(snapshot, scenario.product_key),
        );
        if (starter === undefined) return { kind: 'starter_not_prepared' };
        start = { starterRepositoryId: starter.id };
      }
      const placement =
        keyPlacementOf(
          snapshot,
          scenario.product_key,
          await inputs.heldKeys(),
        ) ?? null;
      if (mcpSetting === 'preinstalled') {
        const product = productOf(snapshot, scenario.product_key);
        if (!product) return { kind: 'product_missing' };
        const problem = mcpPreinstallProblemOf(product, placement !== null);
        if (problem) return { kind: 'mcp_not_preinstallable', problem };
      }
      return {
        kind: 'ready',
        versionId,
        start,
        placement,
      };
    }

    const placement = keyPlacementOf(
      snapshot,
      scenario.product_key,
      await inputs.heldKeys(),
    );
    if (placement === undefined) return { kind: 'product_missing' };
    if (mcpSetting === 'preinstalled') {
      const product = productOf(snapshot, scenario.product_key);
      if (!product) return { kind: 'product_missing' };
      const problem = mcpPreinstallProblemOf(product, placement !== null);
      if (problem) return { kind: 'mcp_not_preinstallable', problem };
    }
    return {
      kind: 'ready',
      versionId,
      start: { workflowVersionId: scenario.workflow_version_id },
      placement,
    };
  }

  type RunBatch = NonNullable<Awaited<ReturnType<typeof findRunBatch>>>;

  function replayedBatch(batch: RunBatch, hash: string, refusal: string) {
    if (batch.request_hash !== hash) throw new ConflictError(refusal);
    return simulationBulkRunResponseSchema.parse(batch.response_payload);
  }

  function replayBatch(batch: RunBatch, hash: string) {
    return bulkOutcome(
      replayedBatch(
        batch,
        hash,
        'This request key was already used for a different bulk run. Use a new key to run this selection.',
      ),
    );
  }

  /** A single launch's first answer, replayed from its stored runs. */
  function replaySingle(batch: RunBatch, hash: string): RunNowOutcome {
    const { runs } = replayedBatch(
      batch,
      hash,
      'This request key was already used for a different run. Use a new key to start this run.',
    );
    return { kind: 'launched', value: { runs } };
  }

  async function prepareBatch(
    scope: Scope,
    input: SimulationBulkRunRequest,
    starts: ReturnType<typeof readStartingInputs>,
  ) {
    await requireBulkSelection(deps.database, scope, input, false);
    const scenarios = await listBulkScenariosToRun(deps.database, scope, input);
    const hasModelOverride =
      input.agentModelIds !== undefined && input.agentModelIds.length > 0;
    const models = hasModelOverride
      ? []
      : await listBulkScenarioAgentModels(
          deps.database,
          scope,
          scenarios.map(({ scenario_id }) => scenario_id),
        );
    const linked = new Set(models.map(({ scenario_id }) => scenario_id));
    const prepared = new Map<
      string,
      {
        scenario: ScenarioToRun;
        started: Extract<
          Awaited<ReturnType<typeof startOf>>,
          { kind: 'ready' }
        >;
      }
    >();
    const skipped = new Map<string, string>();
    for (const scenario of scenarios) {
      const id = scenario.scenario_id;
      const refusal = scenarioRefusal(scenario);
      if (refusal !== undefined) {
        skipped.set(id, refusalMessage(refusal));
      } else if (!hasModelOverride && !linked.has(id)) {
        skipped.set(id, NO_RUNNABLE_MODELS);
      } else {
        // eslint-disable-next-line no-await-in-loop -- the vault and starter inputs are shared across the batch
        const started = await startOf(starts, input.mcpSetting, scenario);
        if (started.kind === 'ready') prepared.set(id, { scenario, started });
        else skipped.set(id, refusalMessage(started));
      }
    }
    return { prepared, skipped };
  }

  return {
    async preview(context, workspaceId, input) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const resolved = await resolve(deps.database, scope, input);
      if (resolved.kind !== 'ready') return resolved;
      const capped = await quotaRefusal(deps.database, scope.orgId, now());
      if (capped) return capped;
      // The launch's own checks, so a card never shows runs it would refuse.
      const started = await startOf(
        readStartingInputs(scope),
        input.mcpSetting,
        resolved.scenario,
      );
      if (started.kind !== 'ready') return started;
      return {
        kind: 'ready',
        ask: resolved.scenario.ask_text,
        agentModel: resolved.agentModel,
      };
    },

    async launchBulk(context, workspaceId, key, input) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const starts = readStartingInputs(scope);
      const hash = createHash('sha256')
        .update(
          JSON.stringify({
            workflowIds: input.workflowIds?.toSorted(),
            scenarioIds: input.scenarioIds?.toSorted(),
            agentModelIds: input.agentModelIds?.toSorted(),
            mcpSetting: input.mcpSetting,
          }),
        )
        .digest('hex');
      const previous = await findRunBatch(deps.database, scope, key);
      if (previous !== undefined) return replayBatch(previous, hash);

      const { prepared, skipped } = await prepareBatch(scope, input, starts);
      const at = now();
      const batchId = randomUUID();
      const result = await deps.database.transaction().execute(async (tx) => {
        const person = await access.requireOrganizationForMutation(
          tx,
          context.principal,
          scope.orgId,
        );
        if (!(await access.shareLiveWorkspace(tx, scope)))
          throw recordNotFound('workspace');
        await lockScenarioRunLaunches(tx, scope);
        const existing = await findRunBatch(tx, scope, key);
        if (existing !== undefined)
          return { outcome: replayBatch(existing, hash), wake: false };

        await requireBulkSelection(tx, scope, input, true);
        const current = await listBulkScenariosToRun(tx, scope, input);
        const currentOf = new Map(current.map((row) => [row.scenario_id, row]));
        const eligible = new Set<string>();
        for (const [id, entry] of prepared) {
          const scenario = currentOf.get(id);
          const refusal =
            scenario === undefined ||
            launchStateChanged(entry.scenario, scenario)
              ? { kind: 'changed' as const }
              : scenarioRefusal(scenario);
          if (refusal === undefined) eligible.add(id);
          else skipped.set(id, refusalMessage(refusal));
        }

        let models: {
          readonly scenario_id: string;
          readonly agent_model_id: string;
          readonly agent: string;
          readonly provider: string;
          readonly model: string;
        }[];
        if (
          input.agentModelIds !== undefined &&
          input.agentModelIds.length > 0
        ) {
          const overrideModels = await listOfferedAgentModelsByIds(
            tx,
            input.agentModelIds,
          );
          if (overrideModels.length !== input.agentModelIds.length)
            throw recordNotFound('agent model');
          models = [];
          for (const scenario_id of eligible) {
            for (const m of overrideModels) {
              models.push({
                scenario_id,
                agent_model_id: m.agent_model_id,
                agent: m.agent,
                provider: m.provider,
                model: m.model,
              });
            }
          }
        } else {
          models = await listBulkScenarioAgentModels(tx, scope, [...eligible]);
          const linked = new Set(models.map(({ scenario_id }) => scenario_id));
          for (const id of eligible) {
            if (!linked.has(id)) skipped.set(id, NO_RUNNABLE_MODELS);
          }
        }

        const requests = models.map((model): RunToLaunch => {
          const entry = prepared.get(model.scenario_id);
          if (entry === undefined)
            throw new InvariantViolationError(
              'A bulk run has no prepared scenario',
            );
          const { scenario, started } = entry;
          return {
            ...scope,
            ...started.start,
            agentModelId: model.agent_model_id,
            runKind: 'scenario',
            scenarioVersionId: scenario.scenario_version_id,
            brandVaultVersionId: started.versionId,
            mcpSetting: input.mcpSetting,
            keyPlacement: started.placement,
            batchId,
            timeBudgetSeconds: deps.timeBudgetSeconds,
            attribution: person.attribution,
            now: at,
          };
        });
        if (requests.length > 0) {
          const byokProviders = new Set(
            (
              await findLiveOrganizationProviderCredentialsByProviders(
                tx,
                scope.orgId,
                models.map((m) => m.provider),
              )
            ).map((row) => row.provider),
          );
          const platformRunCount = models.filter(
            (m) => !byokProviders.has(m.provider),
          ).length;
          if (platformRunCount > 0) {
            await lockOrganizationExecutionQuota(tx, scope.orgId);
            const capped = await quotaRefusal(
              tx,
              scope.orgId,
              at,
              platformRunCount,
            );
            if (capped) return { outcome: capped, wake: false };
          }
        }
        const modelAt = (index: number) => {
          const model = models[index];
          if (model === undefined)
            throw new InvariantViolationError('A bulk run has no agent model');
          return model;
        };
        const launched = await launchRuns(
          tx,
          audit,
          requests,
          (index, error) => {
            const model = modelAt(index);
            const refusal =
              error instanceof StarterNotPreparedError
                ? { kind: 'starter_not_prepared' as const }
                : {
                    kind: 'agent_model_not_offered' as const,
                    agentModelId: error.agentModelId,
                  };
            skipped.set(model.scenario_id, refusalMessage(refusal));
          },
        );
        await recordRunsLaunched(tx, {
          orgId: scope.orgId,
          runIds: launched.map(({ runId }) => runId),
        });
        const runs = launched.map(({ runId, inputIndex }) => {
          const model = modelAt(inputIndex);
          skipped.delete(model.scenario_id);
          return {
            id: runId,
            agentModelId: model.agent_model_id,
            agent: model.agent,
            model: model.model,
          };
        });
        const value: SimulationBulkRunResponse = {
          ...(runs.length > 0 ? { batchId } : {}),
          runs,
          skipped: [...skipped].map(([scenarioId, reason]) => ({
            scenarioId,
            reason,
          })),
        };
        await storeRunBatch(tx, scope, key, hash, value);
        return { outcome: bulkOutcome(value), wake: runs.length > 0 };
      });
      if (result.wake) await deps.wakeRunner?.();
      return result.outcome;
    },

    async launch(context, workspaceId, input, idempotency) {
      const scope = await access.requireWorkspace(
        deps.database,
        context,
        workspaceId,
      );
      const hash = singleLaunchHash(input);
      if (idempotency !== undefined) {
        const previous = await findRunBatch(
          deps.database,
          scope,
          idempotency.key,
        );
        if (previous !== undefined) return replaySingle(previous, hash);
      }
      const resolved = await resolve(deps.database, scope, input);
      if (resolved.kind !== 'ready') return resolved;
      const { scenario, agentModel } = resolved;

      const started = await startOf(
        readStartingInputs(scope),
        input.mcpSetting,
        scenario,
      );
      if (started.kind !== 'ready') return started;
      const { versionId, start, placement } = started;

      try {
        const outcome = await deps.database
          .transaction()
          .execute(async (tx) => {
            const person = await access.requireOrganizationForMutation(
              tx,
              context.principal,
              scope.orgId,
            );
            const workspace = await access.shareLiveWorkspace(tx, scope);
            if (!workspace)
              throw new InvariantViolationError(
                `Running a scenario now failed: workspace ${scope.workspaceId} was resolved but is gone`,
              );
            if (idempotency !== undefined) {
              // Serializes launches with the same key, as bulk runs do.
              await lockScenarioRunLaunches(tx, scope);
              const existing = await findRunBatch(tx, scope, idempotency.key);
              if (existing !== undefined) return replaySingle(existing, hash);
            }
            // Read again under the lock, as the schedule does: a scenario
            // deleted, held out or changed since the first read is not run.
            const locked = await resolve(tx, scope, input);
            if (locked.kind !== 'ready') return locked;
            // Its product too: an edit can move a scenario with no workflow to
            // another product without a new version, and the run's MCP servers
            // were checked against the product read first.
            if (launchStateChanged(scenario, locked.scenario))
              return { kind: 'changed' } as const;
            const at = now();
            const byokRows =
              await findLiveOrganizationProviderCredentialsByProviders(
                tx,
                workspace.org_id,
                [agentModel.provider],
              );
            if (byokRows.length === 0) {
              await lockOrganizationExecutionQuota(tx, workspace.org_id);
              const capped = await quotaRefusal(tx, workspace.org_id, at);
              if (capped) return capped;
            }
            const { runId } = await launchRun(tx, audit, {
              orgId: workspace.org_id,
              workspaceId: workspace.id,
              agentModelId: agentModel.agent_model_id,
              runKind: 'scenario',
              ...start,
              scenarioVersionId: scenario.scenario_version_id,
              brandVaultVersionId: versionId,
              mcpSetting: input.mcpSetting,
              keyPlacement: placement,
              timeBudgetSeconds: deps.timeBudgetSeconds,
              attribution: person.attribution,
              now: at,
            });
            await recordRunsLaunched(tx, {
              orgId: workspace.org_id,
              runIds: [runId],
            });
            const run = {
              id: runId,
              agentModelId: agentModel.agent_model_id,
              agent: agentModel.agent,
              model: agentModel.model,
            };
            if (idempotency !== undefined)
              await storeRunBatch(tx, scope, idempotency.key, hash, {
                runs: [run],
                skipped: [],
              });
            return { kind: 'launched' as const, value: { runs: [run] } };
          });
        if (outcome.kind === 'launched') await deps.wakeRunner?.();
        return outcome;
      } catch (error: unknown) {
        // Retired or unprepared between the read and the launch: nothing was
        // written, and the person is told why.
        if (error instanceof AgentModelNotSelectableError)
          return {
            kind: 'agent_model_not_offered',
            agentModelId: error.agentModelId,
          };
        if (error instanceof StarterNotPreparedError)
          return { kind: 'starter_not_prepared' };
        throw error;
      }
    },
  };
}
