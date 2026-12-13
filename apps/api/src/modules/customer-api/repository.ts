import type {
  SimulationJudgingStatus,
  SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseExecutor, SimulationRunEnding } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { RunStatusColumns } from '../simulations/run-status.js';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** The key's workspace as the Customer API names it. */
export function findWorkspace(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('workspaces')
    .select(['id', 'name', 'website_url'])
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * The runs the Customer API shows: a scenario's runs
 * only, never a gate run, a baseline run or a recommendation A/B test run,
 * and never a held-out scenario's. A run outside these answers 404, as one
 * in another workspace does.
 */
function visibleRuns(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('simulation_runs as r')
    .innerJoin('scenario_versions as sv', (join) =>
      join
        .onRef('sv.org_id', '=', 'r.org_id')
        .onRef('sv.workspace_id', '=', 'r.workspace_id')
        .onRef('sv.id', '=', 'r.scenario_version_id'),
    )
    .innerJoin('scenarios as s', (join) =>
      join
        .onRef('s.org_id', '=', 'sv.org_id')
        .onRef('s.workspace_id', '=', 'sv.workspace_id')
        .onRef('s.id', '=', 'sv.scenario_id'),
    )
    .leftJoin('simulation_executions as execution', (join) =>
      join
        .onRef('execution.org_id', '=', 'r.org_id')
        .onRef('execution.workspace_id', '=', 'r.workspace_id')
        .onRef('execution.id', '=', 'r.current_execution_id'),
    )
    .leftJoin('simulation_judging_passes as pass', (join) =>
      join
        .onRef('pass.org_id', '=', 'r.org_id')
        .onRef('pass.workspace_id', '=', 'r.workspace_id')
        .onRef('pass.run_id', '=', 'r.id')
        .onRef('pass.execution_id', '=', 'r.current_execution_id')
        .on('r.state', '=', 'ended')
        .on('pass.is_current', '=', true),
    )
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.run_kind', '=', 'scenario')
    .where('r.gate_run', 'is', null)
    .where('r.test_side', 'is', null)
    .where('s.held_out', '=', false)
    .select([
      'r.id',
      'r.batch_id',
      'r.target_surface',
      'r.uses_byok',
      'r.prompt_text',
      'r.agent_name',
      'r.model',
      'r.state',
      'r.ending',
      'r.ending_cause',
      'r.created_at',
      'r.ended_at',
      'r.current_execution_id',
      's.id as scenario_id',
      's.workflow_id',
      'execution.attempt',
      'execution.started_at',
      'pass.judging_status',
      'pass.conclusion',
    ])
    .$narrowType<{
      ending: SimulationRunEnding | null;
    }>();
}

export type CustomerRunRow = NonNullable<
  Awaited<ReturnType<typeof findVisibleRun>>
>;

/** One run the Customer API shows, or undefined: one answer for both. */
export function findVisibleRun(
  executor: DatabaseExecutor,
  scope: Scope,
  runId: string,
) {
  return visibleRuns(executor, scope)
    .where('r.id', '=', runId)
    .executeTakeFirst();
}

export interface CustomerRunFilters {
  readonly batchId?: string;
  readonly scenarioId?: string;
  readonly workflowId?: string;
  readonly surface?: SimulationSurface;
  readonly agentModelId?: string;
  readonly status?: RunStatusColumns;
  readonly judgingStatus?: SimulationJudgingStatus;
  /** Inclusive start of the window over when the run was launched. */
  readonly from?: Date;
  /** Exclusive end of that window. */
  readonly to?: Date;
}

/** One keyset page of the runs the Customer API shows, newest first. */
export function listVisibleRuns(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly filters: CustomerRunFilters;
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
  },
) {
  let query = visibleRuns(executor, scope);
  const {
    batchId,
    scenarioId,
    workflowId,
    surface,
    agentModelId,
    status,
    judgingStatus,
  } = input.filters;
  if (batchId !== undefined) query = query.where('r.batch_id', '=', batchId);
  if (scenarioId !== undefined) query = query.where('s.id', '=', scenarioId);
  if (workflowId !== undefined)
    query = query.where('s.workflow_id', '=', workflowId);
  if (surface !== undefined)
    query = query.where('r.target_surface', '=', surface);
  if (agentModelId !== undefined)
    query = query.where('r.agent_model_id', '=', agentModelId);
  if (status !== undefined) {
    query = query.where('r.state', '=', status.state);
    if (status.state === 'ended')
      query = query.where('r.ending', '=', status.ending);
  }
  if (judgingStatus !== undefined)
    query = query.where('pass.judging_status', '=', judgingStatus);
  if (input.filters.from !== undefined)
    query = query.where('r.created_at', '>=', input.filters.from);
  if (input.filters.to !== undefined)
    query = query.where('r.created_at', '<', input.filters.to);
  const cursor = input.cursor;
  if (cursor !== undefined) {
    query = query.where((eb) =>
      eb.or([
        eb('r.created_at', '<', cursor.createdAt),
        eb.and([
          eb('r.created_at', '=', cursor.createdAt),
          eb('r.id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('r.created_at', 'desc')
    .orderBy('r.id', 'desc')
    .limit(input.limit)
    .execute();
}

/** The scenario each of these runs ran, by run id. */
export async function scenarioIdsOfRuns(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (runIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('simulation_runs as r')
    .innerJoin('scenario_versions as sv', (join) =>
      join
        .onRef('sv.org_id', '=', 'r.org_id')
        .onRef('sv.workspace_id', '=', 'r.workspace_id')
        .onRef('sv.id', '=', 'r.scenario_version_id'),
    )
    .select(['r.id', 'sv.scenario_id'])
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.id', 'in', runIds)
    .execute();
  return new Map(rows.map((row) => [row.id, row.scenario_id]));
}

/** Which of these scenarios are live and not held out. */
export async function visibleScenarioIds(
  executor: DatabaseExecutor,
  scope: Scope,
  scenarioIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (scenarioIds.length === 0) return new Set();
  const rows = await executor
    .selectFrom('scenarios')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', scenarioIds)
    .where('deleted_at', 'is', null)
    .where('held_out', '=', false)
    .execute();
  return new Set(rows.map((row) => row.id));
}

/** Each workflow's live scenarios that are not held out, by workflow id. */
export async function visibleScenarioCounts(
  executor: DatabaseExecutor,
  scope: Scope,
  workflowIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (workflowIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('scenarios')
    .select(['workflow_id', (eb) => eb.fn.countAll<string>().as('count')])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('workflow_id', 'in', workflowIds)
    .where('deleted_at', 'is', null)
    .where('held_out', '=', false)
    .groupBy('workflow_id')
    .execute();
  return new Map(
    rows.flatMap((row) =>
      row.workflow_id === null ? [] : [[row.workflow_id, Number(row.count)]],
    ),
  );
}
