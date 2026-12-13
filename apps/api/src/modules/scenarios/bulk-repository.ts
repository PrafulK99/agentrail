import type { BulkSelection } from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { PAGE_SIZE, readInPages } from '../workflows/repository.js';
import type { Scope } from './repository.js';

function liveScenarios(db: DatabaseExecutor, scope: Scope) {
  return db
    .selectFrom('scenarios')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null);
}

export function selectedScenarioIds(
  db: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
  lock = true,
) {
  const query = liveScenarios(db, scope).select('id').where('id', 'in', ids);
  return (lock ? query.forNoKeyUpdate() : query).execute();
}

export function visibleBulkScenarios(
  db: DatabaseExecutor,
  scope: Scope,
  selection: BulkSelection,
) {
  return readInPages(
    (after) => {
      let query = liveScenarios(db, scope)
        .select('id')
        .where('held_out', '=', false);
      if (selection.workflowIds !== undefined)
        query = query.where('workflow_id', 'in', selection.workflowIds);
      else if (selection.scenarioIds !== undefined)
        query = query.where('id', 'in', selection.scenarioIds);
      else return Promise.resolve([]);
      if (after !== undefined) query = query.where('id', '>', after);
      return query.orderBy('id').limit(PAGE_SIZE).forNoKeyUpdate().execute();
    },
    (row) => row.id,
  );
}

export async function setBulkScenarioModels(
  db: DatabaseExecutor,
  scope: Scope,
  scenarioIds: readonly string[],
  agentModelIds: readonly string[],
  createdBy: string,
) {
  if (scenarioIds.length === 0) return;
  await db
    .deleteFrom('scenario_agent_models')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(sql<boolean>`scenario_id = any(${scenarioIds}::uuid[])`)
    .execute();
  if (agentModelIds.length === 0) return;
  // Arrays keep this statement under Postgres's bind-parameter limit as
  // the scenario/model cross product grows.
  await db
    .insertInto('scenario_agent_models')
    .columns([
      'org_id',
      'workspace_id',
      'scenario_id',
      'agent_model_id',
      'created_by',
    ])
    .expression(
      sql`select ${scope.orgId}::uuid, ${scope.workspaceId}::uuid,
      scenario_id, agent_model_id, ${createdBy}::uuid
      from unnest(${scenarioIds}::uuid[]) as scenarios(scenario_id)
      cross join unnest(${agentModelIds}::uuid[]) as models(agent_model_id)`,
    )
    .execute();
}

export function updateScenarioPause(
  db: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
  paused: boolean,
  at: Date,
) {
  return db
    .updateTable('scenarios')
    .set({ paused_at: paused ? at : null })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', ids)
    .where('paused_at', paused ? 'is' : 'is not', null)
    .returning('id')
    .execute();
}
