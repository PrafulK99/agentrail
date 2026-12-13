import type {
  ScenarioKind,
  SimulationAskType,
  SimulationExecution,
  SimulationGateRun,
  SimulationJudgingStatus,
  SimulationKeyPlacement,
  SimulationMcpSetting,
  SimulationRunEnding,
  SimulationRunKind,
  SimulationSurface,
  SimulationTestSide,
} from '@agentrail/contracts';
import {
  sql,
  type BrandEntityKind,
  type Database,
  type DatabaseExecutor,
  type ExpressionBuilder,
  type WorkflowBrowserSetup,
} from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import { containsPattern } from '../../domain/like-pattern.js';
import type { PageWindow } from '../../domain/page-number.js';
import {
  endedByPersonaFailure,
  endedByProviderRefusal,
  neverReachedModel,
} from '../../domain/simulation-run-exclusions.js';
import { isJobAsk } from '../simulation-judging/validity.js';
import { reconcileRunLedger } from './run-ledger.js';
import type { RunStatusColumns } from './run-status.js';
import type { PreparedCode } from './starting-code.js';

/**
 * Kysely queries over `simulation_runs`. Every lifecycle mutation names the
 * state it expects to find, so a transition that has already happened writes
 * nothing rather than writing it twice.
 *
 * The shared `buildStatusChange` builder is not used here: these rows carry
 * `state`, `ending`, `ending_cause` and `ended_at` rather than the
 * `status`/`status_changed_at`/`status_changed_by` triple that builder emits,
 * because a run's ending needs a cause and a run has no per-transition actor.
 * The rule the builder exists to enforce still holds -- a complete field set,
 * written by one named mutation, against an expected current state.
 */

export interface RunInsert {
  readonly orgId: string;
  readonly workspaceId: string;
  /** Null when no person launched it. */
  readonly createdBy: string | null;
  readonly promptText: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly agentImageDigest: string;
  readonly agentModelId: string;
  readonly provider: string;
  readonly model: string;
  /** Null is an empty project. */
  readonly code: PreparedCode | null;
  readonly timeBudgetSeconds: number;
  readonly runKind: SimulationRunKind;
  readonly gateRun: SimulationGateRun | null;
  readonly scenarioVersionId: string | null;
  readonly workflowVersionId: string | null;
  readonly brandVaultVersionId: string | null;
  /** The cohort, copied from the scenario as it stands at launch. */
  readonly productKey: string | null;
  readonly scenarioKind: ScenarioKind | null;
  readonly topicId: string | null;
  readonly namedAlternative: string | null;
  readonly mcpSetting: SimulationMcpSetting;
  /** Null when the run is given no key. */
  readonly keyPlacement: SimulationKeyPlacement | null;
  /** Optional batch identifier grouping runs launched together. */
  readonly batchId?: string | null;
  /** Intended product surface frozen at launch (workflow's or standalone scenario's). */
  readonly targetSurface?: SimulationSurface | null;
  /** Whether this run uses an organization BYOK model key (frozen at launch). */
  readonly usesByok?: boolean;
  /** Frozen organization BYOK provider credential id, when `usesByok` is true. */
  readonly byokProviderCredentialId?: string | null;
  /** The test and side a test run belongs to; null for every other run. */
  readonly test: {
    readonly id: string;
    readonly side: SimulationTestSide;
  } | null;
  readonly now: Date;
}

/**
 * Makes one workspace's launches of runs the schedule counts -- scenario runs
 * finding the MCP server, outside any test -- go one after another until the
 * transaction ends. The schedule's launch reads again what is still due
 * under it, so a run another launch is writing is counted before more are
 * written. The scheduled launch and a journey alert's replay take it. The
 * job's `concurrency: 1` already keeps two ticks apart while Inngest waits on
 * them; this also holds when a tick Inngest gave up on is still running as
 * its retry starts. A person's Run now and Bulk Run take it too, then the
 * organization's `org-execution-quota` advisory lock; no launch locks the
 * organization's row (commit 50b1b3ef1). Bulk Run also looks up and writes
 * each batch under this workspace lock.
 */
export async function lockScenarioRunLaunches(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`scenario-run-launches:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    executor,
  );
}

/**
 * One statement for every run a launch writes, one per agent/model.
 */
export function insertRuns(
  executor: DatabaseExecutor,
  runs: readonly RunInsert[],
) {
  return executor
    .insertInto('simulation_runs')
    .values(
      runs.map((input) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        created_by: input.createdBy,
        prompt_text: input.promptText,
        agent_id: input.agentId,
        agent_name: input.agentName,
        agent_image_digest: input.agentImageDigest,
        agent_model_id: input.agentModelId,
        provider: input.provider,
        model: input.model,
        starter_repository_id: input.code?.starterId ?? null,
        repository_url: input.code?.url ?? null,
        repository_revision: input.code?.ref ?? null,
        repository_commit: input.code?.commit ?? null,
        prepared_image_reference: input.code?.imageReference ?? null,
        prepared_image_digest: input.code?.imageDigest ?? null,
        time_budget_seconds: input.timeBudgetSeconds,
        run_kind: input.runKind,
        gate_run: input.gateRun,
        scenario_version_id: input.scenarioVersionId,
        workflow_version_id: input.workflowVersionId,
        brand_vault_version_id: input.brandVaultVersionId,
        product_key: input.productKey,
        scenario_kind: input.scenarioKind,
        topic_id: input.topicId,
        named_alternative: input.namedAlternative,
        mcp_setting: input.mcpSetting,
        key_placement: input.keyPlacement,
        batch_id: input.batchId ?? null,
        target_surface: input.targetSurface ?? null,
        uses_byok: input.usesByok ?? false,
        byok_provider_credential_id: input.byokProviderCredentialId ?? null,
        test_id: input.test?.id ?? null,
        test_side: input.test?.side ?? null,
        state: 'queued' as const,
        ending: null,
        ending_cause: null,
        ended_at: null,
        current_execution_id: null,
        created_at: input.now,
        updated_at: input.now,
      })),
    )
    .returning([
      'id',
      'org_id',
      'workspace_id',
      'agent_name',
      'agent_image_digest',
      'provider',
      'model',
      'repository_url',
      'repository_revision',
      'repository_commit',
      'prepared_image_digest',
    ])
    .execute();
}

export interface ClaimableRun {
  readonly id: string;
  readonly org_id: string;
  readonly workspace_id: string;
  readonly prompt_text: string;
  readonly agent_id: string;
  readonly agent_image_digest: string;
  readonly provider: string;
  readonly model: string;
  readonly prepared_image_reference: string | null;
  readonly prepared_image_digest: string | null;
  readonly repository_commit: string | null;
  readonly time_budget_seconds: number;
  readonly run_kind: SimulationRunKind;
  readonly workflow_version_id: string | null;
  readonly brand_vault_version_id: string | null;
  /** The product the run is about, frozen at launch; null on a baseline. */
  readonly product_key: string | null;
  readonly mcp_setting: SimulationMcpSetting;
  readonly key_placement: SimulationKeyPlacement | null;
  readonly target_surface: SimulationSurface | null;
  readonly byok_provider_credential_id: string | null;
  readonly test_id: string | null;
  readonly test_side: SimulationTestSide | null;
  /** The run's browser (`runBrowserSetup`): its workflow's, else its scenario's. */
  readonly browser_setup: WorkflowBrowserSetup | null;
}

/**
 * Queued runs belonging to an undeleted workspace of an active organization,
 * whether immediately claimable or backed off behind `retry_not_before`.
 * Used by the prompt schedule queue cap so deferred retries still count as
 * outstanding work and never trigger duplicate launches.
 */
export function activeQueuedRuns(
  eb: ExpressionBuilder<Database, 'simulation_runs'>,
) {
  return eb.and([
    eb('simulation_runs.state', '=', 'queued'),
    eb.exists(
      eb
        .selectFrom('workspaces')
        .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
        .select(sql`1`.as('present'))
        .whereRef('workspaces.org_id', '=', 'simulation_runs.org_id')
        .whereRef('workspaces.id', '=', 'simulation_runs.workspace_id')
        .where('workspaces.deleted_at', 'is', null)
        .where('organizations.status', '=', 'active'),
    ),
  ]);
}

function retryDue(
  eb: ExpressionBuilder<Database, 'simulation_runs'>,
  now: Date,
) {
  return eb.or([
    eb('simulation_runs.retry_not_before', 'is', null),
    eb('simulation_runs.retry_not_before', '<=', now),
  ]);
}

/**
 * The runs a runner can claim right now: waiting, due (`retry_not_before` is
 * null or reached), in an undeleted workspace of an active organization. A run
 * left waiting when its workspace was deleted, its organization disabled, or
 * its capacity retry backoff not yet reached is never claimed.
 */
export function claimableRuns(
  eb: ExpressionBuilder<Database, 'simulation_runs'>,
  now: Date,
) {
  return eb.and([activeQueuedRuns(eb), retryDue(eb, now)]);
}

/**
 * The waiting runs to start now, locked for this transaction and skipping any
 * row another claim already holds.
 *
 * Runs given a workspace's test key run side by side like any others: they
 * share one test account, but a state read counts only an item this run made
 * (its id in a response to the agent's own write, `workflow-evaluation.ts`),
 * so another run's item is never this run's work.
 *
 * **The order:** the workspace with the fewest runs in progress, by each
 * queued run's place in its own workspace's queue added to that workspace's
 * count; then the oldest. Within a workspace its gate runs come first,
 * because its workflow version waits on them, but they never jump another
 * workspace's queue: one company's gates don't hold every other company's
 * scenarios (the user, 2026-11-09). A workspace that queues a batch of 1,500
 * gets its second run only after every other workspace has its first. Window
 * functions can't sit under `for update`, so the rank is in a CTE and the
 * lock is on the outer select.
 *
 * `skip locked` is what lets several runner hosts claim at the same instant
 * without waiting on each other's rows: a row another transaction has taken
 * is stepped over rather than queued behind. A row this returns is ours until the
 * transaction commits, which is what makes "write an execution, point the run
 * at it" safe without a second lock. The lock is taken on `simulation_runs`
 * alone: the workspace and organization are checked through `exists`, so they
 * are not locked too.
 *
 * Accepting or dispatching work requires an undeleted workspace and an active
 * organization, per `agentrail/packages/db/AGENTS.md`. This is the dispatch half.
 *
 * `state = 'queued'` is checked again on the row being locked: `ranked` reads
 * a snapshot, and a run another claim took since then is rechecked when its
 * lock is released, so it is skipped instead of handed out twice.
 *
 * **Runs wait for a renewed sign-in** (`waitsForSignIn`): they stay
 * queued, their budget not started, until getting in saves the state.
 */
export function claimQueuedRuns(
  executor: DatabaseExecutor,
  limit: number,
  now: Date = new Date(),
): Promise<ClaimableRun[]> {
  return (
    executor
      .with('ranked', (db) =>
        db
          .selectFrom('simulation_runs')
          .select([
            'simulation_runs.id',
            'simulation_runs.org_id',
            'simulation_runs.workspace_id',
            'simulation_runs.created_at',
            sql<number>`row_number() over (partition by simulation_runs.org_id, simulation_runs.workspace_id order by (simulation_runs.run_kind = 'gate') desc, simulation_runs.created_at)`.as(
              'rank_in_workspace',
            ),
          ])
          .where((eb) => claimableRuns(eb, now)),
      )
      .with('in_progress', (db) =>
        db
          .selectFrom('simulation_runs')
          .select(['org_id', 'workspace_id', sql<number>`count(*)`.as('n')])
          .where('state', '=', 'running')
          .groupBy(['org_id', 'workspace_id']),
      )
      // Each run's place in the claim's order.
      .with('placed', (db) =>
        db
          .selectFrom('ranked')
          .leftJoin('in_progress', (join) =>
            join
              .onRef('in_progress.org_id', '=', 'ranked.org_id')
              .onRef('in_progress.workspace_id', '=', 'ranked.workspace_id'),
          )
          .select([
            'ranked.id',
            sql<number>`coalesce(in_progress.n, 0) + ranked.rank_in_workspace`.as(
              'place',
            ),
          ]),
      )
      .selectFrom('simulation_runs')
      .innerJoin('placed', 'placed.id', 'simulation_runs.id')
      .select([
        'simulation_runs.id',
        'simulation_runs.org_id',
        'simulation_runs.workspace_id',
        'simulation_runs.prompt_text',
        'simulation_runs.agent_id',
        'simulation_runs.agent_image_digest',
        'simulation_runs.provider',
        'simulation_runs.model',
        'simulation_runs.prepared_image_reference',
        'simulation_runs.prepared_image_digest',
        'simulation_runs.repository_commit',
        'simulation_runs.time_budget_seconds',
        'simulation_runs.run_kind',
        'simulation_runs.workflow_version_id',
        'simulation_runs.brand_vault_version_id',
        'simulation_runs.product_key',
        'simulation_runs.mcp_setting',
        'simulation_runs.key_placement',
        'simulation_runs.target_surface',
        'simulation_runs.byok_provider_credential_id',
        'simulation_runs.test_id',
        'simulation_runs.test_side',
        runBrowserSetup.as('browser_setup'),
      ])
      .where('simulation_runs.state', '=', 'queued')
      .where((eb) => retryDue(eb, now))
      .where(sql<boolean>`not ${waitsForSignIn}`)
      .orderBy('placed.place')
      .orderBy('simulation_runs.created_at')
      .limit(limit)
      .forUpdate('simulation_runs')
      .skipLocked()
      .execute()
  );
}

/**
 * A run's browser: its workflow version's
 * when it has one -- where null is a browser turned off -- and its
 * scenario's when it has none. Joined on the run row's own predicates.
 */
export const runBrowserSetup = sql<WorkflowBrowserSetup | null>`(case
  when simulation_runs.workflow_version_id is not null then (
    select browser_version.browser_setup from workflow_versions browser_version
    where browser_version.org_id = simulation_runs.org_id
      and browser_version.workspace_id = simulation_runs.workspace_id
      and browser_version.id = simulation_runs.workflow_version_id)
  else (
    select browser_scenario.browser_setup from scenario_versions browser_ask
    join scenarios browser_scenario
      on browser_scenario.org_id = browser_ask.org_id
      and browser_scenario.workspace_id = browser_ask.workspace_id
      and browser_scenario.id = browser_ask.scenario_id
    where browser_ask.org_id = simulation_runs.org_id
      and browser_ask.workspace_id = simulation_runs.workspace_id
      and browser_ask.id = simulation_runs.scenario_version_id)
end)`;

/**
 * Whether a run waits for its sign-in to be renewed: it
 * starts on a test account, or at sign up (which signs in with the login
 * getting in made, never making a second account), with a browser, so it
 * signs in, and a web app of
 * its own product -- one whose live `belongs_to` names the run's product,
 * or the company, whose surfaces every product shares -- holds a live login
 * of ours (made by brand discovery) with no saved state, cleared as stale or
 * never saved. A run never signs in with our password: getting in renews
 * it. Read from the vault's live facts, since which web app a run signs in
 * to is read from its snapshot only after the claim: a product with two web
 * apps waits while either login of ours has no state. A customer's login
 * with no state is not waited for: runs sign in to it the one-page way.
 */
export const waitsForSignIn = sql<boolean>`(exists (
  select 1 from workflow_versions sign_in_version
  where sign_in_version.org_id = simulation_runs.org_id
    and sign_in_version.workspace_id = simulation_runs.workspace_id
    and sign_in_version.id = simulation_runs.workflow_version_id
    and sign_in_version.product_start in ('test_account', 'sign_up')
    and sign_in_version.browser_setup is not null
) and exists (
  select 1 from simulation_test_credentials renewed
  join brand_entities renewed_surface
    on renewed_surface.org_id = renewed.org_id
    and renewed_surface.workspace_id = renewed.workspace_id
    and renewed_surface.id = renewed.surface_entity_id
  join brand_facts renewed_owner
    on renewed_owner.org_id = renewed.org_id
    and renewed_owner.workspace_id = renewed.workspace_id
    and renewed_owner.entity_id = renewed.surface_entity_id
  join brand_entities renewed_owner_entity
    on renewed_owner_entity.org_id = renewed_owner.org_id
    and renewed_owner_entity.workspace_id = renewed_owner.workspace_id
    and renewed_owner_entity.id = renewed_owner.value_entity_id
  where renewed.org_id = simulation_runs.org_id
    and renewed.workspace_id = simulation_runs.workspace_id
    and renewed.deleted_at is null
    and renewed.made_in_attempt_id is not null
    and renewed.kind in ('login', 'emailed_code')
    and renewed.browser_state is null
    and renewed_surface.kind = 'web_app'
    and renewed_owner.attribute = 'belongs_to'
    and renewed_owner.status = 'live'
    and (renewed_owner_entity.kind = 'company'
      or (renewed_owner_entity.kind = 'product'
        and renewed_owner_entity.key = simulation_runs.product_key))
))`;

/**
 * The runs a runner host would hold a slot for now: each running one, and
 * each waiting one a claim would hand out (not one waiting for its sign-in
 * to be renewed). Across every workspace, like the claim it counts for: it
 * reads no run's contents, only how many.
 */
export async function countRunnerRuns(
  executor: DatabaseExecutor,
  now: Date = new Date(),
): Promise<{
  readonly running: number;
  readonly waiting: number;
  readonly oldest: Date | null;
}> {
  const queuedAt = sql<Date>`greatest(
    coalesce((
      select max(attempt.ended_at) from simulation_executions attempt
      where attempt.org_id = simulation_runs.org_id
        and attempt.workspace_id = simulation_runs.workspace_id
        and attempt.run_id = simulation_runs.id
    ), simulation_runs.created_at),
    coalesce(simulation_runs.retry_not_before, '-infinity'::timestamptz)
  )`;
  const row = await executor
    .selectFrom('simulation_runs')
    .select((eb) => [
      eb.fn
        .countAll<string>()
        .filterWhere('simulation_runs.state', '=', 'running')
        .as('running'),
      eb.fn
        .countAll<string>()
        .filterWhere((inner) =>
          inner.and([claimableRuns(inner, now), inner.not(waitsForSignIn)]),
        )
        .as('waiting'),
      sql<Date | null>`min(${queuedAt}) filter (where ${claimableRuns(eb, now)} and not ${waitsForSignIn})`.as(
        'oldest',
      ),
    ])
    .where((eb) =>
      eb.or([
        claimableRuns(eb, now),
        eb('simulation_runs.state', '=', 'running'),
      ]),
    )
    .executeTakeFirstOrThrow();
  return {
    running: Number(row.running),
    waiting: Number(row.waiting),
    oldest: row.oldest,
  };
}

/**
 * Point each claimed run at the attempt that now owns it, in one statement.
 *
 * `state = 'queued'` is repeated in the predicate although the rows are
 * already locked: the lock proves nobody else is writing them, not that they
 * were still waiting when we read them.
 */
export async function markRunsRunning(
  executor: DatabaseExecutor,
  input: {
    readonly assignments: ReadonlyArray<{
      readonly orgId: string;
      readonly workspaceId: string;
      readonly runId: string;
      readonly executionId: string;
    }>;
    readonly now: Date;
  },
): Promise<void> {
  if (input.assignments.length === 0) return;

  const rows = sql.join(
    input.assignments.map(
      (one) =>
        sql`(${one.orgId}::uuid, ${one.workspaceId}::uuid, ${one.runId}::uuid, ${one.executionId}::uuid)`,
    ),
  );

  await sql`
    update simulation_runs as r
    set state = 'running', current_execution_id = v.execution_id,
        retry_not_before = null, updated_at = ${input.now}
    from (values ${rows}) as v (org_id, workspace_id, run_id, execution_id)
    where r.org_id = v.org_id
      and r.workspace_id = v.workspace_id
      and r.id = v.run_id
      and r.state = 'queued'
  `.execute(executor);
}

/** The run has an answer. Its ending and cause are the last attempt's, copied. */
export async function endRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly ending: SimulationRunEnding;
    readonly cause: string;
    readonly endedAt: Date;
    /** Both computed in the transaction that ends the run. */
    readonly setupFingerprint: string;
    readonly agentFingerprint: string;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      state: 'ended',
      ending: input.ending,
      ending_cause: input.cause,
      ended_at: input.endedAt,
      retry_not_before: null,
      setup_fingerprint: input.setupFingerprint,
      agent_fingerprint: input.agentFingerprint,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'running')
    .executeTakeFirst();
  const changed = Number(updated.numUpdatedRows);
  if (changed > 0)
    await reconcileRunLedger(executor, {
      orgId: input.orgId,
      runIds: [input.runId],
    });
  return changed;
}

/**
 * The run goes back to waiting. `current_execution_id` keeps pointing at the
 * attempt that just closed, so a report arriving late from an earlier attempt
 * is still refused, and the next claim overwrites it.
 */
export async function requeueRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly retryNotBefore?: Date | null;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      state: 'queued',
      retry_not_before: input.retryNotBefore ?? null,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'running')
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

/**
 * An ended run whose attempt turns out to have been refused by the AI model
 * provider, given another go: it waits again with no ending. Only while the
 * attempt that ended it still owns it.
 */
export async function reopenEndedRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly retryNotBefore?: Date | null;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      state: 'queued',
      ending: null,
      ending_cause: null,
      ended_at: null,
      retry_not_before: input.retryNotBefore ?? null,
      // Stamped again by the attempt that ends it.
      setup_fingerprint: null,
      agent_fingerprint: null,
      // Judged again when that attempt ends: its judgment replaces the
      // answers judged from the attempt the provider refused.
      judging_started_at: null,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'ended')
    .where('ending', '<>', 'cancelled')
    .where('current_execution_id', '=', input.executionId)
    .executeTakeFirst();
  const changed = Number(updated.numUpdatedRows);
  if (changed > 0)
    await reconcileRunLedger(executor, {
      orgId: input.orgId,
      runIds: [input.runId],
    });
  return changed;
}

/**
 * Defers an already-queued run whose current execution received a late
 * capacity refusal. Never shortens an existing `retry_not_before`, and
 * applies only while that execution still owns the queued run.
 */
export async function deferQueuedRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly retryNotBefore: Date;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      retry_not_before: sql`greatest(
        coalesce(retry_not_before, '-infinity'::timestamptz),
        ${input.retryNotBefore}::timestamptz
      )`,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'queued')
    .where('current_execution_id', '=', input.executionId)
    .executeTakeFirst();
  return Number(updated.numUpdatedRows);
}

/**
 * Ends a queued run whose current execution received a late terminal refusal
 * (`credit`, `quota`, or exhausted capacity retries) before any newer attempt
 * claimed it.
 */
export async function endQueuedRun(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly ending: SimulationRunEnding;
    readonly cause: string;
    readonly endedAt: Date;
    readonly setupFingerprint: string;
    readonly agentFingerprint: string;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      state: 'ended',
      ending: input.ending,
      ending_cause: input.cause,
      ended_at: input.endedAt,
      retry_not_before: null,
      setup_fingerprint: input.setupFingerprint,
      agent_fingerprint: input.agentFingerprint,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'queued')
    .where('current_execution_id', '=', input.executionId)
    .executeTakeFirst();
  const changed = Number(updated.numUpdatedRows);
  if (changed > 0)
    await reconcileRunLedger(executor, {
      orgId: input.orgId,
      runIds: [input.runId],
    });
  return changed;
}

/**
 * An ended run's ending and cause, replaced by its attempt's: the provider
 * refused the attempt's calls before it ended. Only while that attempt still
 * owns the run.
 */
export async function replaceRunEnding(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
    readonly executionId: string;
    readonly ending: SimulationRunEnding;
    readonly cause: string;
    readonly now: Date;
  },
): Promise<number> {
  const updated = await executor
    .updateTable('simulation_runs')
    .set({
      ending: input.ending,
      ending_cause: input.cause,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .where('state', '=', 'ended')
    .where('ending', '<>', 'cancelled')
    .where('current_execution_id', '=', input.executionId)
    .executeTakeFirst();
  const changed = Number(updated.numUpdatedRows);
  if (changed > 0)
    await reconcileRunLedger(executor, {
      orgId: input.orgId,
      runIds: [input.runId],
    });
  return changed;
}

/**
 * The workspace's competitors' Brand Vault entity ids, by key (the
 * competitor's host), for a journey to name the competitor a page is on.
 */
export async function findCompetitorEntityIds(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly workspaceId: string },
): Promise<Map<string, string>> {
  const rows = await executor
    .selectFrom('brand_entities')
    .select(['id', 'key'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('kind', '=', 'competitor')
    .execute();
  return new Map(rows.map((row) => [row.key, row.id]));
}

/**
 * The competitor a run's scenario names (a head-to-head's `competitor_key`),
 * by its scenario version; null for a scenario that names none. Both scope
 * predicates on both tables.
 */
export async function findScenarioCompetitorKey(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly scenarioVersionId: string;
  },
): Promise<string | null> {
  const row = await executor
    .selectFrom('scenario_versions')
    .innerJoin('scenarios', (join) =>
      join
        .onRef('scenarios.org_id', '=', 'scenario_versions.org_id')
        .onRef('scenarios.workspace_id', '=', 'scenario_versions.workspace_id')
        .onRef('scenarios.id', '=', 'scenario_versions.scenario_id'),
    )
    .select('scenarios.competitor_key')
    .where('scenario_versions.org_id', '=', input.orgId)
    .where('scenario_versions.workspace_id', '=', input.workspaceId)
    .where('scenario_versions.id', '=', input.scenarioVersionId)
    .executeTakeFirstOrThrow();
  return row.competitor_key;
}

/**
 * One run and everything frozen with it, for reading back.
 *
 * Both scope predicates, because a run is workspace-scoped and a globally
 * unique id does not excuse dropping one. No lock: a reader decides nothing.
 */
export function findRunForReading(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
  },
) {
  return executor
    .selectFrom('simulation_runs')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'prompt_text',
      'agent_name',
      'agent_model_id',
      'agent_image_digest',
      'provider',
      'model',
      'repository_url',
      'repository_revision',
      'repository_commit',
      'time_budget_seconds',
      'state',
      'ending',
      'ending_cause',
      'ended_at',
      'current_execution_id',
      'created_at',
      'test_side',
      'brand_vault_version_id',
      'scenario_version_id',
    ])
    .select((eb) =>
      eb
        .selectFrom('scenario_versions as version')
        .innerJoin('scenarios as scenario', (join) =>
          join
            .onRef('scenario.org_id', '=', 'version.org_id')
            .onRef('scenario.workspace_id', '=', 'version.workspace_id')
            .onRef('scenario.id', '=', 'version.scenario_id'),
        )
        .select('scenario.id')
        .whereRef('version.org_id', '=', 'simulation_runs.org_id')
        .whereRef('version.workspace_id', '=', 'simulation_runs.workspace_id')
        .whereRef('version.id', '=', 'simulation_runs.scenario_version_id')
        .where('scenario.deleted_at', 'is', null)
        .as('scenario_id'),
    )
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .executeTakeFirst();
}

export interface ListedRunFilters {
  readonly recording?: 'browser';
  readonly agentModelId?: string;
  /** A repository URL, or `none` for a run that started from an empty project. */
  readonly repository?: string;
  /** One status, as the columns that hold it. */
  readonly status?: RunStatusColumns;
  readonly askType?: SimulationAskType;
  readonly judgingStatus?: SimulationJudgingStatus;
  /** Text the run's prompt contains, in any case. */
  readonly q?: string;
  /**
   * Inclusive start of the window over when the run counts as having run:
   * `created_at` while it is still waiting, the current attempt's
   * `started_at` once one has started.
   */
  readonly from?: Date;
  /** Exclusive end of that window. */
  readonly to?: Date;
}

interface RunListScope {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly filters: ListedRunFilters;
}

/**
 * The workspace's runs the filters match. Gate runs are left out: they prove
 * a workflow before its asks run, their prompt is the step list, not an ask,
 * and the workflow row links to them. A numbered page reads its rows and its
 * count from here, so the two always apply the same filters.
 */
function matchingRuns(executor: DatabaseExecutor, input: RunListScope) {
  let query = executor
    .selectFrom('simulation_runs')
    .leftJoin('simulation_executions as execution', (join) =>
      join
        .onRef('execution.org_id', '=', 'simulation_runs.org_id')
        .onRef('execution.workspace_id', '=', 'simulation_runs.workspace_id')
        .onRef('execution.id', '=', 'simulation_runs.current_execution_id'),
    )
    .leftJoin('simulation_judging_passes as pass', (join) =>
      join
        .onRef('pass.org_id', '=', 'simulation_runs.org_id')
        .onRef('pass.workspace_id', '=', 'simulation_runs.workspace_id')
        .onRef('pass.run_id', '=', 'simulation_runs.id')
        .onRef('pass.execution_id', '=', 'simulation_runs.current_execution_id')
        .on('simulation_runs.state', '=', 'ended')
        .on(sql<boolean>`pass.is_current`),
    )
    .where('simulation_runs.org_id', '=', input.orgId)
    .where('simulation_runs.workspace_id', '=', input.workspaceId)
    .where('simulation_runs.run_kind', '<>', 'gate')
    .$if(input.filters.recording === 'browser', (query) =>
      query
        .innerJoinLateral(
          (eb) =>
            eb
              .selectFrom('simulation_executions as recorded')
              .select(
                sql<
                  NonNullable<SimulationExecution['recording']>
                >`json_build_object(
                  'attemptNumber', recorded.attempt,
                  'durationMs', extract(epoch from (recorded.ended_at - recorded.started_at)) * 1000
                )`.as('metadata'),
              )
              .select(
                sql<unknown>`case when recorded.recording_summary ->> 'status' = 'ready'
                  then recorded.recording_summary - 'status' end`.as(
                  'recording_summary',
                ),
              )
              .whereRef('recorded.org_id', '=', 'simulation_runs.org_id')
              .whereRef(
                'recorded.workspace_id',
                '=',
                'simulation_runs.workspace_id',
              )
              .whereRef('recorded.run_id', '=', 'simulation_runs.id')
              .where((eb) =>
                eb.exists(
                  eb
                    .selectFrom('simulation_artifacts as video')
                    .select('video.id')
                    .whereRef('video.org_id', '=', 'recorded.org_id')
                    .whereRef(
                      'video.workspace_id',
                      '=',
                      'recorded.workspace_id',
                    )
                    .whereRef('video.run_id', '=', 'recorded.run_id')
                    .whereRef('video.execution_id', '=', 'recorded.id')
                    .where('video.kind', '=', 'browser')
                    .where(
                      'video.storage_key',
                      '=',
                      sql<string>`recorded.record_prefix || 'browser/video.mp4'`,
                    ),
                ),
              )
              .orderBy('recorded.attempt', 'desc')
              .limit(1)
              .as('recording'),
          (join) => join.onTrue(),
        )
        .select([
          'recording.metadata as recording',
          'recording.recording_summary',
        ]),
    );

  const {
    agentModelId,
    repository,
    status,
    askType,
    judgingStatus,
    q,
    from,
    to,
  } = input.filters;
  if (agentModelId !== undefined) {
    query = query.where('simulation_runs.agent_model_id', '=', agentModelId);
  }
  if (repository === 'none') {
    query = query.where('simulation_runs.repository_url', 'is', null);
  } else if (repository !== undefined) {
    query = query.where('simulation_runs.repository_url', '=', repository);
  }
  if (status !== undefined) {
    query = query.where('simulation_runs.state', '=', status.state);
    if (status.state === 'ended') {
      query = query.where('simulation_runs.ending', '=', status.ending);
    }
  }
  if (askType !== undefined) {
    const effectiveAskType = sql<string>`coalesce(
      pass.ask_type::text,
      case when ${isJobAsk} then 'job'
        when simulation_runs.scenario_kind in ('head_to_head', 'not_named') then 'comparison'
        else 'info' end
    )`;
    query = query.where(effectiveAskType, '=', askType);
  }
  if (judgingStatus !== undefined) {
    const historicalSkip = sql<boolean>`(
      simulation_runs.run_kind = 'baseline'
      or simulation_runs.ending = 'could_not_start'
      or ${endedByProviderRefusal()}
      or ${endedByPersonaFailure}
      or ${neverReachedModel}
    )`;
    const effectiveJudgingStatus = sql<string | null>`coalesce(
      pass.judging_status::text,
      case when simulation_runs.state = 'ended' then
        case when ${historicalSkip} then 'skipped' else 'queued' end
      else null end
    )`;
    query = query.where(effectiveJudgingStatus, '=', judgingStatus);
  }
  if (q !== undefined) {
    query = query.where(
      'simulation_runs.prompt_text',
      'ilike',
      containsPattern(q),
    );
  }
  // The page's date menu. A waiting run has not started, so it counts from
  // when it was queued; every other run counts from the attempt it points
  // at, falling back to `created_at` when a run ended before any runner
  // claimed it. `simulation_runs_scope_created_idx` still orders the page.
  const ranAt = sql<Date>`case
    when simulation_runs.state = 'queued' then simulation_runs.created_at
    else coalesce(execution.started_at, simulation_runs.created_at)
  end`;
  if (from !== undefined) query = query.where(ranAt, '>=', from);
  if (to !== undefined) query = query.where(ranAt, '<', to);
  return query;
}

/**
 * Each listed run, newest first, with the attempt that holds it -- for when
 * it started -- where one does: a run no runner has claimed has none, and a
 * run waiting again points at the attempt that ended, which is not the one it
 * waits for. The id breaks a tie in launch time, so pages never overlap.
 */
function listedRuns(executor: DatabaseExecutor, input: RunListScope) {
  return (
    matchingRuns(executor, input)
      .select([
        'pass.judging_status',
        'pass.run_validity',
        'pass.ask_type',
        'pass.conclusion',
        isJobAsk.as('is_job_ask'),
        'simulation_runs.scenario_kind',
        endedByProviderRefusal().as('ended_by_provider_refusal'),
        endedByPersonaFailure.as('ended_by_persona_failure'),
        neverReachedModel.as('never_reached_model'),
        'simulation_runs.run_kind',
        'simulation_runs.id',
        'simulation_runs.prompt_text',
        'simulation_runs.agent_name',
        'simulation_runs.provider',
        'simulation_runs.model',
        'simulation_runs.repository_url',
        'simulation_runs.repository_revision',
        'simulation_runs.state',
        'simulation_runs.ending',
        'simulation_runs.ended_at',
        'simulation_runs.created_at',
        'simulation_runs.repository_commit',
        'simulation_runs.current_execution_id',
        'simulation_runs.test_side',
        'execution.started_at',
      ])
      // A running run points at the attempt running it
      // (`simulation_runs_running_execution_check`). An ended run has its
      // ending (`simulation_runs_ending_state_check`) and its end
      // (`simulation_runs_ended_at_check`), and points at the attempt that
      // ended it, except a test run cancelled before any runner claimed it
      // (`cancelled`, PR checks), which never had an attempt.
      .$narrowType<
        | { state: 'queued' }
        | { state: 'running'; started_at: Date }
        | {
            state: 'ended';
            ending: SimulationRunEnding;
            started_at: Date | null;
            ended_at: Date;
          }
      >()
      .orderBy('simulation_runs.created_at', 'desc')
      .orderBy('simulation_runs.id', 'desc')
  );
}

/**
 * The workspace's runs, whatever their ending, one keyset page: what agents
 * read through `simulations_list_runs`.
 */
export function listRunsPage(
  executor: DatabaseExecutor,
  input: RunListScope & {
    readonly cursor?: TimestampIdCursor;
    readonly limit: number;
  },
) {
  let query = listedRuns(executor, input);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((eb) =>
      eb.or([
        eb('simulation_runs.created_at', '<', cursor.createdAt),
        eb.and([
          eb('simulation_runs.created_at', '=', cursor.createdAt),
          eb('simulation_runs.id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return query.limit(input.limit).execute();
}

/** The same runs in the same order, one numbered page of the Executions table. */
export function listRunsByPage(
  executor: DatabaseExecutor,
  input: RunListScope & PageWindow,
) {
  return listedRuns(executor, input)
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many runs the filters match, across every page. */
export async function countRuns(
  executor: DatabaseExecutor,
  input: RunListScope,
) {
  const { total } = await matchingRuns(executor, input)
    .clearSelect()
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * Every list query is bounded. A workspace starts its runs from a handful of
 * repositories, on a handful of agent/models, so this is far above anything
 * it holds.
 */
export const RUN_FILTER_OPTION_LIMIT = 1_000;

/** The repositories the workspace's runs started from, for a filter. */
export function listRunRepositories(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly workspaceId: string },
) {
  return executor
    .selectFrom('simulation_runs')
    .select('simulation_runs.repository_url')
    .distinct()
    .where('simulation_runs.org_id', '=', input.orgId)
    .where('simulation_runs.workspace_id', '=', input.workspaceId)
    .where('simulation_runs.run_kind', '<>', 'gate')
    .where('simulation_runs.repository_url', 'is not', null)
    .$narrowType<{ repository_url: string }>()
    .orderBy('simulation_runs.repository_url')
    .limit(RUN_FILTER_OPTION_LIMIT)
    .execute();
}

/**
 * The agent/models the workspace's runs ran on, for a filter, named as each
 * run froze them. A pair the catalogue has since retired is still one a run of
 * the list ran on, so it stays choosable.
 */
export function listRunAgentModels(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
  },
) {
  return executor
    .selectFrom('simulation_runs')
    .select([
      'simulation_runs.agent_model_id',
      'simulation_runs.agent_name',
      'simulation_runs.model',
    ])
    .distinct()
    .where('simulation_runs.org_id', '=', input.orgId)
    .where('simulation_runs.workspace_id', '=', input.workspaceId)
    .where('simulation_runs.run_kind', '<>', 'gate')
    .orderBy('simulation_runs.agent_name')
    .orderBy('simulation_runs.model')
    .orderBy('simulation_runs.agent_model_id')
    .limit(RUN_FILTER_OPTION_LIMIT)
    .execute();
}

/** What the runs summary splits by: one of these, or nothing. */
export type RunSummarySplit =
  | { readonly by: 'agent' | 'agent_model' }
  | { readonly by: 'period'; readonly interval: 'day' | 'week' | 'month' };

/** One row of the runs summary: the whole period's, or one group's or period's. */
export interface RunSummaryRow {
  /** True for the row of the whole period. */
  readonly whole: boolean;
  readonly key: string | null;
  readonly label: string | null;
  readonly period: Date | null;
  readonly runs: number;
  readonly queued: number;
  readonly running: number;
  readonly finished: number;
  readonly agent_failed: number;
  readonly time_limit_reached: number;
  readonly could_not_start: number;
  readonly interrupted: number;
  readonly cancelled: number;
  readonly priced_runs: number;
  readonly unpriced_runs: number;
  readonly usd: string;
  readonly tokens_in: string;
  readonly tokens_out: string;
  readonly cache_read_tokens: string;
  readonly cache_write_tokens: string;
}

/** The runs summary's non-date filters, shared by both branches of `picked`. */
function summaryBaseConditions(input: Parameters<typeof summarizeRuns>[1]) {
  return [
    sql`r.org_id = ${input.orgId}`,
    sql`r.workspace_id = ${input.workspaceId}`,
    // The list's runs, so its counts match the list: no gate runs.
    sql`r.run_kind <> 'gate'`,
    ...(input.agentModelId
      ? [sql`r.agent_model_id = ${input.agentModelId}`]
      : []),
    ...(input.topicId ? [sql`r.topic_id = ${input.topicId}`] : []),
    ...(input.tagId
      ? [
          sql`exists (select 1 from simulation_run_tags t
            where t.org_id = r.org_id and t.workspace_id = r.workspace_id
              and t.run_id = r.id and t.tag_id = ${input.tagId})`,
        ]
      : []),
    // The run list's own repository and prompt filters, so the Executions
    // page's counts match its table.
    ...(input.repository === 'none'
      ? [sql`r.repository_url is null`]
      : input.repository
        ? [sql`r.repository_url = ${input.repository}`]
        : []),
    ...(input.q ? [sql`r.prompt_text ilike ${containsPattern(input.q)}`] : []),
  ];
}

/** The key, label and period columns of the runs summary's split. */
function splitColumns(
  split: RunSummarySplit | undefined,
  ranAt: ReturnType<typeof sql<Date>>,
) {
  switch (split?.by) {
    case 'agent':
      return {
        key: sql`r.agent_id::text`,
        label: sql`r.agent_name`,
        period: sql`null::timestamptz`,
      };
    case 'agent_model':
      return {
        key: sql`r.agent_model_id::text`,
        label: sql`r.agent_name || ' · ' || r.model`,
        period: sql`null::timestamptz`,
      };
    case 'period':
      return {
        key: sql`null::text`,
        label: sql`null::text`,
        period: sql`date_trunc(${split.interval}, ${ranAt}, 'UTC')`,
      };
    case undefined:
      return {
        key: sql`null::text`,
        label: sql`null::text`,
        period: sql`null::timestamptz`,
      };
  }
}

/**
 * The workspace's runs in a window, counted by status, with what every
 * attempt of them spent: one statement. A waiting run (or one that ended
 * before any runner claimed it) counts from `r.created_at`; every other run
 * counts from its current attempt's `started_at`, matching `matchingRuns`.
 * Splitting into two disjoint branches keeps `r.created_at` bounds indexable
 * on `simulation_runs_scope_created_idx`.
 */
export async function summarizeRuns(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly from?: Date | undefined;
    readonly to?: Date | undefined;
    readonly agentModelId?: string | undefined;
    readonly topicId?: string | undefined;
    readonly tagId?: string | undefined;
    readonly repository?: string | undefined;
    readonly q?: string | undefined;
    readonly split?: RunSummarySplit | undefined;
  },
): Promise<RunSummaryRow[]> {
  const base = summaryBaseConditions(input);
  const split = input.split;
  const queuedCols = splitColumns(split, sql<Date>`r.created_at`);
  const claimedCols = splitColumns(split, sql<Date>`cur.started_at`);
  const queuedConditions = [
    ...base,
    sql`(r.state = 'queued' or r.current_execution_id is null)`,
    ...(input.from ? [sql`r.created_at >= ${input.from}`] : []),
    ...(input.to ? [sql`r.created_at < ${input.to}`] : []),
  ];
  const claimedConditions = [
    ...base,
    sql`r.state <> 'queued'`,
    sql`r.current_execution_id is not null`,
    // A run cannot start before it was created, so `to` also bounds `created_at`.
    ...(input.to ? [sql`r.created_at < ${input.to}`] : []),
    ...(input.from ? [sql`cur.started_at >= ${input.from}`] : []),
    ...(input.to ? [sql`cur.started_at < ${input.to}`] : []),
  ];
  const { rows } = await sql<RunSummaryRow>`
    with picked as (
      select r.id, r.state, r.ending,
        ${queuedCols.key} as key, ${queuedCols.label} as label, ${queuedCols.period} as period
      from simulation_runs r
      where ${sql.join(queuedConditions, sql` and `)}
      union all
      select r.id, r.state, r.ending,
        ${claimedCols.key} as key, ${claimedCols.label} as label, ${claimedCols.period} as period
      from simulation_runs r
      join simulation_executions cur
        on cur.org_id = r.org_id
        and cur.workspace_id = r.workspace_id
        and cur.id = r.current_execution_id
      where ${sql.join(claimedConditions, sql` and `)}
    ),
    spend as (
      select u.run_id,
        bool_or(u.cost is null) as unpriced,
        sum(u.cost) as usd,
        sum(u.input_tokens) as tokens_in,
        sum(u.output_tokens) as tokens_out,
        sum(u.cache_read_tokens) as cache_read_tokens,
        sum(u.cache_write_tokens) as cache_write_tokens
      from simulation_execution_usage u
      join picked p on p.id = u.run_id
      where u.org_id = ${input.orgId} and u.workspace_id = ${input.workspaceId}
      group by u.run_id
    )
    select
      ${split === undefined ? sql`true` : sql`grouping(p.key, p.label, p.period) <> 0`} as whole,
      ${split === undefined ? sql`null::text as key, null::text as label, null::timestamptz as period` : sql`p.key, p.label, p.period`},
      count(*)::int as runs,
      count(*) filter (where p.state = 'queued')::int as queued,
      count(*) filter (where p.state = 'running')::int as running,
      count(*) filter (where p.ending = 'finished')::int as finished,
      count(*) filter (where p.ending = 'agent_failed')::int as agent_failed,
      count(*) filter (where p.ending = 'time_limit_reached')::int as time_limit_reached,
      count(*) filter (where p.ending = 'could_not_start')::int as could_not_start,
      count(*) filter (where p.ending = 'interrupted')::int as interrupted,
      count(*) filter (where p.ending = 'cancelled')::int as cancelled,
      count(*) filter (where not s.unpriced)::int as priced_runs,
      count(*) filter (where s.unpriced)::int as unpriced_runs,
      trim_scale(coalesce(sum(s.usd) filter (where not s.unpriced), 0))::text as usd,
      coalesce(sum(s.tokens_in), 0)::text as tokens_in,
      coalesce(sum(s.tokens_out), 0)::text as tokens_out,
      coalesce(sum(s.cache_read_tokens), 0)::text as cache_read_tokens,
      coalesce(sum(s.cache_write_tokens), 0)::text as cache_write_tokens
    from picked p
    left join spend s on s.run_id = p.id
    ${split === undefined ? sql`` : sql`group by grouping sets ((), (p.key, p.label, p.period)) order by whole desc, p.period, p.label`}`.execute(
    executor,
  );
  return rows;
}

/**
 * A scenario version with its scenario's cohort, for a launch: the ask, and
 * what an Admin can still edit on the scenario, copied onto the run.
 */
export function findScenarioVersionForLaunch(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly scenarioVersionId: string;
  },
) {
  return executor
    .selectFrom('scenario_versions')
    .innerJoin('scenarios', (join) =>
      join
        .onRef('scenarios.org_id', '=', 'scenario_versions.org_id')
        .onRef('scenarios.workspace_id', '=', 'scenario_versions.workspace_id')
        .onRef('scenarios.id', '=', 'scenario_versions.scenario_id'),
    )
    .select([
      'scenario_versions.ask_text',
      'scenarios.id as scenario_id',
      'scenarios.kind',
      'scenarios.product_key',
      'scenarios.topic_id',
      'scenarios.competitor_key',
      'scenarios.surface',
    ])
    .where('scenario_versions.org_id', '=', input.orgId)
    .where('scenario_versions.workspace_id', '=', input.workspaceId)
    .where('scenario_versions.id', '=', input.scenarioVersionId)
    .executeTakeFirst();
}

/** A workflow version's starter, for the code a launch freezes. */
export function findWorkflowVersionStarter(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly workflowVersionId: string;
  },
) {
  return executor
    .selectFrom('workflow_versions')
    .innerJoin('workflows', (join) =>
      join
        .onRef('workflows.org_id', '=', 'workflow_versions.org_id')
        .onRef('workflows.workspace_id', '=', 'workflow_versions.workspace_id')
        .onRef('workflows.id', '=', 'workflow_versions.workflow_id'),
    )
    .select([
      'workflow_versions.starter_repository_id',
      'workflows.product_key',
      'workflows.surface',
    ])
    .where('workflow_versions.org_id', '=', input.orgId)
    .where('workflow_versions.workspace_id', '=', input.workspaceId)
    .where('workflow_versions.id', '=', input.workflowVersionId)
    .executeTakeFirst();
}

/**
 * The scenario's tags as they stand now, copied onto each run launched from
 * it: one statement for every run of a launch. Each reference carries its own
 * scope, and every row matches on all three.
 */
export async function copyScenarioTagsToRuns(
  executor: DatabaseExecutor,
  runs: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly runId: string;
  }[],
): Promise<void> {
  if (runs.length === 0) return;
  const tuples = sql.join(
    runs.map(
      (run) =>
        sql`(${run.orgId}::uuid, ${run.workspaceId}::uuid, ${run.runId}::uuid)`,
    ),
  );
  await executor
    .insertInto('simulation_run_tags')
    .columns(['org_id', 'workspace_id', 'run_id', 'tag_id', 'created_at'])
    .expression((eb) =>
      eb
        .selectFrom('simulation_runs as r')
        .innerJoin('scenario_versions as sv', (join) =>
          join
            .onRef('sv.org_id', '=', 'r.org_id')
            .onRef('sv.workspace_id', '=', 'r.workspace_id')
            .onRef('sv.id', '=', 'r.scenario_version_id'),
        )
        .innerJoin('scenario_tags as st', (join) =>
          join
            .onRef('st.org_id', '=', 'sv.org_id')
            .onRef('st.workspace_id', '=', 'sv.workspace_id')
            .onRef('st.scenario_id', '=', 'sv.scenario_id'),
        )
        .select([
          'r.org_id',
          'r.workspace_id',
          'r.id',
          'st.tag_id',
          'r.created_at',
        ])
        .where(sql<boolean>`(r.org_id, r.workspace_id, r.id) in (${tuples})`),
    )
    .execute();
}

/**
 * What each claimed run's assignment is built from in its workflow version:
 * one statement for the whole claim. Each reference carries its own scope,
 * and every row matches on all three.
 */
export function findWorkflowVersionsForBuild(
  executor: DatabaseExecutor,
  refs: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly workflowVersionId: string;
  }[],
) {
  if (refs.length === 0) return Promise.resolve([]);
  const tuples = sql.join(
    refs.map(
      (ref) =>
        sql`(${ref.orgId}::uuid, ${ref.workspaceId}::uuid, ${ref.workflowVersionId}::uuid)`,
    ),
  );
  return executor
    .selectFrom('workflow_versions')
    .select([
      'workflow_versions.id',
      'workflow_versions.org_id',
      'workflow_versions.workspace_id',
      'workflow_versions.content',
      'workflow_versions.product_start',
      'workflow_versions.browser_setup',
      'workflow_versions.overlay_files_key',
    ])
    .where(
      sql<boolean>`(workflow_versions.org_id, workflow_versions.workspace_id, workflow_versions.id) in (${tuples})`,
    )
    .execute();
}

/**
 * Brand Vault entities' ids by kind and key, one statement for a claim. Each
 * reference carries its own scope.
 */
export function findBrandEntityIds(
  executor: DatabaseExecutor,
  refs: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly kind: BrandEntityKind;
    readonly key: string;
  }[],
) {
  if (refs.length === 0) return Promise.resolve([]);
  const tuples = sql.join(
    refs.map(
      (ref) =>
        sql`(${ref.orgId}::uuid, ${ref.workspaceId}::uuid, ${ref.kind}::brand_entity_kind, ${ref.key}::text)`,
    ),
  );
  return executor
    .selectFrom('brand_entities')
    .select(['id', 'org_id', 'workspace_id', 'kind', 'key'])
    .where(sql<boolean>`(org_id, workspace_id, kind, key) in (${tuples})`)
    .execute();
}

/**
 * The web apps and sign-up pages holding a live login (or emailed-code
 * login), in each workspace a claim's runs sign in to: getting in signs one
 * account in per site, so a dashboard on `app.mailer.example.com` signs in with the
 * login saved on `sign_up:mailer.example.com`. One statement; each scope its own.
 */
export function findLoginHolders(
  executor: DatabaseExecutor,
  scopes: readonly { readonly orgId: string; readonly workspaceId: string }[],
) {
  if (scopes.length === 0) return Promise.resolve([]);
  const tuples = sql.join(
    scopes.map(
      (scope) => sql`(${scope.orgId}::uuid, ${scope.workspaceId}::uuid)`,
    ),
  );
  return executor
    .selectFrom('brand_entities as surface')
    .select([
      'surface.id',
      'surface.org_id',
      'surface.workspace_id',
      'surface.kind',
      'surface.key',
    ])
    .where(sql<boolean>`(surface.org_id, surface.workspace_id) in (${tuples})`)
    .where('surface.kind', 'in', ['web_app', 'sign_up'])
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('simulation_test_credentials as credential')
          .select('credential.id')
          .whereRef('credential.org_id', '=', 'surface.org_id')
          .whereRef('credential.workspace_id', '=', 'surface.workspace_id')
          .whereRef('credential.surface_entity_id', '=', 'surface.id')
          .where('credential.kind', 'in', ['login', 'emailed_code'])
          .where('credential.deleted_at', 'is', null),
      ),
    )
    .orderBy('surface.created_at')
    .execute();
}

/**
 * The proxy rules of the tests a claim's test runs belong to, each read by
 * the run row's own organization and workspace; null for a Recheck.
 */
export function findTestRules(
  executor: DatabaseExecutor,
  tests: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly testId: string;
  }[],
) {
  return executor
    .selectFrom('simulation_tests')
    .select(['id', 'rules', 'side_a_rules'])
    .where((eb) =>
      eb.or(
        tests.map((test) =>
          eb.and([
            eb('org_id', '=', test.orgId),
            eb('workspace_id', '=', test.workspaceId),
            eb('id', '=', test.testId),
          ]),
        ),
      ),
    )
    .execute();
}
