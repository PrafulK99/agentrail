import { sql, type DatabaseExecutor } from '@agentrail/db';
import {
  EXECUTION_COMPARISON_LIMITS,
  type ExecutionComparisonQuery,
} from '@agentrail/contracts';
import { analyticsAgentModelIds } from './rate-repository.js';

/** Every aggregate and sample comes from this one scoped snapshot. */
export async function readExecutionComparison(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
  query: ExecutionComparisonQuery,
) {
  const agentModelIds = analyticsAgentModelIds(query.agentModelId);
  const bounds = EXECUTION_COMPARISON_LIMITS;
  const result = await sql<{
    candidateRuns: number;
    totalGroups: number;
    groups: unknown;
  }>`
    with candidate as materialized (
      select r.id as run_id, r.ending, r.ended_at, r.scenario_version_id,
        sv.scenario_id, sv.version as scenario_version, sv.ask_text,
        r.workflow_version_id, wv.workflow_id, wv.version as workflow_version, w.title as workflow_title,
        r.scenario_kind, r.product_key, r.named_alternative, r.mcp_setting,
        r.agent_model_id, r.agent_name, a.display_name as agent_display_name,
        r.model, am.display_name as model_display_name, e.agent_reported_version, served.model as served_model,
        -- A missing hardware report is unknown, not proof of an equal setup.
        (e.cpus is not null and e.memory_bytes is not null
          and (r.repository_url is null or (r.repository_commit is not null and r.prepared_image_digest is not null))) as setup_known,
        -- setup_fingerprint includes the agent image. Keep that in series identity,
        -- and compare the frozen non-agent parts explicitly instead.
        md5(jsonb_build_array(r.workflow_version_id, r.scenario_kind, r.product_key,
          r.named_alternative, r.mcp_setting, r.key_placement, r.repository_url,
          r.repository_commit, r.prepared_image_digest, r.time_budget_seconds,
          r.brand_vault_version_id, e.cpus, e.memory_bytes)::text) as setup_id,
        md5(jsonb_build_array(r.agent_model_id, r.agent_name, r.model, r.provider,
          r.agent_image_digest, r.agent_fingerprint, e.agent_reported_version, served.model)::text) as series_id
      from simulation_runs r
      join scenario_versions sv on sv.org_id = r.org_id and sv.workspace_id = r.workspace_id and sv.id = r.scenario_version_id
      left join workflow_versions wv on wv.org_id = r.org_id and wv.workspace_id = r.workspace_id and wv.id = r.workflow_version_id
      left join workflows w on w.org_id = r.org_id and w.workspace_id = r.workspace_id and w.id = wv.workflow_id
      left join simulation_executions e on e.org_id = r.org_id and e.workspace_id = r.workspace_id and e.id = r.current_execution_id
      left join lateral (
        select u.model from simulation_execution_usage u
        where u.org_id = r.org_id and u.workspace_id = r.workspace_id and u.execution_id = e.id
        group by u.model order by sum(u.output_tokens) desc, min(u.created_at), u.model limit 1
      ) served on true
      join simulation_agent_models am on am.id = r.agent_model_id
      join simulation_agents a on a.id = r.agent_id
      where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
        and r.run_kind = 'scenario' and r.state = 'ended'
        -- A test's runs are its own.
        and r.test_id is null
        and r.ended_at >= ${new Date(query.from)} and r.ended_at < ${new Date(query.to)}
        ${agentModelIds === undefined ? sql`` : sql`and r.agent_model_id = any(${agentModelIds}::uuid[])`}
        ${query.workflowId === undefined ? sql`` : sql`and wv.workflow_id = ${query.workflowId}`}
        ${query.scenarioId === undefined ? sql`` : sql`and sv.scenario_id = ${query.scenarioId}`}
        ${query.productKey === undefined ? sql`` : sql`and r.product_key = ${query.productKey}`}
    ), groups as (
      select setup_id, count(*)::int as runs, count(distinct series_id)::int as series_count,
        count(distinct scenario_version_id)::int as scenario_count,
        bool_and(setup_known) as setup_known,
        workflow_version_id, workflow_id, workflow_version, workflow_title,
        scenario_kind, product_key, named_alternative, mcp_setting
      from candidate group by setup_id, workflow_version_id, workflow_id, workflow_version,
        workflow_title, scenario_kind, product_key, named_alternative, mcp_setting
    ), coverage as (
      select setup_id, scenario_version_id, scenario_id, scenario_version, ask_text,
        count(distinct series_id)::int as series_count
      from candidate group by setup_id, scenario_version_id, scenario_id, scenario_version, ask_text
    ), shared as (
      select c.* from coverage c join groups g on g.setup_id = c.setup_id and g.series_count = c.series_count
    ), limited_groups as (
      select g.*, (select count(*)::int from shared s where s.setup_id = g.setup_id) as shared_count
      from groups g order by runs desc, setup_id limit ${bounds.groups}
    ), classified_groups as (
      select g.*, case
        when not setup_known then 'incomplete_setup'
        when series_count > ${bounds.seriesPerGroup} or shared_count > ${bounds.scenariosPerGroup} then 'coverage_limit'
        when series_count < 2 then 'single_series'
        when shared_count = 0 then 'no_shared_scenarios'
        else 'comparable' end as status
      from limited_groups g
    ), counted as materialized (
      select c.*, (g.status = 'comparable' and s.scenario_version_id is not null) as counted
      from candidate c join classified_groups g on g.setup_id = c.setup_id
      left join shared s on s.setup_id = c.setup_id and s.scenario_version_id = c.scenario_version_id
    ), series as (
      select setup_id, series_id, agent_model_id, agent_name, agent_display_name,
        model, model_display_name, agent_reported_version, served_model,
        count(*)::int as candidates, count(*) filter (where counted)::int as counted_runs,
        count(distinct scenario_version_id)::int as scenario_count,
        jsonb_build_object(
          'finished', count(*) filter (where counted and ending = 'finished'),
          'agent_failed', count(*) filter (where counted and ending = 'agent_failed'),
          'time_limit_reached', count(*) filter (where counted and ending = 'time_limit_reached'),
          'could_not_start', count(*) filter (where counted and ending = 'could_not_start'),
          'interrupted', count(*) filter (where counted and ending = 'interrupted')
        ) as endings
      from counted group by setup_id, series_id, agent_model_id, agent_name,
        agent_display_name, model, model_display_name, agent_reported_version, served_model
    )
    select (select count(*)::int from candidate) as "candidateRuns",
      (select count(*)::int from groups) as "totalGroups",
      coalesce((select jsonb_agg(jsonb_build_object(
        'id', g.setup_id,
        'workflow', case when g.workflow_version_id is null then null else jsonb_build_object(
          'id', g.workflow_id, 'versionId', g.workflow_version_id, 'version', g.workflow_version, 'title', g.workflow_title) end,
        'cohort', g.scenario_kind, 'productKey', g.product_key, 'namedAlternative', g.named_alternative,
        'mcpSetting', g.mcp_setting, 'status', g.status, 'candidateRuns', g.runs,
        'countedRuns', (select count(*)::int from counted c where c.setup_id = g.setup_id and c.counted),
        'excludedRuns', (select count(*)::int from counted c where c.setup_id = g.setup_id and not c.counted),
        'seriesCount', g.series_count, 'scenarioVersions', g.scenario_count, 'sharedScenarioVersions', g.shared_count,
        'sharedScenarios', coalesce((select jsonb_agg(jsonb_build_object(
          'scenarioId', s.scenario_id, 'scenarioVersionId', s.scenario_version_id,
          'version', s.scenario_version, 'ask', s.ask_text) order by s.scenario_version_id)
          from (select * from shared s where s.setup_id = g.setup_id order by scenario_version_id limit ${bounds.scenariosPerGroup}) s), '[]'::jsonb),
        'series', coalesce((select jsonb_agg(jsonb_build_object(
          'id', p.series_id, 'agentModelId', p.agent_model_id, 'agent', p.agent_name,
          'agentDisplayName', p.agent_display_name, 'model', p.model, 'modelDisplayName', p.model_display_name,
          'harnessVersion', p.agent_reported_version, 'servedModel', p.served_model, 'candidateRuns', p.candidates,
          'countedRuns', p.counted_runs, 'excludedRuns', p.candidates - p.counted_runs,
          'scenarioVersions', p.scenario_count, 'endings', p.endings,
          'runSamples', coalesce((select jsonb_agg(jsonb_build_object(
            'runId', sample.run_id, 'scenarioVersionId', sample.scenario_version_id, 'ending', sample.ending)
            order by sample.ended_at desc, sample.run_id desc)
            from (select run_id, scenario_version_id, ending, ended_at from counted c
              where c.setup_id = p.setup_id and c.series_id = p.series_id and c.counted
              order by ended_at desc, run_id desc limit ${bounds.runSamplesPerSeries}) sample), '[]'::jsonb)
          ) order by p.agent_display_name, p.model_display_name, p.series_id)
          from (select * from series p where p.setup_id = g.setup_id
            order by agent_display_name, model_display_name, series_id limit ${bounds.seriesPerGroup}) p), '[]'::jsonb)
        ) order by g.runs desc, g.setup_id) from classified_groups g), '[]'::jsonb) as groups
  `.execute(executor);
  return result.rows[0];
}
