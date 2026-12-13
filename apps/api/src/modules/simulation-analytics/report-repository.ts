import {
  readWorkflowContent,
  type SimulationAnalyticsReport,
  type WorkflowContent,
} from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import { KIND_VERSIONS } from '../simulation-judging/catalogue.js';
import {
  rateRowsSql,
  rateStatementStart,
  type RateRequest,
  type RateRow,
  type RunFilter,
} from './rate-repository.js';
import {
  EFFORT_DIMENSIONS,
  effortRelations,
  FAILURE_ROWS,
  stepsRowsSql,
  tokensRowsSql,
  type StepsRow,
  type TokensRow,
} from './run-repository.js';
import type { FailureRow } from './stuck-groups.js';

/**
 * The analytics report in one statement: every requested rate, each half's
 * periods with a candidate run (an Experience run has a workflow version, as
 * an Experience rate counts), effort by
 * each breakdown, the failure rows and the frozen content of the workflow
 * versions they failed on, over one materialised set of candidate runs and
 * one current series. Each part comes back as JSON, so the only value JSON
 * changes is a rate row's period, read back as a date.
 *
 * `filter` is Preference's: its candidates are every scenario run, so they
 * serve Experience's rates (each limited to runs with a workflow version)
 * and effort too.
 */
export async function readReport(
  executor: DatabaseExecutor,
  filter: RunFilter,
  requests: readonly RateRequest[],
): Promise<{
  readonly rates: RateRow[];
  /** Each half's periods with a candidate run, whichever rates were asked for. */
  readonly periods: Record<RateRequest['half'], Date[]>;
  readonly steps: StepsRow[];
  readonly tokens: TokensRow[];
  readonly failures: FailureRow[];
  readonly contents: ReadonlyMap<string, WorkflowContent>;
  readonly research: SimulationAnalyticsReport['research'];
  readonly topicBreakdown: SimulationAnalyticsReport['topicBreakdown'];
}> {
  const rates = rateRowsSql(filter, requests);
  const effortOrder = sql`array_position(${[...EFFORT_DIMENSIONS]}::text[], x.dimension), x.group_key`;
  const { rows } = await sql<{
    rates: (Omit<RateRow, 'period'> & { period: string | null })[];
    preference_periods: string[];
    experience_periods: string[];
    steps: StepsRow[];
    tokens: TokensRow[];
    failures: FailureRow[];
    contents: Record<string, unknown>;
    research: SimulationAnalyticsReport['research'];
    topic_breakdown: SimulationAnalyticsReport['topicBreakdown'];
  }>`
    with ${rateStatementStart(filter)}, ${effortRelations(filter)}, ${rates.ctes},
    failure_rows as materialized (${FAILURE_ROWS}),
    counted_runs as materialized (
      select org_id, workspace_id, run_id, scenario_version_id, topic_id, product_key
      from series_runs
      where in_current_series and ending = any(${[...filter.endings]}::simulation_run_ending[])
    ),
    run_research as (
      select k.run_id,
        max(d.count) filter (where c.kind = 'searches_before_answer') as searches,
        max(d.count) filter (where c.kind = 'pages_before_answer') as pages
      from counted_runs k
      join simulation_data_point_coverage c using (org_id, workspace_id, run_id)
      left join simulation_data_points d
        on d.org_id = c.org_id and d.workspace_id = c.workspace_id
        and d.run_id = c.run_id and d.kind = c.kind and d.pass_id = c.pass_id
        and d.is_current
      where c.is_current and c.outcome = 'judged'
        and c.version = case c.kind
          when 'searches_before_answer' then ${KIND_VERSIONS.searches_before_answer}::int
          when 'pages_before_answer' then ${KIND_VERSIONS.pages_before_answer}::int
        end
      group by k.run_id
    ),
    research as (
      select count(*)::int as runs,
        count(*) filter (where r.searches > 0 or r.pages > 0)::int as "researchedRuns",
        avg(r.searches)::float8 as "avgSearches", avg(r.pages)::float8 as "avgPages"
      from run_research r
    ),
    topic_version_counts as (
      select k.topic_id as "topicId", coalesce(t.name, 'No topic') as "topicName",
        count(*) as runs, count(*) filter (where p.chosen) as chosen,
        count(*) filter (where p.mentioned) as mentioned
      from counted_runs k
      join simulation_data_point_coverage c
        on c.org_id = k.org_id and c.workspace_id = k.workspace_id
        and c.run_id = k.run_id and c.kind = 'final_choice'
        and c.is_current and c.outcome = 'judged'
        and c.version = ${KIND_VERSIONS.final_choice}
      left join topics t on t.org_id = k.org_id and t.workspace_id = k.workspace_id
        and t.id = k.topic_id
      left join run_products p on p.run_id = k.run_id
        and p.product_kind = 'workspace_product' and p.product_key = k.product_key
      group by k.topic_id, t.name, k.scenario_version_id
    ),
    topic_counts as (
      select "topicId", "topicName", sum(runs)::int as runs, sum(chosen)::int as chosen,
        sum(mentioned)::int as mentioned, avg(chosen::float8 / runs) as rate
      from topic_version_counts
      group by "topicId", "topicName"
    )
    select
      (select row_to_json(x) from (
        select r.*, r."researchedRuns"::float8 / nullif(r.runs, 0) as rate from research r
      ) x) as research,
      (select coalesce(json_agg(x order by x.runs desc, x."topicName", x."topicId"), '[]')
        from topic_counts x) as topic_breakdown,
      (select coalesce(json_agg(x), '[]') from (${rates.rows}) x) as rates,
      (select coalesce(json_agg(distinct period), '[]') from series_runs
        where period is not null) as preference_periods,
      (select coalesce(json_agg(distinct period), '[]') from series_runs
        where period is not null and workflow_version_id is not null) as experience_periods,
      (select coalesce(json_agg(x order by ${effortOrder}, x.agent_model_id), '[]')
        from (${stepsRowsSql(EFFORT_DIMENSIONS)}) x) as steps,
      (select coalesce(json_agg(x order by ${effortOrder}, x.agent_model_id::uuid), '[]')
        from (${tokensRowsSql(EFFORT_DIMENSIONS)}) x) as tokens,
      (select coalesce(json_agg(x order by x."runId", x.seq), '[]')
        from failure_rows x) as failures,
      (select coalesce(json_object_agg(wv.id, wv.content), '{}')
        from workflow_versions wv
        where wv.org_id = ${filter.orgId} and wv.workspace_id = ${filter.workspaceId}
          and wv.id in (select "workflowVersionId" from failure_rows)) as contents`.execute(
    executor,
  );
  const [row] = rows;
  if (row === undefined)
    throw new InvariantViolationError('a select of subqueries returned no row');
  return {
    rates: row.rates.map((rate) => ({
      ...rate,
      period: rate.period === null ? null : new Date(rate.period),
    })),
    periods: {
      preference: row.preference_periods.map((period) => new Date(period)),
      experience: row.experience_periods.map((period) => new Date(period)),
    },
    research: row.research,
    topicBreakdown: row.topic_breakdown,
    steps: row.steps,
    tokens: row.tokens,
    failures: row.failures,
    contents: new Map(
      Object.entries(row.contents).map(([id, content]) => [
        id,
        readWorkflowContent(content),
      ]),
    ),
  };
}
