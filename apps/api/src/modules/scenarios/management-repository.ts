import { versionInUseOf } from '../workflows/repository.js';
import type {
  ScenarioListQuery,
  SimulationSurface,
} from '@agentrail/contracts';
import type { DatabaseExecutor, Insertable, DB } from '@agentrail/db';
import { sql } from '@agentrail/db';
import { containing } from '../../domain/containing.js';
import { PAGE_SIZE, readInPages } from '../workflows/repository.js';
import type { Scope } from './repository.js';

/** An unranked ask (a person's, or one from before the mix) sorts after the mix. */
export const UNRANKED = 2_147_483_647;

type ScenarioListSelection = Pick<
  ScenarioListQuery,
  'q' | 'surface' | 'status' | 'workflowId'
> & {
  unassigned?: boolean;
  heldOut?: false;
};

function matchingScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  input: ScenarioListSelection,
) {
  let query = executor
    .selectFrom('scenarios')
    .leftJoin('workflows', (join) =>
      join
        .onRef('workflows.org_id', '=', 'scenarios.org_id')
        .onRef('workflows.workspace_id', '=', 'scenarios.workspace_id')
        .onRef('workflows.id', '=', 'scenarios.workflow_id'),
    )
    .where('scenarios.org_id', '=', scope.orgId)
    .where('scenarios.workspace_id', '=', scope.workspaceId)
    .where('scenarios.deleted_at', 'is', null);
  if (input.unassigned)
    query = query.where('scenarios.workflow_id', 'is', null);
  if (input.workflowId !== undefined)
    query = query.where('scenarios.workflow_id', '=', input.workflowId);
  if (input.heldOut !== undefined)
    query = query.where('scenarios.held_out', '=', input.heldOut);
  if (input.q !== undefined) {
    const pattern = containing(input.q);
    // The current ask is the highest version. An older wording does not match.
    query = query.where(
      sql<boolean>`exists (
        select 1
        from scenario_versions as current
        where current.org_id = scenarios.org_id
          and current.workspace_id = scenarios.workspace_id
          and current.scenario_id = scenarios.id
          and current.ask_text ilike ${pattern}
          and current.version = (
            select max(newest.version)
            from scenario_versions as newest
            where newest.org_id = scenarios.org_id
              and newest.workspace_id = scenarios.workspace_id
              and newest.scenario_id = scenarios.id
          )
      )`,
    );
  }
  return query;
}

const listedSurface = sql<SimulationSurface | 'any' | null>`case
  when scenarios.workflow_id is null then coalesce(scenarios.surface::text, 'any')
  else workflows.surface::text
end`;
const listedStatus = sql<'active' | 'paused'>`case
  when scenarios.paused_at is null then 'active'
  else 'paused'
end`;

function withSurface(
  query: ReturnType<typeof matchingScenarios>,
  surface: ScenarioListSelection['surface'],
) {
  return surface === undefined
    ? query
    : query.where(listedSurface, '=', surface);
}

function withStatus(
  query: ReturnType<typeof matchingScenarios>,
  status: ScenarioListSelection['status'],
) {
  return status === undefined
    ? query
    : query.where(sql<string>`${listedStatus}`, 'in', status.split(','));
}

// In the mix's order, then by id (UUIDv7: creation order); unranked last.
export async function managedScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  input: ScenarioListSelection & {
    limit: number;
    cursor?: { rank: number; id: string };
  },
) {
  const base = matchingScenarios(executor, scope, input);
  let query = withStatus(
    withSurface(base, input.surface),
    input.status,
  ).selectAll('scenarios');
  const rank = sql<number>`coalesce(scenarios.rank, ${UNRANKED})`;
  const cursor = input.cursor;
  if (cursor !== undefined)
    query = query.where(
      sql<boolean>`(${rank}, scenarios.id) > (${cursor.rank}, ${cursor.id})`,
    );
  const [rows, statuses, surfaces] = await Promise.all([
    query.orderBy(rank).orderBy('scenarios.id').limit(input.limit).execute(),
    withSurface(base, input.surface)
      .select((eb) => [
        listedStatus.as('status'),
        eb.fn.countAll<string>().as('count'),
      ])
      .groupBy(listedStatus)
      .execute(),
    withStatus(base, input.status)
      .select((eb) => [
        listedSurface.as('surface'),
        eb.fn.countAll<string>().as('count'),
      ])
      .groupBy(listedSurface)
      .execute(),
  ]);
  const status = { active: 0, paused: 0 };
  for (const row of statuses) status[row.status] = Number(row.count);
  return {
    rows,
    counts: {
      status,
      surface: Object.fromEntries(
        surfaces.flatMap(({ surface, count }) =>
          surface === null ? [] : [[surface, Number(count)] as const],
        ),
      ),
    },
  };
}

/** The surface of each of these workflows, by id; null for one written before surfaces. */
export async function managedWorkflowSurfaces(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
): Promise<Map<string, SimulationSurface | null>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .selectFrom('workflows')
    .select(['id', 'surface'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .execute();
  return new Map(rows.map(({ id, surface }) => [id, surface]));
}
export function managedScenario(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('scenarios')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}
/** Version-descending history, with the existing unique scenario/version index. */
export function managedVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { scenarioId: string; limit: number; beforeId?: string },
) {
  let query = executor
    .selectFrom('scenario_versions')
    .select(['id', 'version', 'ask_text', 'persona', 'judge_instructions'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', '=', input.scenarioId);
  const beforeId = input.beforeId;
  if (beforeId !== undefined)
    query = query.where('version', '<', (eb) =>
      eb
        .selectFrom('scenario_versions as boundary')
        .select('boundary.version')
        .where('boundary.org_id', '=', scope.orgId)
        .where('boundary.workspace_id', '=', scope.workspaceId)
        .where('boundary.scenario_id', '=', input.scenarioId)
        .where('boundary.id', '=', beforeId),
    );
  return query.orderBy('version', 'desc').limit(input.limit).execute();
}
export function managedLatestVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  if (!ids.length) return Promise.resolve([]);
  return executor
    .selectFrom('scenario_versions')
    .distinctOn('scenario_id')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', 'in', ids)
    .orderBy('scenario_id')
    .orderBy('version', 'desc')
    .execute();
}
export function managedTagLinks(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  return executor
    .selectFrom('scenario_tags')
    .select(['scenario_id', 'tag_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', 'in', ids)
    .execute();
}
export function managedModelLinks(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  return executor
    .selectFrom('scenario_agent_models')
    .select(['scenario_id', 'agent_model_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', 'in', ids)
    .execute();
}
export async function managedLinks(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  if (!ids.length) return { tags: [], models: [] };
  const tags = await managedTagLinks(executor, scope, ids);
  const models = await managedModelLinks(executor, scope, ids);
  return { tags, models };
}
export function managedScenariosForUpdate(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  if (!ids.length) return Promise.resolve([]);
  return executor
    .selectFrom('scenarios')
    .selectAll()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .where('deleted_at', 'is', null)
    .orderBy('id', 'asc')
    .forUpdate()
    .execute();
}
export function insertManagedScenario(
  executor: DatabaseExecutor,
  row: Insertable<DB['scenarios']>,
) {
  return executor
    .insertInto('scenarios')
    .values(row)
    .returningAll()
    .executeTakeFirstOrThrow();
}
export function insertManagedVersion(
  executor: DatabaseExecutor,
  row: Insertable<DB['scenario_versions']>,
) {
  return executor
    .insertInto('scenario_versions')
    .values(row)
    .returningAll()
    .executeTakeFirstOrThrow();
}
export function updateManagedScenario(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
  fields: Partial<
    Pick<
      Insertable<DB['scenarios']>,
      | 'product_key'
      | 'workflow_id'
      | 'topic_id'
      | 'kind'
      | 'competitor_key'
      | 'held_out'
      | 'surface'
      | 'starter_mode'
      | 'starter_repository_id'
      | 'browser_setup'
      | 'paused_at'
      | 'updated_at'
    >
  >,
) {
  return executor
    .updateTable('scenarios')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}
export async function clearManagedLinks(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  await executor
    .deleteFrom('scenario_tags')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', '=', id)
    .execute();
  await executor
    .deleteFrom('scenario_agent_models')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', '=', id)
    .execute();
}
export async function replaceManagedLinks(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
  tags: readonly string[],
  models: readonly string[],
  /** Null when a Customer API key writes them: a key is no person. */
  userId: string | null,
) {
  await clearManagedLinks(executor, scope, id);
  if (tags.length)
    await executor
      .insertInto('scenario_tags')
      .values(
        tags.map((tag_id) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          scenario_id: id,
          tag_id,
          created_by: userId,
        })),
      )
      .execute();
  if (models.length)
    await executor
      .insertInto('scenario_agent_models')
      .values(
        models.map((agent_model_id) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          scenario_id: id,
          agent_model_id,
          created_by: userId,
        })),
      )
      .execute();
}
export function deleteManagedScenario(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
  fields: { deleted_at: Date; deleted_by: string | null; updated_at: Date },
) {
  return executor
    .updateTable('scenarios')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}

export async function archiveManagedScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
  fields: { deleted_at: Date; deleted_by: string | null; updated_at: Date },
) {
  if (ids.length === 0) return [];
  await executor
    .deleteFrom('scenario_tags')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', 'in', ids)
    .execute();
  await executor
    .deleteFrom('scenario_agent_models')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('scenario_id', 'in', ids)
    .execute();
  return executor
    .updateTable('scenarios')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', ids)
    .where('deleted_at', 'is', null)
    .returning('id')
    .execute();
}

export function managedBrandEntities(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('brand_entities as e')
    .leftJoin('brand_facts as f', (join) =>
      join
        .onRef('f.entity_id', '=', 'e.id')
        .on('f.org_id', '=', scope.orgId)
        .on('f.workspace_id', '=', scope.workspaceId)
        .on('f.attribute', '=', 'name')
        .on('f.status', '=', 'live'),
    )
    .select(['e.kind', 'e.key', 'f.value as name_value'])
    .where('e.org_id', '=', scope.orgId)
    .where('e.workspace_id', '=', scope.workspaceId)
    .where('e.kind', 'in', ['product', 'competitor'])
    .orderBy('e.created_at', 'asc')
    .execute();
}

export function managedWorkspaceFallbackProduct(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  return executor
    .selectFrom('workspaces')
    .select(['normalized_domain', 'name'])
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

export async function managedDefaultTopic(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  await sql`select pg_advisory_xact_lock(hashtext('scenario-default-topic'), hashtext(${scope.workspaceId}))`.execute(
    executor,
  );
  const topics = await executor
    .selectFrom('topics')
    .select(['id', 'name'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .orderBy('created_at', 'asc')
    .execute();
  return topics.find((t) => t.name.trim().toLowerCase() === 'general');
}

export function insertManagedDefaultTopic(
  executor: DatabaseExecutor,
  scope: Scope,
  createdBy: string | null,
) {
  return executor
    .insertInto('topics')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      name: 'General',
      created_by: createdBy,
    })
    .returning(['id', 'name'])
    .executeTakeFirstOrThrow();
}

export function managedStarterRepository(
  executor: DatabaseExecutor,
  id: string,
) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['id', 'display_name', 'ref', 'frameworks', 'is_default'])
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

export function managedStarterRepositories(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['id', 'display_name', 'frameworks', 'is_default'])
    .where('deleted_at', 'is', null)
    .orderBy('is_default', 'desc')
    .orderBy('display_name', 'asc')
    .limit(100)
    .execute();
}
export function managedTags(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  if (!ids.length) return Promise.resolve([]);
  return executor
    .selectFrom('tags')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', ids)
    .execute();
}
/** Platform catalogue, returned completely while each database read stays bounded. */
export function managedAgentModels(executor: DatabaseExecutor) {
  let after: { agent: string; model: string; id: string } | undefined;
  return readInPages(
    async () => {
      let query = executor
        .selectFrom('simulation_agent_models as m')
        .innerJoin('simulation_agents as a', 'a.id', 'm.agent_id')
        .select(['m.id', 'm.model', 'a.name as agent'])
        .where('m.deleted_at', 'is', null)
        .where('a.deleted_at', 'is', null)
        .where('m.provider', '<>', 'none');
      const boundary = after;
      if (boundary !== undefined)
        query = query.where((eb) =>
          eb.or([
            eb('a.name', '>', boundary.agent),
            eb.and([
              eb('a.name', '=', boundary.agent),
              eb('m.model', '>', boundary.model),
            ]),
            eb.and([
              eb('a.name', '=', boundary.agent),
              eb('m.model', '=', boundary.model),
              eb('m.id', '>', boundary.id),
            ]),
          ]),
        );
      const rows = await query
        .orderBy('a.name')
        .orderBy('m.model')
        .orderBy('m.id')
        .limit(PAGE_SIZE)
        .execute();
      after = rows.at(-1);
      return rows;
    },
    (row) => row.id,
  );
}
export function managedTopic(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('topics')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
export function managedRequestedAgentModels(
  executor: DatabaseExecutor,
  ids: readonly string[],
) {
  if (!ids.length) return Promise.resolve([]);
  return executor
    .selectFrom('simulation_agent_models as m')
    .innerJoin('simulation_agents as a', 'a.id', 'm.agent_id')
    .select('m.id')
    .where('m.id', 'in', ids)
    .where('m.deleted_at', 'is', null)
    .where('a.deleted_at', 'is', null)
    .where('m.provider', '<>', 'none')
    .execute();
}
function managedWorkflowQuery(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('workflows as w')
    .leftJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'w')
          .select([
            'in_use.content as content',
            'in_use.status as status',
            'in_use.status_reason as status_reason',
          ])
          .as('v'),
      (join) => join.onTrue(),
    )
    .select([
      'w.id',
      'w.title',
      'w.product_key',
      'w.capability_key',
      'w.surface',
      'v.content',
      'v.status',
      'v.status_reason',
    ])
    .where('w.org_id', '=', scope.orgId)
    .where('w.workspace_id', '=', scope.workspaceId)
    .where('w.deleted_at', 'is', null);
}
export function managedWorkflow(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return managedWorkflowQuery(executor, scope)
    .where('w.id', '=', id)
    .executeTakeFirst();
}
export function managedWorkflows(executor: DatabaseExecutor, scope: Scope) {
  return readInPages(
    (afterId) => {
      let query = managedWorkflowQuery(executor, scope);
      if (afterId !== undefined) query = query.where('w.id', '>', afterId);
      return query.orderBy('w.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
}
/**
 * Whether the attempt an ask asks for has ended with a result: its job on
 * its surface, or, for getting started, getting in on that surface (for the
 * product or for no product). An attempt that failed on our side
 * (`failure_cause`) has not done the work, as generation reads attempts.
 */
export async function askAttemptEnded(
  executor: DatabaseExecutor,
  scope: Scope,
  ask: {
    readonly kind: 'job' | 'getting_in';
    readonly productKey: string;
    readonly capabilityKey: string;
    readonly surface: SimulationSurface;
  },
): Promise<boolean> {
  let query = executor
    .selectFrom('brand_attempts')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', '=', ask.kind)
    .where('surface', '=', ask.surface)
    .where('result', 'is not', null)
    .where('failure_cause', 'is', null);
  query =
    ask.kind === 'job'
      ? query
          .where('product_key', '=', ask.productKey)
          .where('capability_key', '=', ask.capabilityKey)
      : query.where((eb) =>
          eb.or([
            eb('product_key', 'is', null),
            eb('product_key', '=', ask.productKey),
          ]),
        );
  return (await query.limit(1).executeTakeFirst()) !== undefined;
}
export function managedVaultVersion(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('brand_vault_versions')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
}
