/**
 * Runs as Recommendations reads them: a counted scheduled scenario run in its pair's current series, with
 * every judged fact the pass keys and words issues
 * from, each only while that kind's judging is current.
 */
import type {
  DatabaseExecutor,
  ScenarioKind,
  SimulationDataPointKind,
  SimulationFailureKind,
  SimulationJudgedProductKind,
  SimulationOutcome,
  SimulationSurface,
} from '@agentrail/db';
import { sql, type RawBuilder } from '@agentrail/db';

import { KIND_VERSIONS } from '../simulation-judging/catalogue.js';
import {
  COUNTED_ENDINGS,
  seriesRuns,
  type RunFilter,
} from './rate-repository.js';
import { DONE } from './metric-specs.js';
import type { FailureRow } from './stuck-groups.js';

export interface PassRun {
  readonly runId: string;
  readonly agentModelId: string;
  /** The current execution's start. */
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly scenarioId: string;
  readonly scenarioVersionId: string;
  readonly scenarioKind: ScenarioKind;
  /** The scenario's product. */
  readonly productKey: string;
  readonly topic: string | null;
  /** The prompt text of the scenario version that ran. */
  readonly askText?: string | null;
  readonly workflowId: string | null;
  readonly workflowVersionId: string | null;
  /** Null when judging failed the outcome or has not judged it at today's version. */
  readonly outcome: SimulationOutcome | null;
  /** The model the provider served, and the agent's reported version. */
  readonly modelServed: string | null;
  readonly harnessVersion: string | null;
  /** Product-touching steps, judged now; null with no workflow version. */
  readonly productTouchingSteps: number | null;
  /** The current execution's tokens: input, cache and output. */
  readonly tokens: number | null;
  readonly stepsReached: readonly {
    readonly stepKey: string;
    readonly alternativeKey: string | null;
  }[];
  readonly failures: readonly {
    readonly seq: number;
    readonly stepKey: string | null;
    readonly surface: SimulationSurface | null;
    readonly failureKind: SimulationFailureKind;
    readonly responseStatus: number | null;
    /** Judging's place as run: a URL, a command, a tool, a method with host and path. */
    readonly subjectPlace: string | null;
    /** Judging's first error line, unmasked. */
    readonly responseText: string | null;
  }[];
  readonly finalChoice: {
    readonly kind: SimulationJudgedProductKind;
    readonly key: string | null;
    readonly unlistedName: string | null;
    readonly seq: number | null;
    readonly quote?: string | null;
  } | null;
  /**
   * Judging answered the final choice at today's version: `finalChoice`
   * null with this false is unknown, not "chose nothing".
   */
  readonly choiceJudged: boolean;
  /**
   * Judging answered the failure kinds at today's version: `failures` empty
   * with this false is unknown, not "nothing failed".
   */
  readonly failuresJudged: boolean;
  /** Judging found the scenario's product named or discovered in the run. */
  readonly namedProduct: boolean;
  /** Undefined for legacy coverage, null for an attempted but unobservable visit. */
  readonly companyHostVisited?: boolean | null;
  /**
   * Judging answered both mentioned and discovered at today's version:
   * `namedProduct` false with this false is unknown, not "never named".
   */
  readonly namedJudged: boolean;
  /** The agent's quoted reason against the scenario's product. */
  readonly reasonAgainst: {
    readonly seq: number | null;
    readonly quote: string | null;
  } | null;
  readonly neededPerson: readonly {
    readonly seq: number | null;
    readonly stepKey: string | null;
  }[];
}

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

type JudgedKind = Extract<
  SimulationDataPointKind,
  | 'outcome'
  | 'step_reached'
  | 'failure_kind'
  | 'product_error'
  | 'company_host_visited'
  | 'reason_against'
  | 'final_choice'
  | 'mentioned'
  | 'discovered'
  | 'needed_person'
  | 'product_touching_steps'
>;

/**
 * The run `k`'s current coverage of `kind` is judged at the code's version:
 * a failed or older judging leaves earlier points current, which must not be
 * read.
 */
function judgedNow(kind: JudgedKind) {
  return sql<boolean>`exists (
    select 1 from simulation_data_point_coverage c
    where c.org_id = k.org_id and c.workspace_id = k.workspace_id
      and c.run_id = k.run_id and c.kind = ${kind}::simulation_data_point_kind
      and c.is_current and c.outcome = 'judged'
      and c.version = ${KIND_VERSIONS[kind]})`;
}

/** The current data points of `kind` for the run `k`, judged now. */
function points(kind: JudgedKind) {
  return sql`from simulation_data_points d
    where d.org_id = k.org_id and d.workspace_id = k.workspace_id
      and d.run_id = k.run_id and d.kind = ${kind}::simulation_data_point_kind
      and d.is_current and ${judgedNow(kind)}`;
}

/** The run `k` has a current coverage row judging ended judged. */
const JUDGED_RUN = sql<boolean>`exists (
  select 1 from simulation_data_point_coverage c
  where c.org_id = k.org_id and c.workspace_id = k.workspace_id
    and c.run_id = k.run_id and c.is_current and c.outcome = 'judged'
    and c.kind <> 'judged_phases')`;

interface PassRunRow {
  readonly test_id: string | null;
  readonly run_id: string;
  readonly agent_model_id: string;
  readonly started_at: Date;
  readonly ended_at: Date;
  readonly scenario_id: string;
  readonly scenario_version_id: string;
  readonly scenario_kind: ScenarioKind;
  readonly product_key: string;
  readonly topic: string | null;
  readonly ask_text: string | null;
  readonly workflow_id: string | null;
  readonly workflow_version_id: string | null;
  readonly outcome: SimulationOutcome | null;
  readonly model_served: string | null;
  readonly harness_version: string | null;
  readonly product_touching_steps: number | null;
  /** `bigint` sums arrive as text. */
  readonly tokens: string | null;
  readonly steps_reached: PassRun['stepsReached'];
  readonly failures: PassRun['failures'];
  readonly final_choice: PassRun['finalChoice'];
  readonly choice_judged: boolean;
  readonly failures_judged: boolean;
  readonly named_product: boolean;
  readonly company_visit_current: boolean;
  readonly company_host_visited: boolean | null;
  readonly named_judged: boolean;
  readonly reason_against: PassRun['reasonAgainst'];
  readonly needed_person: PassRun['neededPerson'];
}

/**
 * The scope's counted scheduled scenario runs that ended since `since`, in
 * their pair's current series, with judged coverage. Our environment never
 * arrives: `could_not_start` and `interrupted` are not counted
 * endings, and a provider refusal that ended a run ends it `interrupted`
 * and unjudged (`endedByProviderRefusal`).
 */
/**
 * Which runs the pass reads: scheduled runs from `since` (to `until`, for a
 * window of measured after you ship), or one test's runs (a Recheck).
 */
export type PassRunWindow =
  | {
      readonly since: Date;
      readonly liveScenariosOnly?: boolean;
      readonly until?: Date;
      /**
       * Runs of every series, not only each pair's current one: a window
       * before a model change must keep the runs of the older model.
       */
      readonly allSeries?: boolean;
    }
  | { readonly testId: string; readonly liveScenariosOnly?: boolean }
  | {
      readonly testRuns: readonly { testId: string; runId: string }[];
      readonly liveScenariosOnly?: boolean;
    };

export async function readPassRuns(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  window: PassRunWindow,
): Promise<(PassRun & { testId: string | null })[]> {
  const { rows } = await sql<PassRunRow>`
    with ${seriesRuns(
      {
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        half: 'preference',
        endings: COUNTED_ENDINGS,
        mcpSetting: 'found',
        ...(window.liveScenariosOnly ? { liveScenariosOnly: true } : {}),
        ...('testId' in window
          ? { testId: window.testId }
          : 'testRuns' in window
            ? { testRuns: window.testRuns }
            : { from: window.since, to: window.until }),
      },
      'counted_only',
    )}
    select k.run_id, k.test_id, k.agent_model_id, k.execution_started_at as started_at, k.ended_at,
      k.scenario_id, k.scenario_version_id, k.scenario_kind,
      k.product_key, t.name as topic, k.scenario_ask as ask_text, k.workflow_id, k.workflow_version_id,
      (select d.outcome ${points('outcome')}) as outcome,
      k.model_served, k.harness_version,
      (select d.count ${points('product_touching_steps')} limit 1)
        as product_touching_steps,
      (select sum(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens
          + u.output_tokens)
        from simulation_execution_usage u
        where u.org_id = k.org_id and u.workspace_id = k.workspace_id
          and u.execution_id = k.execution_id) as tokens,
      coalesce((select json_agg(json_build_object(
          'stepKey', d.subject_step_key,
          'alternativeKey', d.matched_alternative_key)
        order by d.subject_step_key)
        ${points('step_reached')} and d.flag), '[]') as steps_reached,
      coalesce((select json_agg(json_build_object(
          'seq', d.subject_step_seq, 'stepKey', d.subject_step_key,
          'surface', d.subject_surface, 'failureKind', d.failure_kind,
          'responseStatus', d.response_status,
          'subjectPlace', d.subject_place, 'responseText', d.response_text)
        order by d.subject_step_seq)
        ${points('failure_kind')} and d.failure_kind <> 'not_a_problem'
          and not exists (
            select 1 from simulation_data_points classified
            where classified.org_id = d.org_id and classified.workspace_id = d.workspace_id
              and classified.run_id = d.run_id and classified.kind = 'product_error'
              and classified.is_current and ${judgedNow('product_error')}
              and ((classified.event_id is not null and classified.event_id = d.event_id)
                or (d.event_id is null and classified.subject_step_seq = d.subject_step_seq
                  and classified.request_summary = d.subject_place))
              and classified.fault_class in ('agent_mistake', 'expected_gate_cleared', 'protocol_probe')
          )), '[]') as failures,
      (select json_build_object(
          'kind', d.chosen_product_kind, 'key', d.chosen_product_key,
          'unlistedName', d.chosen_unlisted_name, 'seq', d.evidence_seq,
          'quote', d.evidence_text)
        ${points('final_choice')} and d.chosen_product_kind is not null
        limit 1) as final_choice,
      ${judgedNow('final_choice')} as choice_judged,
      exists (
        select 1 from simulation_data_point_coverage c
        where c.org_id = k.org_id and c.workspace_id = k.workspace_id
          and c.run_id = k.run_id and c.kind = 'company_host_visited' and c.is_current
      ) as company_visit_current,
      (select d.subject_host is not null ${points('company_host_visited')} limit 1)
        as company_host_visited,
      ${judgedNow('failure_kind')} as failures_judged,
      (exists (select 1 ${points('mentioned')}
          and d.subject_product_kind = 'workspace_product'
          and d.subject_product_key = k.product_key)
        or exists (select 1 ${points('discovered')}
          and d.subject_product_kind = 'workspace_product'
          and d.subject_product_key = k.product_key)) as named_product,
      (${judgedNow('mentioned')} and ${judgedNow('discovered')}) as named_judged,
      (select json_build_object('seq', d.evidence_seq, 'quote', d.evidence_text)
        ${points('reason_against')} and d.flag
          and d.subject_product_kind = 'workspace_product'
          and d.subject_product_key = k.product_key
        limit 1) as reason_against,
      coalesce((select json_agg(json_build_object(
          'seq', d.subject_step_seq, 'stepKey', d.subject_step_key)
        order by d.subject_step_seq)
        ${points('needed_person')}), '[]') as needed_person
    from series_runs k
    left join topics t on t.org_id = k.org_id
      and t.workspace_id = k.workspace_id and t.id = k.current_topic_id
    where (k.in_current_series
        -- A test's runs all count: they were launched together, so which
        -- model each was served is no reason to leave one out.
        or ${'testId' in window || 'testRuns' in window || window.allSeries === true})
      and ${JUDGED_RUN}
    order by k.ended_at, k.run_id`.execute(executor);
  return rows.map((row) => ({
    runId: row.run_id,
    testId: row.test_id,
    agentModelId: row.agent_model_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    scenarioId: row.scenario_id,
    scenarioVersionId: row.scenario_version_id,
    scenarioKind: row.scenario_kind,
    productKey: row.product_key,
    topic: row.topic,
    askText: row.ask_text,
    workflowId: row.workflow_id,
    workflowVersionId: row.workflow_version_id,
    outcome: row.outcome,
    modelServed: row.model_served,
    harnessVersion: row.harness_version,
    productTouchingSteps: row.product_touching_steps,
    tokens: row.tokens === null ? null : Number(row.tokens),
    stepsReached: row.steps_reached,
    failures: row.failures,
    finalChoice: row.final_choice,
    choiceJudged: row.choice_judged,
    failuresJudged: row.failures_judged,
    namedProduct: row.named_product,
    ...(row.company_visit_current
      ? { companyHostVisited: row.company_host_visited }
      : {}),
    namedJudged: row.named_judged,
    reasonAgainst: row.reason_against,
    neededPerson: row.needed_person,
  }));
}

/** The run `k` got the job done, judged now. */
export const DONE_RUN = sql<boolean>`exists (
  select 1 from simulation_data_points d
  where d.org_id = k.org_id and d.workspace_id = k.workspace_id
    and d.run_id = k.run_id and d.kind = 'outcome' and d.is_current
    and d.outcome = any(${[...DONE]}::simulation_outcome[])
    and ${judgedNow('outcome')})`;

/** The run `k` reached the job (done, or didn't get there), judged now. */
const REACHED_RUN = sql<boolean>`exists (
  select 1 from simulation_data_points d
  where d.org_id = k.org_id and d.workspace_id = k.workspace_id
    and d.run_id = k.run_id and d.kind = 'outcome' and d.is_current
    and d.outcome = any(${[...DONE, 'didnt_get_there']}::simulation_outcome[])
    and ${judgedNow('outcome')})`;

/** The run `k`'s current count of a step kind, judged now; no row when judging has none. */
export function stepCount(
  kind: 'product_touching_steps' | 'steps_after_dead_end' | 'repeated_steps',
) {
  return sql`(
    select d.count as n from simulation_data_points d
    where d.org_id = k.org_id and d.workspace_id = k.workspace_id
      and d.run_id = k.run_id and d.kind = ${kind}::simulation_data_point_kind
      and d.is_current
      and exists (
        select 1 from simulation_data_point_coverage c
        where c.org_id = d.org_id and c.workspace_id = d.workspace_id
          and c.run_id = d.run_id and c.kind = d.kind and c.is_current
          and c.outcome = 'judged' and c.version = ${KIND_VERSIONS[kind]})
  )`;
}

/** The breakdowns effort is read by, in the order the report gives them. */
export const EFFORT_DIMENSIONS = [
  'workflow',
  'scenario',
  'agent_model',
] as const;
export type EffortDimension = (typeof EFFORT_DIMENSIONS)[number];

function effortGroup(dimension: EffortDimension) {
  return dimension === 'workflow'
    ? sql`k.workflow_id::text`
    : dimension === 'scenario'
      ? sql`k.scenario_id::text`
      : sql`k.agent_model_id::text`;
}

/**
 * Over `series_runs`, as common table expressions for one statement: the
 * counted runs in their pair's current series with a workflow version
 * (`effort_runs`), the done ones with their three step counts (`step_runs`),
 * and the ones that reached the job (`reached_runs`). `filter.endings` are
 * the counted endings, so candidates read with interrupted runs serve too.
 */
export function effortRelations(filter: RunFilter): RawBuilder<unknown> {
  return sql`
    effort_runs as (
      select * from series_runs k
      where k.in_current_series and k.workflow_version_id is not null
        and k.ending = any(${[...filter.endings]}::simulation_run_ending[])
    ),
    step_runs as materialized (
      select k.agent_model_id, k.workflow_id, k.scenario_id,
        t.n as steps, dead.n as after_dead_end, rep.n as repeated
      from effort_runs k
      cross join lateral ${stepCount('product_touching_steps')} t
      cross join lateral ${stepCount('steps_after_dead_end')} dead
      cross join lateral ${stepCount('repeated_steps')} rep
      where ${DONE_RUN}
    ),
    reached_runs as materialized (
      select k.org_id, k.workspace_id, k.run_id, k.agent_model_id,
        k.workflow_id, k.scenario_id, ${DONE_RUN} as done
      from effort_runs k
      where ${REACHED_RUN}
    )`;
}

/**
 * Steps rows for each breakdown, over `step_runs`: the medians
 * of product steps, steps after a dead end and repeated changes over done
 * runs in the current series, each over its own per-run values. No shortest
 * path and no extra steps.
 */
export function stepsRowsSql(
  dimensions: readonly EffortDimension[],
): RawBuilder<StepsRow> {
  return sql.join(
    dimensions.map(
      (dimension) => sql`
    select ${dimension}::text as dimension, k.agent_model_id::text as agent_model_id,
      ${effortGroup(dimension)} as group_key, count(*)::int as done_runs,
      percentile_cont(0.5) within group (order by steps) as median_steps,
      percentile_cont(0.5) within group (order by after_dead_end) as median_steps_after_dead_end,
      percentile_cont(0.5) within group (order by repeated) as median_repeated_steps
    from step_runs k group by k.agent_model_id, ${effortGroup(dimension)}`,
    ),
    sql` union all `,
  );
}

/**
 * Tokens rows for each breakdown, over `reached_runs`: the
 * current attempt's usage summed over reached runs in the current series,
 * with the done runs to divide it by.
 */
export function tokensRowsSql(
  dimensions: readonly EffortDimension[],
): RawBuilder<TokensRow> {
  return sql.join(
    dimensions.map(
      (dimension) => sql`
    select ${dimension}::text as dimension, k.agent_model_id::text as agent_model_id,
      ${effortGroup(dimension)} as group_key,
      count(distinct k.run_id)::int as reached_runs,
      count(distinct k.run_id) filter (where k.done)::int as done_runs,
      count(u.id)::int as usage_rows,
      coalesce(sum(u.input_tokens), 0)::text as input_tokens,
      coalesce(sum(u.cache_read_tokens), 0)::text as cache_read_tokens,
      coalesce(sum(u.cache_write_tokens), 0)::text as cache_write_tokens,
      coalesce(sum(u.output_tokens), 0)::text as output_tokens,
      case when bool_and(u.reasoning_tokens is not null)
        then sum(u.reasoning_tokens)::text end as reasoning_tokens,
      case when bool_and(u.cost is not null)
        then trim_scale(sum(u.cost))::text end as cost
    from reached_runs k
    join simulation_runs r on r.org_id = k.org_id and r.workspace_id = k.workspace_id
      and r.id = k.run_id
    left join simulation_execution_usage u on u.org_id = r.org_id
      and u.workspace_id = r.workspace_id and u.execution_id = r.current_execution_id
    group by k.agent_model_id, ${effortGroup(dimension)}`,
    ),
    sql` union all `,
  );
}

/**
 * The current `failure_kind` rows of counted runs in the current series,
 * judged now, with the alternative each run matched on the
 * failure's step, over `effort_runs`.
 */
export const FAILURE_ROWS = sql<FailureRow>`
    select k.run_id as "runId", k.agent_model_id::text as "agentModelId",
      k.product_key as "productKey",
      k.workflow_version_id as "workflowVersionId", d.subject_step_seq as seq,
      d.subject_step_key as "stepKey", d.subject_surface as surface,
      d.failure_kind as "failureKind", d.response_status as "responseStatus",
      d.error_code as "errorCode", d.subject_place as "subjectPlace",
      d.response_text as "responseText",
      (select s.matched_alternative_key from simulation_data_points s
       where s.org_id = d.org_id and s.workspace_id = d.workspace_id
         and s.run_id = d.run_id and s.kind = 'step_reached' and s.is_current
         and s.subject_step_key = d.subject_step_key
         and ${judgedNow('step_reached')}) as "matchedAlternativeKey"
    from effort_runs k
    join simulation_data_points d on d.org_id = k.org_id
      and d.workspace_id = k.workspace_id and d.run_id = k.run_id
    where d.kind = 'failure_kind' and d.is_current
      and ${judgedNow('failure_kind')}`;

export interface StepsRow {
  readonly dimension: EffortDimension;
  readonly agent_model_id: string;
  readonly group_key: string;
  readonly done_runs: number;
  readonly median_steps: number;
  /** Every step after a failure on a company surface the agent never got past. */
  readonly median_steps_after_dead_end: number;
  /** A change repeated after it already succeeded. */
  readonly median_repeated_steps: number;
}

export interface TokensRow {
  readonly dimension: EffortDimension;
  readonly agent_model_id: string;
  readonly group_key: string;
  readonly reached_runs: number;
  readonly done_runs: number;
  readonly usage_rows: number;
  readonly input_tokens: string;
  readonly cache_read_tokens: string;
  readonly cache_write_tokens: string;
  readonly output_tokens: string;
  /** Null when any row reported none. */
  readonly reasoning_tokens: string | null;
  /** Null unless every row is priced. */
  readonly cost: string | null;
}

export interface ReasonAgainstQuote {
  readonly id: string;
  readonly runId: string;
  readonly agentModelId: string;
  readonly productKind: 'workspace_product' | 'competitor';
  readonly productKey: string;
  readonly endedAt: Date;
  readonly seq: number | null;
  readonly quote: string | null;
}

/**
 * The products' current reasons against, judged now, newest run first,
 * after the cursor: those against any of `keys`, or with no
 * keys, against every product of the kind. Reads `limit + 1` so the caller knows whether a next
 * page exists.
 */
export async function readReasonAgainstQuotes(
  executor: DatabaseExecutor,
  filter: RunFilter,
  page: {
    readonly product: {
      readonly kind: 'workspace_product' | 'competitor';
      readonly keys: readonly string[] | undefined;
    };
    readonly limit: number;
    readonly after: { readonly endedAt: Date; readonly id: string } | null;
  },
): Promise<ReasonAgainstQuote[]> {
  const { rows } = await sql<ReasonAgainstQuote>`
    with ${seriesRuns(filter, 'counted_only')}
    select d.id, k.run_id as "runId", k.agent_model_id::text as "agentModelId",
      d.subject_product_kind as "productKind", d.subject_product_key as "productKey",
      k.ended_at as "endedAt", d.evidence_seq as seq, d.evidence_text as quote
    from series_runs k
    join simulation_data_points d on d.org_id = k.org_id
      and d.workspace_id = k.workspace_id and d.run_id = k.run_id
    where k.in_current_series and d.kind = 'reason_against' and d.is_current
      and d.flag and ${judgedNow('reason_against')}
      and d.subject_product_kind = ${page.product.kind}::simulation_judged_product_kind
      ${page.product.keys === undefined ? sql`` : sql`and d.subject_product_key = any(${[...page.product.keys]}::text[])`}
      ${page.after ? sql`and (k.ended_at, d.id) < (${page.after.endedAt}, ${page.after.id}::uuid)` : sql``}
    order by k.ended_at desc, d.id desc
    limit ${page.limit + 1}`.execute(executor);
  return rows;
}
