import type {
  BulkSelection,
  ScenarioStarterMode,
  SimulationBulkRunResponse,
  SimulationSurface,
} from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { DEFAULT_SAMPLES } from './prompt-schedule-policy.js';
import {
  PAGE_SIZE,
  readInPages,
  versionInUseOf,
} from '../workflows/repository.js';

/**
 * Running one scenario now: its reads. Every one filters by the workspace the
 * caller resolved, organization and workspace both.
 */

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** One scenario as a run launched now reads it; undefined when there is none to run. */
export interface ScenarioToRun {
  readonly scenario_id: string;
  /** The scenario's latest version: the ask a run launched now takes. */
  readonly scenario_version_id: string;
  /** That version's ask, which names the scenario on a run-now card. */
  readonly ask_text: string;
  readonly product_key: string;
  /** Null for a scenario with no workflow (a topic's, a head-to-head's). */
  readonly workflow_id: string | null;
  /** Its workflow's version in use; null when it has none, or no workflow. */
  readonly workflow_version_id: string | null;
  /** Standalone scenario's optional surface tag; null for workflow scenarios. */
  readonly scenario_surface: SimulationSurface | null;
  /** Starter repository resolution mode for standalone scenarios. */
  readonly starter_mode: ScenarioStarterMode;
  /** Explicit starter repository ID when `starter_mode === 'selected'`. */
  readonly starter_repository_id: string | null;
  /** False when that version's starter has no prepared image yet. */
  readonly starter_prepared: boolean;
  /** The workspace's samples: how many runs each agent model gets. */
  readonly samples: number;
  /** Held out of scheduling for the judging benchmark. */
  readonly held_out: boolean;
}

/**
 * The scenario, when it can be run at all: not deleted, its workflow (when it
 * has one) not deleted. Being held out and the workflow's readiness are
 * returned rather than filtered, so the caller can say why it refuses.
 */
function scenariosToRun(executor: DatabaseExecutor, scope: Scope) {
  return (
    executor
      .selectFrom('scenarios')
      .leftJoin('workflows', (join) =>
        join
          .onRef('workflows.org_id', '=', 'scenarios.org_id')
          .onRef('workflows.workspace_id', '=', 'scenarios.workspace_id')
          .onRef('workflows.id', '=', 'scenarios.workflow_id')
          .on('workflows.deleted_at', 'is', null),
      )
      .leftJoinLateral(
        (eb) =>
          versionInUseOf(eb, 'workflows')
            .select(['in_use.id', 'in_use.starter_repository_id'])
            .as('in_use'),
        (join) => join.onTrue(),
      )
      .leftJoin(
        'simulation_starter_repositories as starter',
        'starter.id',
        'in_use.starter_repository_id',
      )
      .leftJoin(
        'simulation_starter_repositories as scenario_starter',
        'scenario_starter.id',
        'scenarios.starter_repository_id',
      )
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('scenario_versions')
            .select(['scenario_versions.id', 'scenario_versions.ask_text'])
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
      .leftJoin('simulation_settings as settings', (join) =>
        join
          .onRef('settings.org_id', '=', 'scenarios.org_id')
          .onRef('settings.workspace_id', '=', 'scenarios.workspace_id'),
      )
      .select([
        'scenarios.id as scenario_id',
        'latest.id as scenario_version_id',
        'latest.ask_text',
        'scenarios.product_key',
        'scenarios.held_out',
        'scenarios.surface as scenario_surface',
        'scenarios.starter_mode',
        'scenarios.starter_repository_id',
        'workflows.id as workflow_id',
        'in_use.id as workflow_version_id',
        sql<boolean>`(
          case
            when workflows.id is not null then
              in_use.starter_repository_id is null or starter.prepared_image_digest is not null
            when scenarios.starter_mode = 'selected' then
              scenario_starter.prepared_image_digest is not null
            else true
          end
        )`.as('starter_prepared'),
        sql<number>`coalesce(settings.samples, ${DEFAULT_SAMPLES}::integer)`.as(
          'samples',
        ),
      ])
      .where('scenarios.org_id', '=', scope.orgId)
      .where('scenarios.workspace_id', '=', scope.workspaceId)
      .where('scenarios.deleted_at', 'is', null)
      // A scenario whose workflow was deleted has nothing to run against.
      .where((eb) =>
        eb.or([
          eb('scenarios.workflow_id', 'is', null),
          eb('workflows.id', 'is not', null),
        ]),
      )
  );
}

export function findScenarioToRun(
  executor: DatabaseExecutor,
  scope: Scope & { readonly scenarioId: string },
): Promise<ScenarioToRun | undefined> {
  return scenariosToRun(executor, scope)
    .where('scenarios.id', '=', scope.scenarioId)
    .executeTakeFirst();
}

export function listBulkScenariosToRun(
  executor: DatabaseExecutor,
  scope: Scope,
  selection: BulkSelection,
) {
  return readInPages(
    (after) => {
      let query = scenariosToRun(executor, scope);
      if (selection.workflowIds !== undefined)
        query = query
          .where('scenarios.workflow_id', 'in', selection.workflowIds)
          .where('scenarios.held_out', '=', false);
      else if (selection.scenarioIds !== undefined)
        query = query.where('scenarios.id', 'in', selection.scenarioIds);
      else return Promise.resolve([]);
      if (after !== undefined) query = query.where('scenarios.id', '>', after);
      return query.orderBy('scenarios.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.scenario_id,
  );
}

/** An agent model a scenario runs on, named as the run list names it. */
export interface ScenarioAgentModel {
  readonly agent_model_id: string;
  readonly agent: string;
  readonly provider: string;
  readonly model: string;
}

/**
 * The agent models the scenario runs on that can still be launched: not
 * retired, and never the do-nothing agent, which runs only gates and
 * baselines.
 */
export function listScenarioAgentModels(
  executor: DatabaseExecutor,
  scope: Scope & { readonly scenarioId: string },
): Promise<ScenarioAgentModel[]> {
  return listBulkScenarioAgentModels(executor, scope, [scope.scenarioId]).then(
    (rows) =>
      rows.map(({ agent_model_id, agent, provider, model }) => ({
        agent_model_id,
        agent,
        provider,
        model,
      })),
  );
}

export function listBulkScenarioAgentModels(
  executor: DatabaseExecutor,
  scope: Scope,
  scenarioIds: readonly string[],
) {
  if (scenarioIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('scenario_agent_models as narrowed')
    .innerJoin(
      'simulation_agent_models',
      'simulation_agent_models.id',
      'narrowed.agent_model_id',
    )
    .innerJoin(
      'simulation_agents',
      'simulation_agents.id',
      'simulation_agent_models.agent_id',
    )
    .select([
      'narrowed.scenario_id',
      'narrowed.agent_model_id',
      'simulation_agents.name as agent',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
    ])
    .where('narrowed.org_id', '=', scope.orgId)
    .where('narrowed.workspace_id', '=', scope.workspaceId)
    .where(sql<boolean>`narrowed.scenario_id = any(${scenarioIds}::uuid[])`)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .where('simulation_agents.deleted_at', 'is', null)
    .where('simulation_agent_models.provider', '<>', 'none')
    .orderBy('narrowed.scenario_id')
    .orderBy('simulation_agents.name')
    .orderBy('simulation_agent_models.model')
    .orderBy('narrowed.agent_model_id')
    .execute();
}

/** Any active offered agent/model pair from the catalogue (excluding do-nothing). */
export function findOfferedAgentModel(
  executor: DatabaseExecutor,
  agentModelId: string,
): Promise<ScenarioAgentModel | undefined> {
  return executor
    .selectFrom('simulation_agent_models')
    .innerJoin(
      'simulation_agents',
      'simulation_agents.id',
      'simulation_agent_models.agent_id',
    )
    .select([
      'simulation_agent_models.id as agent_model_id',
      'simulation_agents.name as agent',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
    ])
    .where('simulation_agent_models.id', '=', agentModelId)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .where('simulation_agents.deleted_at', 'is', null)
    .where('simulation_agent_models.provider', '<>', 'none')
    .executeTakeFirst();
}

/** Active offered agent/model pairs for an explicit override list. */
export function listOfferedAgentModelsByIds(
  executor: DatabaseExecutor,
  ids: readonly string[],
): Promise<ScenarioAgentModel[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('simulation_agent_models')
    .innerJoin(
      'simulation_agents',
      'simulation_agents.id',
      'simulation_agent_models.agent_id',
    )
    .select([
      'simulation_agent_models.id as agent_model_id',
      'simulation_agents.name as agent',
      'simulation_agent_models.provider',
      'simulation_agent_models.model',
    ])
    .where('simulation_agent_models.id', 'in', ids)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .where('simulation_agents.deleted_at', 'is', null)
    .where('simulation_agent_models.provider', '<>', 'none')
    .orderBy('simulation_agents.name')
    .orderBy('simulation_agent_models.model')
    .orderBy('simulation_agent_models.id')
    .execute();
}

export function findRunBatch(db: DatabaseExecutor, scope: Scope, key: string) {
  return db
    .selectFrom('simulation_run_batches')
    .select(['request_hash', 'response_payload'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('idempotency_key', '=', key)
    .executeTakeFirst();
}

export async function storeRunBatch(
  db: DatabaseExecutor,
  scope: Scope,
  key: string,
  hash: string,
  result: SimulationBulkRunResponse,
) {
  await db
    .insertInto('simulation_run_batches')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      idempotency_key: key,
      request_hash: hash,
      response_payload: result,
    })
    .execute();
}
