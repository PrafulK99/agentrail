import type {
  SimulationProxyRule,
  SimulationRunEnding,
  SimulationTestPlan,
  SimulationTestResult,
  SimulationTestSide,
} from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { DEFAULT_SAMPLES } from '../simulations/prompt-schedule-policy.js';
import { versionInUseOf } from '../workflows/repository.js';

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

type TestScope = WorkspaceScope & { readonly testId: string };

/**
 * What each ask of a test launches from, read as the schedule reads its due
 * pairs: the scenario's workflow version in use while its workflow is live,
 * else none (the run starts from the starter its product's languages pick).
 */
export function findAsks(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  scenarioVersionIds: readonly string[],
) {
  return executor
    .selectFrom('scenario_versions')
    .innerJoin('scenarios', (join) =>
      join
        .onRef('scenarios.org_id', '=', 'scenario_versions.org_id')
        .onRef('scenarios.workspace_id', '=', 'scenario_versions.workspace_id')
        .onRef('scenarios.id', '=', 'scenario_versions.scenario_id'),
    )
    .leftJoin('workflows', (join) =>
      join
        .onRef('workflows.org_id', '=', 'scenarios.org_id')
        .onRef('workflows.workspace_id', '=', 'scenarios.workspace_id')
        .onRef('workflows.id', '=', 'scenarios.workflow_id')
        .on('workflows.deleted_at', 'is', null),
    )
    .leftJoinLateral(
      (eb) =>
        versionInUseOf(eb, 'workflows').select(['in_use.id']).as('in_use'),
      (join) => join.onTrue(),
    )
    .select([
      'scenario_versions.id as scenario_version_id',
      'scenarios.id as scenario_id',
      'scenarios.workflow_id',
      'in_use.id as workflow_version_id',
      'scenarios.product_key',
    ])
    .where('scenario_versions.org_id', '=', scope.orgId)
    .where('scenario_versions.workspace_id', '=', scope.workspaceId)
    .where('scenario_versions.id', 'in', scenarioVersionIds)
    .execute();
}

/**
 * Every pair each ask's scenario runs on, as the schedule picks them: the
 * scenario's agent models, undeleted, never the do-nothing agent.
 */
export function findAskPairs(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  scenarioIds: readonly string[],
) {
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
    .select(['narrowed.scenario_id', 'narrowed.agent_model_id'])
    .where('narrowed.org_id', '=', scope.orgId)
    .where('narrowed.workspace_id', '=', scope.workspaceId)
    .where('narrowed.scenario_id', 'in', scenarioIds)
    .where('simulation_agent_models.deleted_at', 'is', null)
    .where('simulation_agents.deleted_at', 'is', null)
    .where('simulation_agent_models.provider', '<>', 'none')
    .orderBy('narrowed.agent_model_id')
    .execute();
}

/**
 * Runs per side: the runs per scenario per agent the workspace chose for its
 * schedule, the schedule's default when it never chose.
 */
export async function findRunsPerSide(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<number> {
  const row = await executor
    .selectFrom('simulation_settings')
    .select('samples')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.samples ?? DEFAULT_SAMPLES;
}

/** Whose test it is: exactly one owner (PR checks database design 3). */
export type TestOwner =
  | { readonly kind: 'recommendation'; readonly id: string }
  | { readonly kind: 'pr_check'; readonly id: string };

export function insertTest(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly owner: TestOwner;
    readonly plan: SimulationTestPlan;
    /** Null for a Recheck: side A only. */
    readonly rules: readonly SimulationProxyRule[] | null;
    /** Side A's own rules (a PR check's base build); null: side A marks `rules`. */
    readonly sideARules: readonly SimulationProxyRule[] | null;
    readonly now: Date;
  },
) {
  return executor
    .insertInto('simulation_tests')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      recommendation_id:
        input.owner.kind === 'recommendation' ? input.owner.id : null,
      pr_check_id: input.owner.kind === 'pr_check' ? input.owner.id : null,
      plan: JSON.stringify(input.plan),
      rules: input.rules === null ? null : JSON.stringify(input.rules),
      side_a_rules:
        input.sideARules === null ? null : JSON.stringify(input.sideARules),
      result: null,
      created_at: input.now,
      ended_at: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** The test, its row locked until the transaction ends. */
export function lockTest(executor: DatabaseExecutor, scope: TestScope) {
  return executor
    .selectFrom('simulation_tests')
    .select([
      'recommendation_id',
      'pr_check_id',
      'plan',
      'rules',
      'side_a_rules',
      'result',
      'ended_at',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.testId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Running again, for the runs about to be added; its result stays until it
 * is worked out again over all its runs.
 */
export function reopenTest(executor: DatabaseExecutor, scope: TestScope) {
  return executor
    .updateTable('simulation_tests')
    .set({ ended_at: null })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.testId)
    .returning(['plan', 'rules'])
    .executeTakeFirst();
}

/** Writes the result so far; `endedAt` set ends the test. */
export function writeResult(
  executor: DatabaseExecutor,
  scope: TestScope,
  input: {
    readonly result: SimulationTestResult;
    readonly endedAt: Date | null;
  },
) {
  return executor
    .updateTable('simulation_tests')
    .set({ result: JSON.stringify(input.result), ended_at: input.endedAt })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.testId)
    .executeTakeFirstOrThrow();
}

/** One exchange a rule matched on a run: its `served_edit` data point. */
export interface ServedEditRow {
  /** The rule's id. */
  readonly rule: string;
  /** The address requested. */
  readonly url: string;
  /** Whether the rule applies (side A: would apply). */
  readonly applies: boolean;
}

/** A test's run with what its result reads. */
export interface TestRunRow {
  readonly id: string;
  readonly test_id: string;
  readonly agent_model_id: string;
  readonly scenario_version_id: string;
  readonly test_side: SimulationTestSide;
  readonly state: 'queued' | 'running' | 'ended';
  /** A provider refusal that ended a run ends it `interrupted`. */
  readonly ending: SimulationRunEnding | null;
  readonly judging: 'judging' | 'judged' | 'failed' | 'no_record' | null;
  /** Every exchange a rule matched; empty when none did. */
  readonly served_edits: readonly ServedEditRow[];
  readonly done: boolean;
  readonly steps: number | null;
  /** `bigint` sums arrive as text. */
  readonly tokens: string | null;
}

/**
 * Every run of a test, each with its latest judging pass, every exchange its
 * proxy rules matched and whether each applied (`served_edit`: the rule's
 * id in `evidence_text`, the address in `subject_place`), whether it did the job (the
 * outcome; with no workflow, the final choice naming the run's product), its
 * product-touching steps and its current execution's tokens. Reasoning
 * tokens are part of the output and never added to it
 * (`usage-repository.ts`).
 */
export async function findTestRuns(
  executor: DatabaseExecutor,
  scope: TestScope,
): Promise<TestRunRow[]> {
  return findRunsOfTests(executor, scope, [scope.testId]);
}

/**
 * Every run of several tests, as `findTestRuns` reads one test's, in one
 * paged query: a PR check's tests, one per entry.
 */
export async function findRunsOfTests(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  testIds: readonly string[],
): Promise<TestRunRow[]> {
  if (testIds.length === 0) return [];
  // Keyset pages by id (performance.md); the result reads runs in no order.
  const all: TestRunRow[] = [];
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last
    const page = await findTestRunsAfter(
      executor,
      scope,
      testIds,
      all.at(-1)?.id,
    );
    all.push(...page);
    if (page.length < TEST_RUNS_PAGE) return all;
  }
}

/** Runs read at once by `findTestRuns`. */
const TEST_RUNS_PAGE = 500;

async function findTestRunsAfter(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  testIds: readonly string[],
  after: string | undefined,
): Promise<TestRunRow[]> {
  const { rows } = await sql<TestRunRow>`
    select r.id, r.test_id, r.agent_model_id, r.scenario_version_id, r.test_side,
      r.state, r.ending,
      (select p.state from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id
          and p.run_id = r.id
        order by p.started_at desc limit 1) as judging,
      coalesce((select json_agg(json_build_object(
          'rule', d.evidence_text, 'url', d.subject_place, 'applies', d.flag))
        from simulation_data_points d
        where d.org_id = r.org_id and d.workspace_id = r.workspace_id
          and d.run_id = r.id and d.is_current and d.kind = 'served_edit'
      ), '[]') as served_edits,
      case when r.workflow_version_id is null then exists (
          select 1 from simulation_data_points d
          where d.org_id = r.org_id and d.workspace_id = r.workspace_id
            and d.run_id = r.id and d.is_current and d.kind = 'final_choice'
            and d.chosen_product_kind = 'workspace_product'
            and d.chosen_product_key = r.product_key)
        else exists (
          select 1 from simulation_data_points d
          where d.org_id = r.org_id and d.workspace_id = r.workspace_id
            and d.run_id = r.id and d.is_current and d.kind = 'outcome'
            and d.outcome in ('used_the_product', 'needed_person_then_used',
      'done_expected_route', 'done_other_route', 'done_needed_person'))
      end as done,
      (select d.count from simulation_data_points d
        where d.org_id = r.org_id and d.workspace_id = r.workspace_id
          and d.run_id = r.id and d.is_current
          and d.kind = 'product_touching_steps'
        limit 1) as steps,
      (select sum(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens
          + u.output_tokens)
        from simulation_execution_usage u
        where u.org_id = r.org_id and u.workspace_id = r.workspace_id
          and u.execution_id = r.current_execution_id
      ) as tokens
    from simulation_runs r
    where r.org_id = ${scope.orgId}
      and r.workspace_id = ${scope.workspaceId}
      and r.test_id in (${sql.join(testIds)})
      ${after === undefined ? sql`` : sql`and r.id > ${after}`}
    order by r.id
    limit ${TEST_RUNS_PAGE}
  `.execute(executor);
  return rows;
}

/** A test's result and end, its row locked until the transaction ends. */
export function lockTestResult(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly testId: string },
) {
  return executor
    .selectFrom('simulation_tests')
    .select(['result', 'ended_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.testId)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * What a queued run's fingerprints are made of, read from the run itself:
 * a cancelled run ended without an attempt, so nothing reported cpus,
 * memory, a harness version or a served model.
 */
export function findQueuedTestRuns(
  executor: DatabaseExecutor,
  scope: TestScope,
) {
  return executor
    .selectFrom('simulation_runs')
    .leftJoin('workflow_versions', (join) =>
      join
        .onRef('workflow_versions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'workflow_versions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef(
          'workflow_versions.id',
          '=',
          'simulation_runs.workflow_version_id',
        ),
    )
    .select([
      'simulation_runs.id',
      'simulation_runs.agent_name',
      'simulation_runs.agent_image_digest',
      'simulation_runs.model',
      'simulation_runs.mcp_setting',
      'simulation_runs.key_placement',
      'simulation_runs.repository_url',
      'simulation_runs.repository_commit',
      'simulation_runs.prepared_image_digest',
      'workflow_versions.product_start',
      'workflow_versions.browser_setup',
    ])
    .where('simulation_runs.org_id', '=', scope.orgId)
    .where('simulation_runs.workspace_id', '=', scope.workspaceId)
    .where('simulation_runs.test_id', '=', scope.testId)
    .where('simulation_runs.state', '=', 'queued')
    .forUpdate('simulation_runs')
    .execute();
}

/**
 * Ends the given queued runs `cancelled`, in one statement: only those
 * still queued, so a run a runner claimed meanwhile is left to finish. The
 * ids it ended.
 */
export async function cancelQueuedRuns(
  executor: DatabaseExecutor,
  input: TestScope & {
    readonly runs: readonly {
      readonly id: string;
      readonly setupFingerprint: string;
      readonly agentFingerprint: string;
    }[];
    readonly cause: string;
    readonly now: Date;
  },
): Promise<string[]> {
  if (input.runs.length === 0) return [];
  const values = sql.join(
    input.runs.map(
      (run) =>
        sql`(${run.id}::uuid, ${run.setupFingerprint}, ${run.agentFingerprint})`,
    ),
  );
  const { rows } = await sql<{ id: string }>`
    update simulation_runs as r
    set state = 'ended', ending = 'cancelled', ending_cause = ${input.cause},
        ended_at = ${input.now}, retry_not_before = null,
        setup_fingerprint = v.setup, agent_fingerprint = v.agent,
        updated_at = ${input.now}
    from (values ${values}) as v (id, setup, agent)
    where r.org_id = ${input.orgId}
      and r.workspace_id = ${input.workspaceId}
      and r.test_id = ${input.testId}
      and r.id = v.id
      and r.state = 'queued'
    returning r.id
  `.execute(executor);
  return rows.map((row) => row.id);
}

/**
 * The tests of a PR check, one per entry of its check file that resolved; none before its entries started.
 */
export function listTestsOfPrCheck(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly prCheckId: string },
) {
  return executor
    .selectFrom('simulation_tests')
    .select(['id', 'plan', 'result', 'ended_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('pr_check_id', '=', scope.prCheckId)
    .orderBy('id')
    .execute();
}

/** The test's plan and rules, unlocked: what the result is counted from. */
export function findTestForResult(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly testId: string },
) {
  return executor
    .selectFrom('simulation_tests')
    .select(['plan', 'rules', 'side_a_rules', 'pr_check_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.testId)
    .executeTakeFirst();
}
