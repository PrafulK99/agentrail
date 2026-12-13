import type {
  SimulationGateRun,
  SimulationKeyPlacement,
  SimulationMcpSetting,
  SimulationRunKind,
  SimulationTestSide,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import type {
  AuditAttribution,
  BulkAuditWriter,
} from '../../audit/audit-writer.js';
import { InvariantViolationError } from '../../errors/index.js';
import { findLiveOrganizationProviderCredentialsByProviders } from '../provider-credentials/index.js';
import { findSelectableAgentModel } from './catalogue-repository.js';
import {
  copyScenarioTagsToRuns,
  findScenarioVersionForLaunch,
  findWorkflowVersionStarter,
  insertRuns,
  type RunInsert,
} from './run-repository.js';
import { resolveStartingCode } from './starting-code.js';

const SIMULATION_RUN_LAUNCHED = 'simulation.run_launched';
const SIMULATION_RUN_RESOURCE = 'simulation_run';
/**
 * Runs written per statement: a run is ~35 bind parameters, so 500 stays well
 * under PostgreSQL's 65,535.
 */
const LAUNCH_SLICE = 500;

/**
 * A launch naming an agent model the catalogue no longer offers: its agent or
 * the model was retired after the caller read the list.
 */
export class AgentModelNotSelectableError extends Error {
  override readonly name = 'AgentModelNotSelectableError';

  constructor(readonly agentModelId: string) {
    super(`Launching a run failed: agent model ${agentModelId} is not offered`);
  }
}

/**
 * A launch whose starter has no prepared image yet: still building, or its
 * build failed. The run could not start from the same code on every attempt,
 * so it is not written; the caller tries again later.
 */
export class StarterNotPreparedError extends Error {
  override readonly name = 'StarterNotPreparedError';

  /** `starter` names it: "workflow version <id>'s starter", "starter <id>". */
  constructor(
    starter: string,
    readonly preparing: boolean,
  ) {
    super(`Launching a run failed: ${starter} has no prepared image`);
  }
}

export interface RunToLaunch {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly agentModelId: string;
  readonly runKind: SimulationRunKind;
  /** Set exactly on a gate run. */
  readonly gateRun?: SimulationGateRun;
  /** Required on a gate run, absent on a baseline run. */
  readonly workflowVersionId?: string;
  /**
   * The starter a scenario run with no workflow version starts from, picked
   * by the schedule from the product's languages; a run with a
   * workflow version starts from that version's starter instead.
   */
  readonly starterRepositoryId?: string;
  /** Set exactly on a scenario run; the ask and cohort come from it. */
  readonly scenarioVersionId?: string;
  /** Absent exactly on a baseline run. */
  readonly brandVaultVersionId?: string;
  readonly mcpSetting: SimulationMcpSetting;
  /**
   * Read from the vault snapshot by the caller, before its transaction, with
   * the helper generation also calls; null when the run is given no key.
   */
  readonly keyPlacement: SimulationKeyPlacement | null;
  /** The ask of a gate or baseline run; a scenario run's is its version's. */
  readonly ask?: string;
  readonly timeBudgetSeconds: number;
  /** Optional batch identifier grouping runs launched together. */
  readonly batchId?: string | null;
  /**
   * Set on a scenario run a test launched, with the side whose proxy rules
   * it runs under.
   */
  readonly test?: { readonly id: string; readonly side: SimulationTestSide };
  readonly attribution: AuditAttribution;
  readonly now: Date;
}

/**
 * Launching one run: the one function every launcher calls
 * -- the gates, the schedule and the baseline -- so every run is frozen and
 * audited the same way.
 *
 * **Freezing is what makes a run readable years later.** The agent, its image
 * digest, the model, the starter's prepared image and its commit are copied
 * onto the row, and the rest -- the starting state, browser setup, overlay,
 * seeds and state reads -- come through the immutable workflow version the
 * run links to. The cohort an Admin can still edit (product, kind, topic, competitor,
 * tags) is copied from the scenario as it stands now.
 *
 * Launching is an action in a workspace, so each run is audited. The
 * transitions that follow -- claimed, ended, requeued -- are the domain
 * record itself, in `simulation_executions` and `simulation_stages`.
 */
export async function launchRun(
  transaction: DatabaseExecutor,
  audit: BulkAuditWriter,
  input: RunToLaunch,
): Promise<{ readonly runId: string }> {
  const [launched] = await launchRuns(transaction, audit, [input]);
  if (launched === undefined)
    throw new InvariantViolationError('Launching wrote no run');
  return { runId: launched.runId };
}

/**
 * Launching many runs at once, in order, as `launchRun` launches one: each
 * distinct agent model, scenario version, workflow version and starter is
 * read once, then the runs, their tags and their audit facts are each one
 * statement (performance.md). Reads stay one after another on the
 * transaction's connection.
 */
export async function launchRuns(
  transaction: DatabaseExecutor,
  audit: BulkAuditWriter,
  inputs: readonly RunToLaunch[],
  onUnavailable?: (
    index: number,
    error: AgentModelNotSelectableError | StarterNotPreparedError,
  ) => void,
): Promise<readonly { readonly runId: string; readonly inputIndex: number }[]> {
  if (inputs.length === 0) return [];
  const once = <T>(
    cache: Map<string, Promise<T>>,
    key: string,
    read: () => Promise<T>,
  ) => {
    const known = cache.get(key);
    if (known !== undefined) return known;
    const reading = read();
    cache.set(key, reading);
    return reading;
  };
  const agentModels = new Map<
    string,
    ReturnType<typeof findSelectableAgentModel>
  >();
  const scenarios = new Map<
    string,
    ReturnType<typeof findScenarioVersionForLaunch>
  >();
  const starters = new Map<
    string,
    ReturnType<typeof findWorkflowVersionStarter>
  >();
  const codes = new Map<string, ReturnType<typeof resolveStartingCode>>();
  const byokByOrgProvider = new Map<string, Promise<string | null>>();

  async function resolveByokCredentialId(
    orgId: string,
    provider: string,
  ): Promise<string | null> {
    if (provider === 'none') return null;
    return once(byokByOrgProvider, `${orgId}:${provider}`, async () => {
      const rows = await findLiveOrganizationProviderCredentialsByProviders(
        transaction,
        orgId,
        [provider],
      );
      return rows[0]?.id ?? null;
    });
  }

  const prepared: { row: RunInsert; input: RunToLaunch; index: number }[] = [];
  for (const [index, input] of inputs.entries()) {
    try {
      // eslint-disable-next-line no-await-in-loop -- one transaction connection; each distinct row is read once
      prepared.push({ row: await prepareRun(input), input, index });
    } catch (error: unknown) {
      if (
        onUnavailable === undefined ||
        !(
          error instanceof AgentModelNotSelectableError ||
          error instanceof StarterNotPreparedError
        )
      )
        throw error;
      onUnavailable(index, error);
    }
  }

  async function prepareRun(input: RunToLaunch): Promise<RunInsert> {
    const scope = { orgId: input.orgId, workspaceId: input.workspaceId };
    const agentModel = await once(agentModels, input.agentModelId, () =>
      findSelectableAgentModel(transaction, input.agentModelId),
    );
    if (!agentModel) throw new AgentModelNotSelectableError(input.agentModelId);

    const scenarioVersionId = input.scenarioVersionId;
    const scenario =
      scenarioVersionId === undefined
        ? undefined
        : await once(
            scenarios,
            `${input.workspaceId}:${scenarioVersionId}`,
            () =>
              findScenarioVersionForLaunch(transaction, {
                ...scope,
                scenarioVersionId,
              }),
          );
    if (scenarioVersionId !== undefined && !scenario) {
      throw new InvariantViolationError(
        `Launching a run failed: scenario version ${scenarioVersionId} is not in workspace ${input.workspaceId}`,
      );
    }

    const workflowVersionId = input.workflowVersionId;
    const starter =
      workflowVersionId === undefined
        ? undefined
        : await once(
            starters,
            `${input.workspaceId}:${workflowVersionId}`,
            () =>
              findWorkflowVersionStarter(transaction, {
                ...scope,
                workflowVersionId,
              }),
          );
    if (workflowVersionId !== undefined && !starter) {
      throw new InvariantViolationError(
        `Launching a run failed: workflow version ${workflowVersionId} is not in workspace ${input.workspaceId}`,
      );
    }
    const starterId =
      starter?.starter_repository_id ?? input.starterRepositoryId ?? null;
    const code = await once(codes, String(starterId), () =>
      resolveStartingCode(transaction, starterId),
    );
    if (code.kind === 'repository_not_found') {
      throw new InvariantViolationError(
        workflowVersionId === undefined
          ? `Launching a run failed: starter ${String(input.starterRepositoryId)} does not exist`
          : `Launching a run failed: workflow version ${workflowVersionId} names a starter that does not exist`,
      );
    }
    if (code.kind === 'repository_not_ready') {
      throw new StarterNotPreparedError(
        workflowVersionId === undefined
          ? `starter ${String(input.starterRepositoryId)}`
          : `workflow version ${workflowVersionId}'s starter`,
        code.preparing,
      );
    }

    const promptText = scenario?.ask_text ?? input.ask;
    if (promptText === undefined) {
      throw new InvariantViolationError(
        `Launching a ${input.runKind} run failed: it was given no ask`,
      );
    }
    const byokCredentialId =
      input.runKind === 'baseline'
        ? null
        : await resolveByokCredentialId(input.orgId, agentModel.provider);
    return {
      ...scope,
      createdBy: null,
      promptText,
      agentId: agentModel.agent_id,
      agentName: agentModel.agent_name,
      agentImageDigest: agentModel.agent_image_digest,
      agentModelId: agentModel.id,
      provider: agentModel.provider,
      model: agentModel.model,
      code: code.code,
      timeBudgetSeconds: input.timeBudgetSeconds,
      runKind: input.runKind,
      gateRun: input.gateRun ?? null,
      scenarioVersionId: scenarioVersionId ?? null,
      workflowVersionId: workflowVersionId ?? null,
      brandVaultVersionId: input.brandVaultVersionId ?? null,
      productKey: scenario?.product_key ?? starter?.product_key ?? null,
      scenarioKind: scenario?.kind ?? null,
      topicId: scenario?.topic_id ?? null,
      namedAlternative: scenario?.competitor_key ?? null,
      mcpSetting: input.mcpSetting,
      keyPlacement: input.keyPlacement,
      batchId: input.batchId ?? null,
      targetSurface: starter?.surface ?? scenario?.surface ?? null,
      usesByok: byokCredentialId !== null,
      byokProviderCredentialId: byokCredentialId,
      test: input.test ?? null,
      now: input.now,
    };
  }

  // Statement-sized slices, in launch order, so a large launch stays under
  // PostgreSQL's bind-parameter limit.
  const launched: { runId: string; inputIndex: number }[] = [];
  for (let from = 0; from < prepared.length; from += LAUNCH_SLICE) {
    const slice = prepared.slice(from, from + LAUNCH_SLICE);
    // eslint-disable-next-line no-await-in-loop -- one transaction connection, in launch order
    const runs = await writeSlice(
      slice.map(({ row }) => row),
      slice.map(({ input }) => input),
    );
    for (const [index, run] of runs.entries()) {
      const entry = slice[index];
      if (entry === undefined)
        throw new InvariantViolationError(
          'A launch returned an unexpected run',
        );
      launched.push({ runId: run.id, inputIndex: entry.index });
    }
  }
  return launched;

  async function writeSlice(
    sliceRows: readonly RunInsert[],
    sliceInputs: readonly RunToLaunch[],
  ) {
    const runs = await insertRuns(transaction, sliceRows);
    if (runs.length !== sliceInputs.length)
      throw new InvariantViolationError(
        `Launching wrote ${String(runs.length)} runs of ${String(sliceInputs.length)}`,
      );
    await copyScenarioTagsToRuns(
      transaction,
      runs.map((run) => ({
        orgId: run.org_id,
        workspaceId: run.workspace_id,
        runId: run.id,
      })),
    );
    await audit.appendMany(
      transaction,
      runs.map((run, index) => {
        const input = sliceInputs[index] as RunToLaunch;
        return {
          orgId: input.orgId,
          attribution: input.attribution,
          action: SIMULATION_RUN_LAUNCHED,
          resourceType: SIMULATION_RUN_RESOURCE,
          resourceId: run.id,
          metadata: {
            workspaceId: input.workspaceId,
            runKind: input.runKind,
            agent: run.agent_name,
            model: run.model,
            provider: run.provider,
            imageDigest: run.agent_image_digest,
            repositoryUrl: run.repository_url,
            repositoryRevision: run.repository_revision,
            repositoryCommit: run.repository_commit,
            preparedImageDigest: run.prepared_image_digest,
          },
          correlationId: run.id,
        };
      }),
    );
    return runs;
  }
}
