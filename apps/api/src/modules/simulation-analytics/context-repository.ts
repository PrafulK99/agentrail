import { sql, type DatabaseExecutor } from '@agentrail/db';
import { seriesRuns, type RunFilter } from './rate-repository.js';

// Matches the existing workflow reader's per-statement batch size; never a workspace limit.
const CONTEXT_PAGE_SIZE = 500;
async function readPages<Row extends { id: string }>(
  page: (after: string | undefined) => Promise<Row[]>,
) {
  const rows: Row[] = [];
  let after: string | undefined;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each query continues after the previous final id
    const next = await page(after);
    rows.push(...next);
    const last = next.at(-1);
    if (last === undefined || next.length < CONTEXT_PAGE_SIZE) return rows;
    after = last.id;
  }
}

/** Context includes archived definitions that still explain measured runs. */
export async function readAnalyticsContext(
  executor: DatabaseExecutor,
  filter: RunFilter,
) {
  const scope = { orgId: filter.orgId, workspaceId: filter.workspaceId };
  const workflows = await readPages((after) =>
    executor
      .selectFrom('workflows as w')
      .select([
        'w.id',
        'w.title',
        sql<number>`(select count(*)::int from scenarios s where s.org_id = w.org_id and s.workspace_id = w.workspace_id and s.workflow_id = w.id and s.deleted_at is null)`.as(
          'scenarios',
        ),
      ])
      .where('w.org_id', '=', scope.orgId)
      .where('w.workspace_id', '=', scope.workspaceId)
      .where(
        after === undefined
          ? sql<boolean>`true`
          : sql<boolean>`w.id > ${after}`,
      )
      .orderBy('w.id')
      .limit(CONTEXT_PAGE_SIZE)
      .execute(),
  );
  const topics = await readPages(async (after) => {
    const { rows } = await sql<{ id: string; name: string; scenarios: number }>`
      select t.id, t.name, count(s.id)::int as scenarios
      from topics t
      left join scenarios s on s.org_id = t.org_id and s.workspace_id = t.workspace_id
        and s.topic_id = t.id and s.deleted_at is null
      where t.org_id = ${scope.orgId} and t.workspace_id = ${scope.workspaceId}
        ${after === undefined ? sql`` : sql`and t.id > ${after}::uuid`}
      group by t.id, t.name
      order by t.id limit ${CONTEXT_PAGE_SIZE}
    `.execute(executor);
    return rows;
  });
  const scenarios = await readPages(async (after) => {
    const { rows } = await sql<{
      id: string;
      workflowId: string | null;
      topicId: string | null;
      productKey: string;
      kind: 'not_named' | 'named' | 'head_to_head';
      ask: string;
      version: number;
    }>`select s.id, s.workflow_id as "workflowId", s.topic_id as "topicId",
      s.product_key as "productKey", s.kind, v.ask_text as ask, v.version from scenarios s cross join lateral (select sv.ask_text, sv.version from scenario_versions sv where sv.org_id = s.org_id and sv.workspace_id = s.workspace_id and sv.scenario_id = s.id order by sv.version desc limit 1) v where s.org_id = ${scope.orgId} and s.workspace_id = ${scope.workspaceId} ${after === undefined ? sql`` : sql`and s.id > ${after}::uuid`} order by s.id limit ${CONTEXT_PAGE_SIZE}`.execute(
      executor,
    );
    return rows;
  });
  // The pairs a filter offers, from the runs a customer sees: no gate runs.
  const pairs = await readPages(async (after) => {
    const { rows } = await sql<{
      id: string;
      agent: string;
      model: string;
      agentDisplayName: string;
      modelDisplayName: string;
    }>`select distinct am.id, a.name as agent, am.model, a.display_name as "agentDisplayName", am.display_name as "modelDisplayName" from simulation_runs r join simulation_agent_models am on am.id = r.agent_model_id join simulation_agents a on a.id = am.agent_id where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId} and r.run_kind <> 'gate' and r.test_id is null ${after === undefined ? sql`` : sql`and am.id > ${after}::uuid`} order by am.id limit ${CONTEXT_PAGE_SIZE}`.execute(
      executor,
    );
    return rows;
  });
  const counts = await sql<{
    runs: number;
    workflows: number;
    scenarios: number;
    pairs: number;
  }>`with ${seriesRuns(filter, 'with_interrupted')} select count(*)::int as runs, count(distinct workflow_id)::int as workflows, count(distinct scenario_id)::int as scenarios, count(distinct agent_model_id)::int as pairs from series_runs where in_current_series`.execute(
    executor,
  );
  // Each pair's runs in the filter's window, for the Agents filter's counts.
  const pairRuns = await sql<{
    id: string;
    runs: number;
  }>`with ${seriesRuns(filter, 'with_interrupted')} select agent_model_id as id, count(*)::int as runs from series_runs where in_current_series group by agent_model_id`.execute(
    executor,
  );
  const runsOf = new Map(pairRuns.rows.map((row) => [row.id, row.runs]));
  return {
    workflows,
    topics,
    scenarios,
    pairs: pairs.map((pair) => ({ ...pair, runs: runsOf.get(pair.id) ?? 0 })),
    counts: counts.rows[0],
  };
}
