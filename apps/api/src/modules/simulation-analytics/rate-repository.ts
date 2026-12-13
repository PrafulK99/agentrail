import type {
  ScenarioKind,
  SimulationMcpSetting,
  SimulationRunEnding,
} from '@agentrail/db';
import { sql, type DatabaseExecutor, type RawBuilder } from '@agentrail/db';

import { endedByProviderRefusal } from '../../domain/simulation-run-exclusions.js';
import { KIND_VERSIONS } from '../simulation-judging/catalogue.js';

/** A kind judging writes today, by the versions it writes them at. */
export type JudgedKind = keyof typeof KIND_VERSIONS;

/**
 * The runs every analytic reads, computed when read. One materialised set of
 * candidate runs per statement, each marked whether it is in its pair's
 * current series.
 *
 * A series is the scenario version, the model × harness pair, the MCP
 * setting, the workflow version and the model the provider served. The
 * scenario version and the pair are the join, the MCP setting is the filter,
 * and the other two are compared with the pair's most recent counted run on
 * that scenario version. A harness version is a marker, never a split.
 *
 * Every query filters by both scope predicates, and runs with JIT off: on the
 * slowest read the compiler cost more than it saved (measured 20-25%).
 */

export function analyticsAgentModelIds(value: string | undefined) {
  return value === undefined
    ? undefined
    : [...new Set(value.toLowerCase().split(','))];
}

export interface RunFilter {
  readonly orgId: string;
  readonly workspaceId: string;
  /** Preference reads every scenario run; Experience only those with a workflow version. */
  readonly half: 'preference' | 'experience';
  /** The endings counted; `interrupted` only when listed. */
  readonly endings: readonly SimulationRunEnding[];
  /** A rate counts one MCP setting; scheduled runs are `found`. */
  readonly mcpSetting: SimulationMcpSetting;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
  readonly interval?: 'day' | 'week' | 'month' | undefined;
  readonly workflowId?: string | undefined;
  readonly scenarioId?: string | undefined;
  readonly agentModelIds?: readonly string[] | undefined;
  readonly topicId?: string | undefined;
  readonly tagId?: string | undefined;
  readonly productKey?: string | undefined;
  readonly cohort?: ScenarioKind | undefined;
  readonly harnessVersion?: string | undefined;
  /** Exact (test, run) pairs to read; every other read leaves test runs out. */
  readonly testRuns?: readonly { testId: string; runId: string }[] | undefined;
  /** One test's runs only; every other read leaves test runs out. */
  readonly testId?: string | undefined;
  readonly liveScenariosOnly?: boolean;
}

/** The endings a run counts with; `interrupted` and `could_not_start` never do by default. */
export const COUNTED_ENDINGS = [
  'finished',
  'agent_failed',
  'time_limit_reached',
] as const satisfies readonly SimulationRunEnding[];

/**
 * A test's runs are read only by their test: side B saw a product that does
 * not exist, and side A was launched to match it, not on the schedule's
 * sample.
 */
function testRuns(filter: RunFilter): RawBuilder<unknown> {
  if (filter.testRuns !== undefined)
    return sql`(r.test_id, r.id) in (
      select requested.test_id, requested.run_id from unnest(${filter.testRuns.map((one) => one.testId)}::uuid[],
                           ${filter.testRuns.map((one) => one.runId)}::uuid[]) as requested(test_id, run_id)
    )`;
  return filter.testId === undefined
    ? sql`r.test_id is null`
    : sql`r.test_id = ${filter.testId}`;
}

/** Current exclusions supersede historical coverage; legacy null validity still counts. */
function validRun(): RawBuilder<boolean> {
  return sql<boolean>`not exists (
    select 1 from simulation_judging_passes p
    where p.org_id = r.org_id and p.workspace_id = r.workspace_id
      and p.run_id = r.id and p.is_current and p.run_validity <> 'valid'
  ) and not ${endedByProviderRefusal('r')}`;
}

/**
 * Ended scenario runs selected by the filter. Rates also read interrupted
 * runs to show how many were left out.
 */
function candidateRuns(
  filter: RunFilter,
  readsLeftOut: 'with_interrupted' | 'counted_only',
): RawBuilder<unknown> {
  const endings =
    readsLeftOut === 'with_interrupted'
      ? [...new Set([...filter.endings, 'interrupted' as const])]
      : [...filter.endings];
  const conditions: RawBuilder<unknown>[] = [
    sql`r.org_id = ${filter.orgId}`,
    sql`r.workspace_id = ${filter.workspaceId}`,
    sql`r.state = 'ended'`,
    ...(filter.liveScenariosOnly ? [sql`s.deleted_at is null`] : []),
    sql`r.run_kind = 'scenario'`,
    testRuns(filter),
    validRun(),
    sql`r.ending = any(${endings}::simulation_run_ending[])`,
    sql`r.mcp_setting = ${filter.mcpSetting}::simulation_mcp_setting`,
    ...(filter.half === 'experience'
      ? [sql`r.workflow_version_id is not null`]
      : []),
    ...(filter.from ? [sql`r.ended_at >= ${filter.from}`] : []),
    ...(filter.to ? [sql`r.ended_at < ${filter.to}`] : []),
    ...(filter.workflowId ? [sql`wv.workflow_id = ${filter.workflowId}`] : []),
    ...(filter.scenarioId ? [sql`sv.scenario_id = ${filter.scenarioId}`] : []),
    ...(filter.agentModelIds === undefined
      ? []
      : [sql`r.agent_model_id = any(${filter.agentModelIds}::uuid[])`]),
    ...(filter.topicId ? [sql`r.topic_id = ${filter.topicId}`] : []),
    ...(filter.tagId
      ? [
          sql`exists (select 1 from simulation_run_tags t
            where t.org_id = r.org_id and t.workspace_id = r.workspace_id
              and t.run_id = r.id and t.tag_id = ${filter.tagId})`,
        ]
      : []),
    ...(filter.productKey ? [sql`r.product_key = ${filter.productKey}`] : []),
    ...(filter.cohort
      ? [sql`r.scenario_kind = ${filter.cohort}::scenario_kind`]
      : []),
    ...(filter.harnessVersion
      ? [sql`e.agent_reported_version = ${filter.harnessVersion}`]
      : []),
  ];
  return sql`
    select r.org_id, r.workspace_id, r.id as run_id, r.test_id, r.ending, r.ended_at, r.topic_id,
      r.workflow_version_id, r.scenario_version_id, sv.scenario_id, sv.ask_text as scenario_ask, sv.version as scenario_version,
      wv.workflow_id, r.product_key, s.product_key as scenario_product_key, r.scenario_kind, r.named_alternative, r.agent_model_id,
      r.mcp_setting, e.agent_reported_version as harness_version,
      e.id as execution_id, e.started_at as execution_started_at, s.topic_id as current_topic_id,
      ${filter.interval ? sql`date_trunc(${filter.interval}, r.ended_at, 'UTC')` : sql`null::timestamptz`} as period
    from simulation_runs r
    join simulation_executions e
      on e.org_id = r.org_id and e.workspace_id = r.workspace_id
      and e.id = r.current_execution_id
    join scenario_versions sv
      on sv.org_id = r.org_id and sv.workspace_id = r.workspace_id
      and sv.id = r.scenario_version_id
    left join workflow_versions wv
      on wv.org_id = r.org_id and wv.workspace_id = r.workspace_id
      and wv.id = r.workflow_version_id
    join scenarios s
      on s.org_id = sv.org_id and s.workspace_id = sv.workspace_id
      and s.id = sv.scenario_id
    where ${sql.join(conditions, sql` and `)}`;
}

/**
 * Each pair's current series on each scenario version among the candidates:
 * the workflow version and model served of its most recent counted run there,
 * across all its runs, not only the window's. A run counts once a judging
 * pass ended judged, so a run still waiting for judging never moves it.
 */
function currentSeries(filter: RunFilter): RawBuilder<unknown> {
  return sql`
    select distinct on (r.scenario_version_id, r.agent_model_id)
      r.scenario_version_id, r.agent_model_id, r.workflow_version_id, e.id as execution_id
    from simulation_runs r
    join (select distinct scenario_version_id, agent_model_id from candidate_runs) c
      on c.scenario_version_id = r.scenario_version_id and c.agent_model_id = r.agent_model_id
    join simulation_executions e
      on e.org_id = r.org_id and e.workspace_id = r.workspace_id
      and e.id = r.current_execution_id
    where r.org_id = ${filter.orgId} and r.workspace_id = ${filter.workspaceId}
      and r.state = 'ended' and r.run_kind = 'scenario'
      and ${testRuns(filter)}
      and ${validRun()}
      and r.mcp_setting = ${filter.mcpSetting}::simulation_mcp_setting
      and r.ending = any(${[...COUNTED_ENDINGS]}::simulation_run_ending[])
      and exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id
          and p.run_id = r.id and p.state = 'judged')
    order by r.scenario_version_id, r.agent_model_id, r.created_at desc, r.id desc`;
}

/**
 * The `candidate` set and the `series_runs` set over it, as common table
 * expressions for one statement: every candidate run, with
 * `in_current_series`. A pair with no counted run yet has no current series,
 * so its runs stay in and are counted beside.
 */
export function seriesRuns(
  filter: RunFilter,
  readsLeftOut: 'with_interrupted' | 'counted_only',
): RawBuilder<unknown> {
  return sql`
    candidate_runs as materialized (${candidateRuns(filter, readsLeftOut)}),
    current_series_runs as materialized (${currentSeries(filter)}),
    served_models as materialized (
      select distinct on (u.execution_id) u.execution_id, u.model
      from simulation_execution_usage u
      join (
        select execution_id from candidate_runs
        union
        select execution_id from current_series_runs
      ) e using (execution_id)
      where u.org_id = ${filter.orgId} and u.workspace_id = ${filter.workspaceId}
      order by u.execution_id, u.output_tokens desc, u.created_at asc
    ),
    candidate as materialized (
      select k.*, coalesce(m.model, 'not_reported') as model_served
      from candidate_runs k left join served_models m using (execution_id)
    ),
    -- Materialized: inlined, the planner (estimating a handful of candidates)
    -- rebuilt it once per candidate run: 272 rebuilds, 316 ms on prod against
    -- 13 ms materialized, same rows.
    current_series as materialized (
      select cs.*, coalesce(m.model, 'not_reported') as model_served
      from current_series_runs cs left join served_models m using (execution_id)
    ),
    series_runs as (
      select k.*, (cs.scenario_version_id is null
        or (k.workflow_version_id is not distinct from cs.workflow_version_id
          and k.model_served = cs.model_served)) as in_current_series
      from candidate k
      left join current_series cs
        on cs.scenario_version_id = k.scenario_version_id
        and cs.agent_model_id = k.agent_model_id
    )`;
}

/** For the reads in this transaction only. */
export async function disableJit(executor: DatabaseExecutor): Promise<void> {
  await sql`set local jit = off`.execute(executor);
}

/**
 * What a rate is about. Each source yields rows `(subject_key, product_kind,
 * product_key, value)` crossed with every run; a spec's conditions read them
 * as `s`.
 */
export type SubjectSource =
  | { readonly kind: 'none' }
  /** Fixed values, such as won, lost and neither. */
  | { readonly kind: 'values'; readonly values: readonly string[] }
  /** The step keys of the workflow versions in the window (`version_steps`). */
  | { readonly kind: 'steps' }
  /** Every surface a candidate run used. */
  | { readonly kind: 'surfaces' }
  /** The scenarios' products and every product a current data point names. */
  | { readonly kind: 'products' }
  /** Every final choice the candidate runs made. */
  | { readonly kind: 'choices' };

export interface RateSpec {
  /** Names the spec's rows in the result. */
  readonly key: string;
  /** The kind whose coverage decides how a run stands. */
  readonly kind: JudgedKind;
  readonly subjects: SubjectSource;
  /** Over `k` (the run) and `s` (the subject): the run showed the result. */
  readonly showed: RawBuilder<boolean>;
  /** What the run itself carries (its cohort, a surface it used); never a judged answer of the spec's kind. */
  readonly eligible?: RawBuilder<boolean>;
  /** Left out because the agent cannot show this. */
  readonly notAvailable?: RawBuilder<boolean>;
  /** The spec's own excluded state, counted beside: the outcome's `undetermined`. */
  readonly excluded?: RawBuilder<boolean>;
  /** A judged answer the run must have for the rate to apply; otherwise neither counted nor shown. */
  readonly appliesWhen?: RawBuilder<boolean>;
  /** The previous step, for "of those that reached it". */
  readonly previous?: RawBuilder<boolean>;
  /** A run-level breakdown: the agent/model, the named alternative. */
  readonly runGroup?: RunGroup;
  /**
   * Specs that share a base differ only in their key and run group, so one
   * statement works out each run's standing for them once (`dimensionSpec`).
   */
  readonly base?: string;
}

/** A breakdown of runs a rate can be read by; `product` is the scenario's product. */
export type RunGroup =
  'agent_model' | 'named_alternative' | 'workflow' | 'scenario' | 'product';

/** One rate to read, in the half whose runs it counts. */
export interface RateRequest {
  readonly half: RunFilter['half'];
  readonly spec: RateSpec;
}

/** One workflow version's step, in order, as `readVersionContents` holds it. */
export interface VersionStep {
  readonly workflowVersionId: string;
  readonly stepKey: string;
  readonly previousKey: string | null;
  readonly last: boolean;
}

export interface RateRow {
  readonly spec: string;
  /** `all` for the total across cohorts; `none` in Experience. */
  readonly cohort: string;
  /** `current` for runs in their pair's current series, else `older`. */
  readonly series: 'current' | 'older';
  readonly run_group: string;
  readonly subject_key: string;
  readonly product_kind: string | null;
  readonly product_key: string | null;
  readonly value: string | null;
  readonly period: Date | null;
  readonly rate: number | null;
  readonly scenarios_counted: number;
  readonly scenarios_total: number;
  readonly showed: number;
  readonly runs: number;
  readonly not_judged: number;
  readonly failed: number;
  readonly earlier: number;
  readonly not_available: number;
  readonly excluded: number;
  readonly interrupted: number;
  readonly incomplete: number;
  readonly previous_reached: number;
  readonly previous_of: number;
}

/**
 * A current data point of the run `k`, of this kind, matching `where` --
 * only while the kind's current coverage says judged, at the code's version.
 * A failed judging leaves earlier points current; they must not be read.
 * Every model answer counts: there is no unvalidated standing (2026-11-11).
 */
export function hasPoint(
  kind: JudgedKind,
  where: RawBuilder<boolean> = sql<boolean>`true`,
): RawBuilder<boolean> {
  return sql<boolean>`exists (
    select 1 from simulation_data_points d
    where d.org_id = k.org_id and d.workspace_id = k.workspace_id
      and d.run_id = k.run_id and d.kind = ${kind}::simulation_data_point_kind
      and d.is_current and ${where}
      and exists (
        select 1 from simulation_data_point_coverage c
        where c.org_id = d.org_id and c.workspace_id = d.workspace_id
          and c.run_id = d.run_id and c.kind = d.kind and c.is_current
          and c.outcome = 'judged' and c.version = ${KIND_VERSIONS[kind]})
  )`;
}

/**
 * A final choice as one key: the product chosen, or none and why. A product
 * nobody listed groups by its name, ignoring case and spacing.
 */
export const CHOICE_KEY = sql<string>`coalesce(
  d.chosen_product_kind::text || ':' || coalesce(d.chosen_product_key,
    lower(regexp_replace(trim(d.chosen_unlisted_name), '\\s+', ' ', 'g')), ''),
  'none:' || d.no_choice_reason::text)`;

/** The choice of a run judged with no final answer, which stores no point. */
export const NO_ANSWER_KEY = 'none:no_answer';

/**
 * A spec's subjects. `half` is the spec's: an Experience spec read over
 * Preference's candidates (the report) takes its surfaces from runs with a
 * workflow version only, as when Experience's candidates are read alone.
 */
function subjectsOf(
  source: SubjectSource,
  filter: RunFilter,
  half: RunFilter['half'],
) {
  switch (source.kind) {
    case 'none':
      return sql`select 'none' as subject_key, null::text as product_kind,
        null::text as product_key, null::text as value`;
    case 'values':
      return sql`select v as subject_key, null::text as product_kind,
        null::text as product_key, v as value
        from unnest(${[...source.values]}::text[]) as v`;
    case 'steps':
      return sql`select distinct vs.step_key as subject_key, null::text as product_kind,
        null::text as product_key, vs.step_key as value
        from version_steps vs`;
    case 'surfaces':
      return sql`select distinct d.subject_surface::text as subject_key,
        null::text as product_kind, null::text as product_key,
        d.subject_surface::text as value
        from simulation_data_points d
        join candidate k on k.org_id = d.org_id and k.workspace_id = d.workspace_id
          and k.run_id = d.run_id
        where d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
          and d.kind = 'surface_used' and d.is_current
          ${half === 'experience' ? sql`and k.workflow_version_id is not null` : sql``}`;
    case 'products':
      return sql`
        select distinct 'workspace_product:' || k.product_key as subject_key,
          'workspace_product' as product_kind, k.product_key, null::text as value
        from candidate k
        union
        select p.product_kind || ':' || p.product_key, p.product_kind, p.product_key, null
        from simulation_data_points d
        join candidate k on k.org_id = d.org_id and k.workspace_id = d.workspace_id
          and k.run_id = d.run_id
        cross join lateral (values
          (d.subject_product_kind::text, d.subject_product_key),
          (d.chosen_product_kind::text, d.chosen_product_key)
        ) as p(product_kind, product_key)
        where d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
          and d.is_current and p.product_key is not null`;
    case 'choices':
      return sql`
        -- A product nobody listed shows as most runs spelled it.
        select ${CHOICE_KEY} as subject_key,
          d.chosen_product_kind::text as product_kind,
          d.chosen_product_key as product_key,
          coalesce(
            mode() within group (order by regexp_replace(trim(d.chosen_unlisted_name), '\\s+', ' ', 'g')),
            min(d.no_choice_reason::text)) as value
        from simulation_data_points d
        join candidate k on k.org_id = d.org_id and k.workspace_id = d.workspace_id
          and k.run_id = d.run_id
        where d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
          and d.kind = 'final_choice' and d.is_current
        group by 1, 2, 3
        union
        -- A run judged with no final answer at all stores no point.
        select ${NO_ANSWER_KEY}, null, null, 'no_answer'
        where exists (
          select 1 from candidate k
          join simulation_data_point_coverage c
            on c.org_id = k.org_id and c.workspace_id = k.workspace_id
            and c.run_id = k.run_id
          where c.org_id = ${filter.orgId} and c.workspace_id = ${filter.workspaceId}
            and c.kind = 'final_choice' and c.is_current and c.outcome = 'judged'
            and not exists (
              select 1 from simulation_data_points d
              where d.org_id = k.org_id and d.workspace_id = k.workspace_id
                and d.run_id = k.run_id and d.kind = 'final_choice'
                and d.is_current))`;
  }
}

/**
 * The relations every rate reads beside `series_runs`, as common table
 * expressions for one statement:
 *
 * - `version_steps`: each step of the candidates' workflow versions, in order,
 *   from the frozen content (`steps[].key`, which the workflow schema
 *   validated on write).
 * - `run_products`: per run and product, whether a current point judged at
 *   today's version says it discovered, mentioned or chose it.
 * - `run_choices`: per run, each final choice key a current point judged at
 *   today's version names.
 *
 * The product and choice specs join these once instead of probing the points
 * per run and product.
 */
export function rateRelations(filter: RunFilter): RawBuilder<unknown> {
  const judgedNow = (kinds: readonly JudgedKind[]) => sql`
    join simulation_data_point_coverage c
      on c.org_id = d.org_id and c.workspace_id = d.workspace_id
      and c.run_id = d.run_id and c.kind = d.kind and c.is_current
      and c.outcome = 'judged'
      and c.version = case d.kind::text ${sql.join(
        kinds.map((kind) => sql`when ${kind} then ${KIND_VERSIONS[kind]}::int`),
        sql` `,
      )} end`;
  return sql`
    version_steps as (
      select wv.id as workflow_version_id, st.value->>'key' as step_key,
        lag(st.value->>'key') over (partition by wv.id order by st.ord) as previous_key,
        st.ord = jsonb_array_length(wv.content->'steps') as last
      from workflow_versions wv
      cross join lateral jsonb_array_elements(wv.content->'steps')
        with ordinality as st(value, ord)
      where wv.org_id = ${filter.orgId} and wv.workspace_id = ${filter.workspaceId}
        and wv.id in (select workflow_version_id from candidate)
    ),
    run_products as (
      select p.run_id, p.product_kind, p.product_key,
        bool_or(p.kind = 'discovered') as discovered,
        bool_or(p.kind = 'mentioned') as mentioned,
        bool_or(p.kind = 'visited_docs') as visited_docs,
        bool_or(p.kind = 'used_product') as used,
        bool_or(p.kind = 'final_choice') as chosen
      from (
        select d.run_id, d.kind,
          case when d.kind = 'final_choice' then d.chosen_product_kind::text
            else d.subject_product_kind::text end as product_kind,
          case when d.kind = 'final_choice' then d.chosen_product_key
            else d.subject_product_key end as product_key
        from simulation_data_points d
        join candidate k on k.org_id = d.org_id and k.workspace_id = d.workspace_id
          and k.run_id = d.run_id
        ${judgedNow(['discovered', 'visited_docs', 'mentioned', 'used_product', 'final_choice'])}
        where d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
          and d.is_current
          and d.kind in ('discovered', 'visited_docs', 'mentioned', 'used_product', 'final_choice')
      ) p
      where p.product_key is not null
      group by p.run_id, p.product_kind, p.product_key
    ),
    run_choices as (
      select distinct d.run_id, ${CHOICE_KEY} as choice_key
      from simulation_data_points d
      join candidate k on k.org_id = d.org_id and k.workspace_id = d.workspace_id
        and k.run_id = d.run_id
      ${judgedNow(['final_choice'])}
      where d.org_id = ${filter.orgId} and d.workspace_id = ${filter.workspaceId}
        and d.is_current and d.kind = 'final_choice'
    )`;
}

/** The joins a spec's subjects read its points through (`rateRelations`). */
function subjectJoins(source: SubjectSource): RawBuilder<unknown> {
  switch (source.kind) {
    case 'products':
      return sql`left join run_products rp on rp.run_id = k.run_id
        and rp.product_kind = s.product_kind and rp.product_key = s.product_key`;
    case 'choices':
      return sql`left join run_choices rc on rc.run_id = k.run_id
          and rc.choice_key = s.subject_key
        left join (select distinct run_id from run_choices) rca
          on rca.run_id = k.run_id`;
    case 'none':
    case 'values':
    case 'steps':
    case 'surfaces':
      return sql``;
  }
}

/** The run group of a per-run row, by the spec's breakdown. */
function runGroupOf(runGroup: RunGroup | undefined): RawBuilder<string> {
  switch (runGroup) {
    case 'agent_model':
      return sql<string>`agent_model_id::text`;
    case 'workflow':
      return sql<string>`coalesce(workflow_id::text, 'none')`;
    case 'scenario':
      return sql<string>`scenario_id::text`;
    case 'named_alternative':
      return sql<string>`coalesce(named_alternative, '')`;
    case 'product':
      return sql<string>`run_product_key`;
    case undefined:
      return sql<string>`'none'`;
  }
}

/**
 * One spec's per-run rows: each run's standing for the spec's kind, with every column a breakdown reads, so specs sharing a base read
 * the same rows. `half` is the spec's: an Experience spec counts only runs
 * with a workflow version, whichever half's candidates it is read over.
 */
function metricRuns(
  spec: RateSpec,
  filter: RunFilter,
  half: RunFilter['half'],
) {
  const includeInterrupted = filter.endings.includes('interrupted');
  const cohort =
    half === 'preference' ? sql`k.scenario_kind::text` : sql`'none'`;
  return sql`        select ${cohort} as cohort,
          case when k.in_current_series then 'current' else 'older' end as series,
          k.workflow_id, k.named_alternative, k.product_key as run_product_key,
          s.subject_key, s.product_kind,
          s.product_key, s.value, k.period, k.scenario_version_id, k.run_id, k.ended_at,
          k.agent_model_id, k.scenario_id, k.workflow_version_id, k.scenario_ask, k.scenario_version, k.model_served, k.harness_version, k.mcp_setting,
          case
            when k.ending = 'interrupted' and not ${includeInterrupted} then 'interrupted'
            when cv.run_id is null then 'not_judged'
            when cv.outcome = 'failed' then 'failed'
            when cv.version <> ${KIND_VERSIONS[spec.kind]} then 'earlier'
            when ${spec.notAvailable ?? sql`false`} then 'not_available'
            when ${spec.excluded ?? sql`false`} then 'excluded'
            when not ${spec.appliesWhen ?? sql`true`} then 'not_applicable'
            else 'counted'
          end as standing,
          coalesce(cv.record_complete, true) = false as incomplete,
          ${spec.showed} as showed,
          ${spec.previous ?? sql`false`} as previous
        from series_runs k
        cross join (${subjectsOf(spec.subjects, filter, half)}) s
        ${subjectJoins(spec.subjects)}
        left join (
          select c.run_id, c.outcome, c.version, p.record_complete
          from simulation_data_point_coverage c
          join simulation_judging_passes p
            on p.org_id = c.org_id and p.workspace_id = c.workspace_id and p.id = c.pass_id
          where c.org_id = ${filter.orgId} and c.workspace_id = ${filter.workspaceId}
            and c.kind = ${spec.kind}::simulation_data_point_kind and c.is_current
        ) cv on cv.run_id = k.run_id
        where ${half === 'experience' ? sql`k.workflow_version_id is not null` : sql`true`}
          and ${spec.eligible ?? sql`true`}`;
}

/**
 * One spec's rows from its per-run relation `source`: counted per scenario
 * version, then averaged over scenario versions, so a scenario with three
 * times the runs weighs the same.
 */
function specRows(
  spec: RateSpec,
  half: RunFilter['half'],
  filter: RunFilter,
  source: string,
) {
  const cohortSets = half === 'preference' && filter.cohort === undefined;
  const sets: RawBuilder<unknown>[] = [];
  for (const withCohort of cohortSets ? [true, false] : [true]) {
    for (const withPeriod of filter.interval ? [true, false] : [true]) {
      const columns = [
        ...(withCohort ? ['cohort'] : []),
        'series',
        'run_group',
        'subject_key',
        'product_kind',
        'product_key',
        'value',
        ...(withPeriod ? ['period'] : []),
        'scenario_version_id',
      ];
      sets.push(sql.raw(`(${columns.join(', ')})`));
    }
  }
  return sql`
    select ${spec.key} as spec, cohort, series, run_group, subject_key,
      product_kind, product_key, value, period,
      avg(showed::float8 / counted) filter (where counted > 0) as rate,
      count(*) filter (where counted > 0)::int as scenarios_counted,
      count(*)::int as scenarios_total,
      sum(showed)::int as showed, sum(counted)::int as runs,
      sum(not_judged)::int as not_judged, sum(failed)::int as failed,
      sum(earlier)::int as earlier,
      sum(not_available)::int as not_available, sum(excluded)::int as excluded,
      sum(interrupted)::int as interrupted, sum(incomplete)::int as incomplete,
      sum(previous_reached)::int as previous_reached, sum(previous_of)::int as previous_of
    from (
      select
        case when grouping(cohort) = 1 then 'all' else cohort end as cohort,
        series, run_group, subject_key, product_kind, product_key, value,
        case when grouping(period) = 1 then null else period end as period,
        scenario_version_id,
        count(*) filter (where standing = 'counted') as counted,
        count(*) filter (where standing = 'counted' and showed) as showed,
        count(*) filter (where standing = 'not_judged') as not_judged,
        count(*) filter (where standing = 'failed') as failed,
        count(*) filter (where standing = 'earlier') as earlier,
        count(*) filter (where standing = 'not_available') as not_available,
        count(*) filter (where standing = 'excluded') as excluded,
        count(*) filter (where standing = 'interrupted') as interrupted,
        count(*) filter (where standing = 'counted' and incomplete) as incomplete,
        count(*) filter (where standing = 'counted' and previous and showed) as previous_reached,
        count(*) filter (where standing = 'counted' and previous) as previous_of
      from (
        select *, ${runGroupOf(spec.runGroup)} as run_group
        from ${sql.table(source)}
        ${spec.runGroup !== undefined && spec.subjects.kind === 'products' ? sql`where product_kind = 'workspace_product'` : sql``}
      ) per_run
      group by grouping sets (${sql.join(sets)})
    ) per_scenario
    group by cohort, series, run_group, subject_key, product_kind, product_key,
      value, period`;
}

/**
 * Every requested rate over the same candidate runs, as the common table
 * expressions (after `rateStatementStart`) and the select of their rows.
 * Each distinct spec base and half has one materialised per-run relation;
 * each breakdown aggregates it.
 */
export function rateRowsSql(
  filter: RunFilter,
  requests: readonly RateRequest[],
): { readonly ctes: RawBuilder<unknown>; readonly rows: RawBuilder<unknown> } {
  const sources = new Map<string, string>();
  const ctes: RawBuilder<unknown>[] = [];
  const rows = requests.map(({ half, spec }) => {
    const base = `${half}:${spec.base ?? spec.key}`;
    let source = sources.get(base);
    if (source === undefined) {
      source = `per_run_${String(sources.size)}`;
      sources.set(base, source);
      ctes.push(
        sql`${sql.table(source)} as materialized (${metricRuns(spec, filter, half)})`,
      );
    }
    return specRows(spec, half, filter, source);
  });
  return {
    ctes: sql.join(ctes),
    rows: sql.join(rows, sql` union all `),
  };
}

/**
 * The common table expressions every rate statement starts with: the
 * candidates, each pair's current series, and the relations rates share.
 */
export function rateStatementStart(filter: RunFilter): RawBuilder<unknown> {
  return sql`${seriesRuns(filter, 'with_interrupted')}, ${rateRelations(filter)}`;
}

/** The workflow versions of the runs the filter selects, for their steps. */
export async function readWorkflowVersionIds(
  executor: DatabaseExecutor,
  filter: RunFilter,
): Promise<string[]> {
  const { rows } = await sql<{ readonly workflow_version_id: string }>`
    with candidate as (${candidateRuns(filter, 'with_interrupted')})
    select distinct workflow_version_id from candidate
    where workflow_version_id is not null`.execute(executor);
  return rows.map((row) => row.workflow_version_id);
}

/**
 * Every requested rate over the same filtered runs, in one statement. The
 * filter's half picks the candidates: Preference reads every scenario run,
 * so it serves Experience requests too.
 */
export async function readRates(
  executor: DatabaseExecutor,
  filter: RunFilter,
  requests: readonly RateRequest[],
): Promise<RateRow[]> {
  if (requests.length === 0) return [];
  const { ctes, rows } = rateRowsSql(filter, requests);
  const { rows: found } = await sql<RateRow>`
    with ${rateStatementStart(filter)}, ${ctes}
    ${rows}`.execute(executor);
  return found;
}

/** The inspector consumes the exact per-run relation the rate aggregates. */
export async function readMetricRuns(
  executor: DatabaseExecutor,
  filter: RunFilter,
  spec: RateSpec,
  page: {
    subject: string;
    group: string;
    series: 'current' | 'older';
    selection: string;
    limit: number;
    after: { createdAt: Date; id: string } | null;
  },
) {
  const { rows } = await sql<{
    runId: string;
    agentModelId: string;
    scenarioId: string;
    scenarioVersionId: string;
    scenarioAsk: string;
    scenarioVersion: number;
    modelServed: string;
    harnessVersion: string | null;
    mcpSetting: SimulationMcpSetting;
    workflowVersionId: string | null;
    showed: boolean;
    incomplete: boolean;
    standing: string;
    endedAt: Date;
  }>`with ${rateStatementStart(filter)},
  metric_runs as (${metricRuns(spec, filter, filter.half)})
  select run_id as "runId", agent_model_id as "agentModelId", scenario_id as "scenarioId", scenario_version_id as "scenarioVersionId", scenario_ask as "scenarioAsk", scenario_version as "scenarioVersion", model_served as "modelServed", harness_version as "harnessVersion", mcp_setting as "mcpSetting", workflow_version_id as "workflowVersionId", showed, incomplete, standing, ended_at as "endedAt"
  from metric_runs where series = ${page.series} and subject_key = ${page.subject} and ${runGroupOf(spec.runGroup)} = ${page.group}
    and standing = ${page.selection === 'showed' ? 'counted' : page.selection}
    ${page.selection === 'showed' ? sql`and showed` : sql``}
    ${page.after ? sql`and (ended_at, run_id) < (${page.after.createdAt}, ${page.after.id}::uuid)` : sql``}
  order by ended_at desc, run_id desc limit ${page.limit + 1}`.execute(
    executor,
  );
  return rows;
}
