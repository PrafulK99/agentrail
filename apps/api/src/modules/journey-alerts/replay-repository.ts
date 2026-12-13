import {
  sql,
  type DatabaseExecutor,
  type Json,
  type JourneyAlertReplayState,
} from '@agentrail/db';

import { DEFAULT_SAMPLES } from '../simulations/prompt-schedule-policy.js';
import { versionInUseOf } from '../workflows/repository.js';
import {
  normalizeSimulationAgentName,
  type WorkspaceScope,
} from './repository.js';

/**
 * The replay's reads and writes: what a job stop's replay launches with, the stop a judged run
 * belongs to, and the judged runs' rows. Every read carries both predicates.
 */

/**
 * Each listed job's version in use (`versionInUseOf`), with the vault version
 * and product its runs take a key from. The workflow must be live and unpaused.
 */
export function listJobVersionsInUse(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly workflowIds: readonly string[] },
) {
  return executor
    .selectFrom('workflows')
    .innerJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'workflows')
          .select(['in_use.id', 'in_use.brand_vault_version_id'])
          .as('version'),
      (join) => join.onTrue(),
    )
    .select([
      'workflows.id as workflow_id',
      'version.id',
      'version.brand_vault_version_id',
      'workflows.product_key',
    ])
    .where('workflows.org_id', '=', input.orgId)
    .where('workflows.workspace_id', '=', input.workspaceId)
    .where('workflows.id', 'in', input.workflowIds)
    .where('workflows.deleted_at', 'is', null)
    .where('workflows.paused_at', 'is', null)
    .execute();
}

/**
 * The listed jobs' scenarios, each with its latest version (the ask a run
 * launched now takes): undeleted, unpaused and not held out, as the schedule reads
 * them, in creation order within each job.
 */
export function listJobScenarios(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly workflowIds: readonly string[] },
) {
  return executor
    .selectFrom('scenarios')
    .innerJoinLateral(
      (eb) =>
        eb
          .selectFrom('scenario_versions')
          .select('scenario_versions.id')
          .whereRef('scenario_versions.org_id', '=', 'scenarios.org_id')
          .whereRef(
            'scenario_versions.workspace_id',
            '=',
            'scenarios.workspace_id',
          )
          .whereRef('scenario_versions.scenario_id', '=', 'scenarios.id')
          .orderBy('scenario_versions.version', 'desc')
          .limit(1)
          .as('latest'),
      (join) => join.onTrue(),
    )
    .select([
      'scenarios.id',
      'scenarios.workflow_id',
      'latest.id as scenario_version_id',
    ])
    .where('scenarios.org_id', '=', input.orgId)
    .where('scenarios.workspace_id', '=', input.workspaceId)
    .where('scenarios.workflow_id', 'in', input.workflowIds)
    .where('scenarios.deleted_at', 'is', null)
    .where('scenarios.paused_at', 'is', null)
    .where('scenarios.held_out', '=', false)
    .orderBy('scenarios.created_at')
    .orderBy('scenarios.id')
    .execute();
}

/** The workspace's runs per agent; the default when it never saved its settings. */
export async function findRunsPerAgent(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<number> {
  const row = await executor
    .selectFrom('simulation_settings')
    .select('samples')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.samples ?? DEFAULT_SAMPLES;
}

/**
 * The selectable agent models whose agent is shown under one of the
 * journeys' agent names (as the replay decision matched it, lower-cased
 * here) with the model that journey recorded. The catalogue is platform
 * data with no tenant (catalogue-repository.ts).
 */
export async function listReplayAgentModels(
  executor: DatabaseExecutor,
  input: {
    readonly pairs: readonly {
      readonly agent: string;
      readonly model: string;
    }[];
  },
) {
  if (input.pairs.length === 0) return [];
  const models = [...new Set(input.pairs.map((pair) => pair.model))];
  const wanted = new Set(
    input.pairs.map((pair) =>
      JSON.stringify([normalizeSimulationAgentName(pair.agent), pair.model]),
    ),
  );
  const rows = await executor
    .selectFrom('simulation_agent_models as model')
    .innerJoin('simulation_agents as agent', 'agent.id', 'model.agent_id')
    .select(['model.id', 'agent.name', 'agent.display_name', 'model.model'])
    .where('model.model', 'in', models)
    .where('agent.deleted_at', 'is', null)
    .where('model.deleted_at', 'is', null)
    // The do-nothing agent runs only gates and baselines, never a scenario.
    .where('model.provider', '<>', 'none')
    .orderBy('agent.created_at')
    .orderBy('model.id')
    .execute();
  const matched: { id: string; agent: string; model: string }[] = [];
  for (const row of rows) {
    for (const candidate of [row.name, row.display_name]) {
      const normalized = normalizeSimulationAgentName(candidate);
      if (wanted.has(JSON.stringify([normalized, row.model]))) {
        matched.push({ id: row.id, agent: normalized, model: row.model });
        break;
      }
    }
  }
  return matched;
}

/**
 * Holds a job stop whose replay is still undecided until the transaction
 * ends; undefined once a replay is stored on it, so a retried launch writes
 * nothing again.
 */
export function lockUnlaunchedStop(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly stopId: string },
) {
  return executor
    .selectFrom('journey_alert_stops')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('kind', '=', 'job')
    .where('replay_state', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

/** Stores the launched runs on the stop, and the replay as running. */
export async function recordReplayLaunched(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly stopId: string;
    readonly runIds: readonly string[];
  },
): Promise<void> {
  await executor
    .updateTable('journey_alert_stops')
    .set({ replay_state: 'running', replay_run_ids: [...input.runIds] })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('replay_state', 'is', null)
    .execute();
}

/** The stop whose replay launched this run, if one did. */
export function findStopHoldingRun(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly runId: string },
) {
  return executor
    .selectFrom('journey_alert_stops')
    .select([
      'id',
      'stop_key',
      'replay_state',
      'replay_run_ids',
      'slack_channel_id',
      'slack_ts',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where(sql<boolean>`${input.runId}::uuid = any(replay_run_ids)`)
    .executeTakeFirst();
}

/**
 * Each replay run with its agent's name, its workflow version's content,
 * whether a judging pass of it has ended, and its outcome as judged now.
 */
export function listReplayRuns(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly runIds: readonly string[] },
) {
  return executor
    .selectFrom('simulation_runs as run')
    .innerJoin('simulation_agents as agent', 'agent.id', 'run.agent_id')
    .leftJoin('workflow_versions as version', (join) =>
      join
        .onRef('version.org_id', '=', 'run.org_id')
        .onRef('version.workspace_id', '=', 'run.workspace_id')
        .onRef('version.id', '=', 'run.workflow_version_id'),
    )
    .select([
      'run.id',
      'agent.display_name as agent',
      'version.content',
      sql<boolean>`exists (
        select 1 from simulation_judging_passes pass
        where pass.org_id = run.org_id and pass.workspace_id = run.workspace_id
          and pass.run_id = run.id and pass.ended_at is not null)`.as('judged'),
    ])
    .where('run.org_id', '=', input.orgId)
    .where('run.workspace_id', '=', input.workspaceId)
    .where('run.id', 'in', input.runIds)
    .execute();
}

/**
 * The replay runs' current judged rows the explanation reads: the outcome,
 * which steps each reached, the failure kind at each failed step, and the
 * line of the agent's final message it claimed its outcome with.
 */
export function listReplayJudgments(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly runIds: readonly string[] },
) {
  return executor
    .selectFrom('simulation_data_points')
    .select([
      'run_id',
      'kind',
      'outcome',
      'flag',
      'subject_step_key',
      'subject_step_seq',
      'failure_kind',
      'evidence_text',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', 'in', input.runIds)
    .where('is_current', '=', true)
    .where('kind', 'in', [
      'outcome',
      'step_reached',
      'failure_kind',
      'claimed_outcome',
    ])
    .orderBy('run_id')
    .orderBy('subject_step_seq')
    .orderBy('id')
    .execute();
}

/**
 * Stores the explanation and the finished state on a stop whose replay is
 * still running; false when another judged event finished it first.
 */
export async function recordReplayExplained(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly stopId: string;
    readonly state: Extract<
      JourneyAlertReplayState,
      'explained' | 'not_reproduced'
    >;
    readonly explanation: Json;
  },
): Promise<boolean> {
  const row = await executor
    .updateTable('journey_alert_stops')
    .set({
      replay_state: input.state,
      replay_explanation: input.explanation,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('replay_state', '=', 'running')
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** A stop's finished replay and the Slack thread its first alert started. */
export function findFinishedReplay(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly stopId: string },
) {
  return executor
    .selectFrom('journey_alert_stops')
    .select([
      'stop_key',
      'replay_run_ids',
      'replay_explanation',
      'slack_channel_id',
      'slack_ts',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.stopId)
    .where('replay_state', 'in', ['explained', 'not_reproduced'])
    .executeTakeFirst();
}
