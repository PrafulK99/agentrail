/**
 * The optimisation reads: per ask and pair, where done runs spent their product steps and
 * bytes, how runs that read the docs compare with runs that did not, and
 * median steps and tokens over time.
 *
 * One population for all of them: the ask's scheduled scenario runs
 * (`run_kind = 'scenario'`, found MCP setting, counted endings), with or
 * without a workflow, whose product steps are judged at today's version.
 * A run is **done** when it used the product, on an ask with a workflow, or
 * when its final choice names the workspace's product, on an ask with none.
 */
import type { SimulationSurface } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import {
  LIVE_RECOMMENDATION_SCENARIO,
  SHOWN,
} from '../recommendations/visibility.js';
import { KIND_VERSIONS } from '../simulation-judging/catalogue.js';
import { seriesRuns, type RunFilter } from './rate-repository.js';
import { DONE_RUN, stepCount } from './run-repository.js';

/** The run `k`'s current coverage of `kind` is judged at the code's version. */
function judgedNow(kind: 'product_step' | 'final_choice') {
  return sql<boolean>`exists (
    select 1 from simulation_data_point_coverage c
    where c.org_id = k.org_id and c.workspace_id = k.workspace_id
      and c.run_id = k.run_id and c.kind = ${kind}::simulation_data_point_kind
      and c.is_current and c.outcome = 'judged'
      and c.version = ${KIND_VERSIONS[kind]})`;
}

/** Done: used the product with a workflow; chose the workspace's product without one. */
const DONE = sql<boolean>`case when k.workflow_version_id is not null
  then ${DONE_RUN}
  else exists (
    select 1 from simulation_data_points d
    where d.org_id = k.org_id and d.workspace_id = k.workspace_id
      and d.run_id = k.run_id and d.kind = 'final_choice' and d.is_current
      and d.chosen_product_kind = 'workspace_product'
      and d.chosen_product_key = k.scenario_product_key
      and ${judgedNow('final_choice')})
  end`;

/**
 * The run `k`'s current attempt's tokens: input, cache reads, cache writes
 * and output, as the runs list sums them. Reasoning is part of the output,
 * stored beside it (simulations overview), so it is not added again. Null
 * with no usage row.
 */
const TOTAL_TOKENS = sql<number | null>`(
  select sum(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens
      + u.output_tokens)::float8
  from simulation_runs r
  join simulation_execution_usage u on u.org_id = r.org_id
    and u.workspace_id = r.workspace_id and u.execution_id = r.current_execution_id
  where r.org_id = k.org_id and r.workspace_id = k.workspace_id
    and r.id = k.run_id)`;

/**
 * The ask's newest version: a series is one scenario version, so an edited
 * ask's earlier runs answered another ask and are no current series of it. The timeline still shows them as older series.
 */
const NEWEST_ASK = sql<boolean>`k.scenario_version_id = (
  select sv.id from scenario_versions sv
  where sv.org_id = k.org_id and sv.workspace_id = k.workspace_id
    and sv.scenario_id = k.scenario_id
  order by sv.version desc
  limit 1)`;

/** The population: counted runs whose product steps are judged now. */
function counted(filter: RunFilter, where: 'current_series' | 'every_series') {
  return sql`${seriesRuns({ ...filter, liveScenariosOnly: true }, 'counted_only')},
    counted as (
      select k.*, ${DONE} as done
      from series_runs k
      where ${judgedNow('product_step')}
        ${
          where === 'current_series'
            ? sql`and k.in_current_series and ${NEWEST_ASK}`
            : sql``
        }
    )`;
}

export interface DoneRunRow {
  readonly run_id: string;
  readonly agent_model_id: string;
  readonly workflow_ask: boolean;
  readonly steps_after_dead_end: number;
  readonly repeated_steps: number;
}

export interface ProductStepRow {
  readonly run_id: string;
  readonly agent_model_id: string;
  /** The step's position among the run's product steps, from 1. */
  readonly position: number;
  readonly place: string;
  readonly surface: SimulationSurface;
  /** Null when the step had no network exchange, or no response. */
  readonly received_bytes: number | null;
}

/**
 * The done runs of one ask in each pair's current series, with judging's
 * two per-run counts, and their `product_step` rows, places as run. The
 * service masks and groups them: masking is code.
 */
export async function readPlaces(
  executor: DatabaseExecutor,
  filter: RunFilter & { readonly scenarioId: string },
): Promise<{ runs: DoneRunRow[]; steps: ProductStepRow[] }> {
  const runs = await sql<DoneRunRow>`
    with ${counted(filter, 'current_series')}
    select k.run_id::text, k.agent_model_id::text,
      k.workflow_version_id is not null as workflow_ask,
      dead.n as steps_after_dead_end, rep.n as repeated_steps
    from counted k
    cross join lateral ${stepCount('steps_after_dead_end')} dead
    cross join lateral ${stepCount('repeated_steps')} rep
    where k.done
    order by k.agent_model_id, k.run_id`.execute(executor);
  const steps = await sql<ProductStepRow>`
    with ${counted(filter, 'current_series')}
    select k.run_id::text, k.agent_model_id::text,
      d.subject_step_seq as position, d.subject_place as place,
      d.subject_surface as surface,
      d.received_bytes::float8 as received_bytes
    from counted k
    join simulation_data_points d on d.org_id = k.org_id
      and d.workspace_id = k.workspace_id and d.run_id = k.run_id
      and d.kind = 'product_step' and d.is_current
    where k.done
    order by k.agent_model_id, k.run_id, d.subject_step_seq`.execute(executor);
  return { runs: runs.rows, steps: steps.rows };
}

export interface DocsReadRow {
  readonly agent_model_id: string;
  readonly workflow_ask: boolean;
  /** Whether the group's runs requested a page of the company's docs. */
  readonly read_docs: boolean;
  readonly runs: number;
  readonly done_runs: number;
  /** Null with no done run in the group. */
  readonly median_steps: number | null;
  /** Null when no done run in the group reported usage, as Cursor never does. */
  readonly median_total_tokens: number | null;
}

/**
 * Per pair, the ask's counted runs in two groups: those with a product step
 * on the docs surface and those with none. Per group, runs and
 * done runs, and over done runs median product steps and total tokens. A
 * comparison, never proof.
 */
export async function readDocsRead(
  executor: DatabaseExecutor,
  filter: RunFilter & { readonly scenarioId: string },
): Promise<DocsReadRow[]> {
  const { rows } = await sql<DocsReadRow>`
    with ${counted(filter, 'current_series')},
    per_run as (
      select k.agent_model_id, k.workflow_version_id is not null as workflow_ask,
        k.done, t.n as steps, ${TOTAL_TOKENS} as total_tokens,
        exists (
          select 1 from simulation_data_points d
          where d.org_id = k.org_id and d.workspace_id = k.workspace_id
            and d.run_id = k.run_id and d.kind = 'product_step'
            and d.is_current and d.subject_surface = 'docs') as read_docs
      from counted k
      cross join lateral ${stepCount('product_touching_steps')} t
    )
    select agent_model_id::text, bool_or(workflow_ask) as workflow_ask, read_docs,
      count(*)::int as runs, count(*) filter (where done)::int as done_runs,
      percentile_cont(0.5) within group (order by steps)
        filter (where done) as median_steps,
      percentile_cont(0.5) within group (order by total_tokens)
        filter (where done) as median_total_tokens
    from per_run
    group by agent_model_id, read_docs
    order by agent_model_id, read_docs desc`.execute(executor);
  return rows;
}

export interface EfficiencyRow {
  readonly scenario_id: string;
  readonly scenario_version_id: string;
  readonly scenario_version: number;
  readonly agent_model_id: string;
  /** Null on an ask with no workflow. */
  readonly workflow_version_id: string | null;
  readonly model_served: string;
  readonly period: Date;
  readonly done_runs: number;
  /** When the series' last done run of the period ended: of two series in one period, the later is the newer. */
  readonly last_ended_at: Date;
  readonly median_steps: number;
  /** Null when no done run of the period reported usage. */
  readonly median_total_tokens: number | null;
  readonly harness_versions: readonly string[];
  /** A done run of the period read a page with no bytes recorded: on its provider's side, or with no response. */
  readonly page_reads_without_bytes: boolean;
}

/**
 * Per scenario version, pair, series and period, over done runs in the
 * window: median product steps and median total tokens. Every
 * series is shown, so a new one starts its own line. A period
 * with no done run has no row.
 */
export async function readEfficiency(
  executor: DatabaseExecutor,
  filter: RunFilter & {
    readonly interval: NonNullable<RunFilter['interval']>;
  },
): Promise<EfficiencyRow[]> {
  const { rows } = await sql<EfficiencyRow>`
    with ${counted(filter, 'every_series')},
    per_run as (
      select k.run_id, k.ended_at, k.scenario_id, k.scenario_version_id,
        k.scenario_version, k.agent_model_id, k.workflow_version_id,
        k.model_served, k.harness_version, k.period, t.n as steps,
        ${TOTAL_TOKENS} as total_tokens,
        exists (
          select 1 from simulation_data_points d
          where d.org_id = k.org_id and d.workspace_id = k.workspace_id
            and d.run_id = k.run_id and d.kind = 'product_step'
            and d.is_current and d.received_bytes is null
            and d.subject_place ~ '^[A-Z]+ ') as page_read_without_bytes
      from counted k
      cross join lateral ${stepCount('product_touching_steps')} t
      where k.done
    )
    select scenario_id, scenario_version_id, scenario_version,
      agent_model_id::text, workflow_version_id, model_served, period,
      count(*)::int as done_runs, max(ended_at) as last_ended_at,
      percentile_cont(0.5) within group (order by steps) as median_steps,
      percentile_cont(0.5) within group (order by total_tokens) as median_total_tokens,
      coalesce(array_agg(distinct harness_version order by harness_version)
        filter (where harness_version is not null), '{}') as harness_versions,
      bool_or(page_read_without_bytes) as page_reads_without_bytes
    from per_run
    group by scenario_id, scenario_version_id, scenario_version,
      agent_model_id, workflow_version_id, model_served, period
    order by scenario_id, agent_model_id, period, last_ended_at`.execute(
    executor,
  );
  return rows;
}

interface WorkflowEffortRow {
  readonly workflow_version_id: string;
  readonly agent_model_id: string;
  readonly ideal_steps: number | null;
  readonly done_runs: number;
  readonly median_steps: number | null;
}

/** The shortest usable success across every pair, with per-pair medians across runs. */
export async function readWorkflowEffort(
  executor: DatabaseExecutor,
  { agentModelIds, ...filter }: RunFilter,
): Promise<WorkflowEffortRow[]> {
  const { rows } = await sql<WorkflowEffortRow>`
    with ${counted(filter, 'every_series')},
    pair_effort as (
      select k.workflow_version_id, k.agent_model_id,
        min(t.n) filter (where k.done) as shortest_steps,
        count(t.n) filter (where k.done)::int as done_runs,
        percentile_cont(0.5) within group (order by t.n)
          filter (where k.done) as median_steps
      from counted k
      left join lateral ${stepCount('product_touching_steps')} t on k.done
      where k.workflow_version_id is not null
      group by k.workflow_version_id, k.agent_model_id
    ), with_ideal as (
      select *, min(shortest_steps) over (partition by workflow_version_id) as ideal_steps
      from pair_effort
    )
    select workflow_version_id, agent_model_id, ideal_steps, done_runs, median_steps
    from with_ideal
    ${agentModelIds === undefined ? sql`` : sql`where agent_model_id = any(${agentModelIds}::uuid[])`}
    order by workflow_version_id, agent_model_id
  `.execute(executor);
  return rows;
}

export interface HeatMapCellRow {
  readonly scenario_id: string;
  readonly agent_model_id: string;
  readonly workflow_ask: boolean;
  readonly done_runs: number;
  /** Null with no done run: the cell is blank. */
  readonly median_steps: number | null;
}

/**
 * The heat map's cells: per ask and pair with a counted run in
 * the window, in the pair's current series, the median product steps per
 * done run and how many done runs it is over. One with no done run has 0 and
 * a null median, so its row and column stay and its cell is blank.
 */
export async function readHeatMap(
  executor: DatabaseExecutor,
  filter: RunFilter,
): Promise<HeatMapCellRow[]> {
  const { rows } = await sql<HeatMapCellRow>`
    with ${counted(filter, 'current_series')}
    select k.scenario_id, k.agent_model_id::text,
      bool_or(k.workflow_version_id is not null) as workflow_ask,
      count(*) filter (where k.done)::int as done_runs,
      percentile_cont(0.5) within group (order by t.n)
        filter (where k.done) as median_steps
    from counted k
    left join lateral ${stepCount('product_touching_steps')} t on true
    group by k.scenario_id, k.agent_model_id
    order by k.scenario_id, k.agent_model_id`.execute(executor);
  return rows;
}

export interface AskPlaceRow {
  readonly scenario_id: string;
  readonly agent_model_id: string;
  /** As run; a request's with its host. */
  readonly place: string;
}

/**
 * The distinct product-step places each ask's done runs touched on each pair
 * in the window, every series: what ties a recommendation, which names no
 * ask, to an ask and pair.
 */
export async function readAskPlaces(
  executor: DatabaseExecutor,
  filter: RunFilter,
): Promise<AskPlaceRow[]> {
  const { rows } = await sql<AskPlaceRow>`
    with ${counted(filter, 'every_series')}
    select distinct k.scenario_id, k.agent_model_id::text,
      d.subject_place as place
    from counted k
    join simulation_data_points d on d.org_id = k.org_id
      and d.workspace_id = k.workspace_id and d.run_id = k.run_id
      and d.kind = 'product_step' and d.is_current
    where k.done`.execute(executor);
  return rows;
}

export interface RecommendationPlaceRow {
  readonly id: string;
  readonly scenario_id: string | null;
  readonly place: string;
  /** Muted ones are left out. */
  readonly status: 'open' | 'fixed';
  readonly status_changed_at: Date;
}

/** Rows per keyset page, as the recommendations repository reads them. */
const RECOMMENDATION_PAGE = 100;

/**
 * The workspace's recommendations with their place and status. Fixed ones
 * give the graph its markers, at the day they became Fixed; a recommendation
 * that came back or was muted after Fixed is no longer Fixed, so it shows
 * none. Open and Fixed ones are listed beside a cell's places.
 */
export async function readRecommendationPlaces(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
): Promise<RecommendationPlaceRow[]> {
  // Keyset pages by id (performance.md), then in the order they changed.
  const rows: RecommendationPlaceRow[] = [];
  for (;;) {
    const after = rows.at(-1)?.id;
    let query = executor
      .selectFrom('recommendations')
      .select(['id', 'scenario_id', 'status', 'status_changed_at'])
      .select(
        sql<string>`coalesce(last_pass->>'displayPlace', place)`.as('place'),
      )
      .where(SHOWN)
      .where(LIVE_RECOMMENDATION_SCENARIO)
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('status', '<>', 'muted')
      .$narrowType<{ status: 'open' | 'fixed' }>();
    if (after !== undefined) query = query.where('id', '>', after);
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last
    const page = await query.orderBy('id').limit(RECOMMENDATION_PAGE).execute();
    rows.push(...page);
    if (page.length < RECOMMENDATION_PAGE) break;
  }
  return rows.sort(
    (a, b) =>
      a.status_changed_at.getTime() - b.status_changed_at.getTime() ||
      a.id.localeCompare(b.id),
  );
}

interface EffortHeroRow {
  readonly research_seconds: number;
  readonly verify_seconds: number;
  readonly understand_seconds: number;
  readonly latest: {
    readonly runId: string;
    readonly research: number;
    readonly verify: number;
    readonly understand: number;
  } | null;
  readonly succeeded_steps: number | null;
  readonly failed_steps: number | null;
  readonly blocked_count: number;
  readonly blocked_sample_steps: number | null;
  readonly avg_cost: number | null;
  readonly avg_tokens: number | null;
  readonly run_count: number;
}

export async function readEffortHero(
  executor: DatabaseExecutor,
  filter: RunFilter,
) {
  const {
    rows: [row],
  } = await sql<EffortHeroRow>`
    with ${counted(filter, 'every_series')},
    costs as (
      select s.resource_id as run_id, sum(coalesce(s.billed_usd, s.estimated_usd))::float8 as cost
      from model_spend s
      join counted k on k.org_id = s.org_id and k.workspace_id = s.workspace_id
        and k.run_id = s.resource_id
      where s.org_id = ${filter.orgId} and s.workspace_id = ${filter.workspaceId}
        and s.resource_type = 'simulation_run' and s.feature = 'simulations' and s.source = 'agent'
      group by s.resource_id
    ), measured as (
      select k.run_id, k.ended_at, k.done, k.workflow_id, t.n as steps,
        p.research_seconds, p.verify_seconds, p.understand_seconds,
        ${TOTAL_TOKENS} as tokens, costs.cost
      from counted k
      left join costs on costs.run_id = k.run_id
      left join lateral ${stepCount('product_touching_steps')} t on true
      left join simulation_judging_passes j on j.org_id = k.org_id
        and j.workspace_id = k.workspace_id and j.run_id = k.run_id
        and j.execution_id = k.execution_id and j.is_current
      left join simulation_judged_phases p on p.org_id = k.org_id
        and p.workspace_id = k.workspace_id and p.run_id = k.run_id
        and p.pass_id = j.id and p.is_current
    ), blocked as (
      select workflow_id from measured where workflow_id is not null
      group by workflow_id having not bool_or(done)
    )
    select coalesce(sum(research_seconds), 0) as research_seconds,
      coalesce(sum(verify_seconds), 0) as verify_seconds,
      coalesce(sum(understand_seconds), 0) as understand_seconds,
      (select jsonb_build_object('runId', run_id, 'research', research_seconds,
        'verify', verify_seconds, 'understand', understand_seconds)
       from measured where research_seconds is not null
       order by ended_at desc, run_id desc limit 1) as latest,
      percentile_cont(0.5) within group (order by steps) filter (where done) as succeeded_steps,
      percentile_cont(0.5) within group (order by steps) filter (where not done) as failed_steps,
      (select count(*)::int from blocked) as blocked_count,
      (select steps from measured join blocked using (workflow_id) where steps is not null
       order by ended_at desc, run_id desc limit 1) as blocked_sample_steps,
      avg(cost) as avg_cost, avg(tokens) as avg_tokens, count(*)::int as run_count
    from measured
  `.execute(executor);
  return row;
}
