import { PHASE_CLASSIFIER_VERSION, type PhaseResult } from './judged-phases.js';
import type {
  SimulationAskType,
  SimulationJudgingConclusion,
  SimulationJudgingStatus,
  SimulationRecordObservability,
  SimulationRunValidity,
  SimulationSurface,
} from '@agentrail/contracts';
import { simulationJudgingConclusionSchema } from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';
import { ZodError } from 'zod';

import {
  endedByPersonaFailure,
  endedByProviderRefusal,
  neverReachedModel,
} from '../../domain/simulation-run-exclusions.js';
import { InvariantViolationError } from '../../errors/index.js';
import { isJobAsk } from './validity.js';

import type { LlmCallAudit } from './questions.js';
import type { JudgedKind } from './catalogue.js';
import type {
  CoverageRow,
  DataPointRow,
  JudgedProductRef,
} from './judgment-rows.js';

/**
 * Kysely queries over the judging tables and the run rows judging reads.
 * Every query carries both scope predicates except the backstop's two, the
 * documented reads with no tenant (`agentrail/packages/db/AGENTS.md`).
 */

export interface RunScope {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly runId: string;
}

export interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** What a judging pass reads of its run. */
export function findRunToJudge(executor: DatabaseExecutor, scope: RunScope) {
  return executor
    .selectFrom('simulation_runs')
    .leftJoin('scenario_versions', (join) =>
      join
        .onRef('scenario_versions.org_id', '=', 'simulation_runs.org_id')
        .onRef(
          'scenario_versions.workspace_id',
          '=',
          'simulation_runs.workspace_id',
        )
        .onRef(
          'scenario_versions.id',
          '=',
          'simulation_runs.scenario_version_id',
        ),
    )
    .select([
      'simulation_runs.state',
      'simulation_runs.ending',
      'simulation_runs.run_kind',
      'simulation_runs.scenario_kind',
      'simulation_runs.test_id',
      'simulation_runs.workflow_version_id',
      'simulation_runs.target_surface',
      'simulation_runs.brand_vault_version_id',
      'simulation_runs.setup_fingerprint',
      'simulation_runs.agent_fingerprint',
      'simulation_runs.prompt_text',
      'simulation_runs.agent_name',
      'simulation_runs.provider',
      'simulation_runs.model',
      'simulation_runs.current_execution_id',
      'simulation_runs.judging_started_at',
      'scenario_versions.judge_instructions',
      isJobAsk.as('is_job_ask'),
      endedByProviderRefusal().as('ended_by_provider_refusal'),
      sql<boolean>`(${endedByProviderRefusal()} and exists (
        select 1 from simulation_executions credit
        where credit.org_id = simulation_runs.org_id
          and credit.workspace_id = simulation_runs.workspace_id
          and credit.run_id = simulation_runs.id
          and credit.id = simulation_runs.current_execution_id
          and credit.provider_refusal->>'reason' in ('credit', 'quota')
      ))`.as('ended_by_provider_credit'),
      endedByPersonaFailure.as('ended_by_persona_failure'),
      neverReachedModel.as('never_reached_model'),
    ])
    .where('simulation_runs.org_id', '=', scope.orgId)
    .where('simulation_runs.workspace_id', '=', scope.workspaceId)
    .where('simulation_runs.id', '=', scope.runId)
    .executeTakeFirst();
}

/**
 * The run as it is now, its row locked for the rest of the transaction: a
 * late refusal that sends it back to the queue locks the same row, so the two
 * cannot cross.
 */
export function lockRunToJudge(executor: DatabaseExecutor, scope: RunScope) {
  return executor
    .selectFrom('simulation_runs')
    .select(['state', 'current_execution_id', 'judging_started_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.runId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

/**
 * Whether the run's workspace is undeleted and its organization active: a
 * job sent before either changed must not judge.
 */
export async function isWorkspaceLive(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select('workspaces.id')
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
  return row !== undefined;
}

/** The run's passes, newest first: a retried start resumes the open one. */
export function findPassesOfRun(executor: DatabaseExecutor, scope: RunScope) {
  return executor
    .selectFrom('simulation_judging_passes')
    .select([
      'id',
      'state',
      'execution_id',
      'is_current',
      'run_validity',
      'judging_status',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .orderBy('started_at', 'desc')
    .execute();
}

/** The workflow version a run was judged against: its content, unparsed. */
export async function findWorkflowContent(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly versionId: string },
) {
  const row = await executor
    .selectFrom('workflow_versions')
    .select('content')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.versionId)
    .executeTakeFirstOrThrow();
  return row.content;
}

/**
 * The surface of the workflow a version belongs to: how its job is expected
 * to be done, for the done judgement; null when the workflow names none.
 */
export async function findWorkflowSurface(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly versionId: string },
): Promise<SimulationSurface | null> {
  const row = await executor
    .selectFrom('workflow_versions as v')
    .innerJoin('workflows as w', (join) =>
      join
        .onRef('w.org_id', '=', 'v.org_id')
        .onRef('w.workspace_id', '=', 'v.workspace_id')
        .onRef('w.id', '=', 'v.workflow_id'),
    )
    .select('w.surface')
    .where('v.org_id', '=', scope.orgId)
    .where('v.workspace_id', '=', scope.workspaceId)
    .where('v.id', '=', scope.versionId)
    .executeTakeFirstOrThrow();
  return row.surface;
}

/** The workspace's own name: judging's company name for its products. */
export async function findWorkspaceName(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<string> {
  const row = await executor
    .selectFrom('workspaces')
    .select('name')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
  return row.name;
}

/** The attempt a pass reads, with where its files are stored. */
export async function findAttemptRecord(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly executionId: string },
) {
  const execution = await executor
    .selectFrom('simulation_executions')
    .select(['id', 'record_parts', 'started_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('id', '=', scope.executionId)
    .executeTakeFirstOrThrow();
  const artifacts = await executor
    .selectFrom('simulation_artifacts')
    .select(['kind', 'storage_key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('execution_id', '=', scope.executionId)
    .execute();
  // When the agent started, after the seeds and the sign-in: the stage the
  // runner enters once they are done. Null when the run never got that far.
  const running = await executor
    .selectFrom('simulation_stages')
    .select('entered_at')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('execution_id', '=', scope.executionId)
    .where('stage', '=', 'running')
    .executeTakeFirst();
  return { execution, artifacts, agentStartedAt: running?.entered_at ?? null };
}

export function insertPass(
  executor: DatabaseExecutor,
  input: RunScope & {
    readonly executionId: string;
    readonly brandVaultVersionId: string;
    readonly setupFingerprint: string;
    readonly agentFingerprint: string;
    readonly now: Date;
  },
) {
  return executor
    .insertInto('simulation_judging_passes')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      run_id: input.runId,
      execution_id: input.executionId,
      brand_vault_version_id: input.brandVaultVersionId,
      setup_fingerprint: input.setupFingerprint,
      agent_fingerprint: input.agentFingerprint,
      state: 'judging',
      judging_status: 'judging',
      started_at: input.now,
      created_at: input.now,
      updated_at: input.now,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/** Set by a run's first pass, so the backstop stops looking at it. */
export function markJudgingStarted(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly now: Date },
) {
  return executor
    .updateTable('simulation_runs')
    .set({ judging_started_at: scope.now })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.runId)
    .where('judging_started_at', 'is', null)
    .execute();
}

/** The attempt a pass judges. */
export async function findPassAttempt(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly passId: string },
): Promise<string> {
  const pass = await executor
    .selectFrom('simulation_judging_passes')
    .select('execution_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('id', '=', scope.passId)
    .executeTakeFirstOrThrow();
  return pass.execution_id;
}

/** Ends a pass still judging; a pass already ended is left as it is. */
export async function endPass(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly passId: string;
    readonly state: 'judged' | 'failed' | 'no_record';
    readonly failureCause: string | null;
    readonly recordComplete: boolean | null;
    readonly judgingStatus?: SimulationJudgingStatus;
    readonly now: Date;
  },
): Promise<boolean> {
  const updated = await executor
    .updateTable('simulation_judging_passes')
    .set({
      state: input.state,
      judging_status:
        input.judgingStatus ??
        (input.state === 'no_record' ? 'unobservable' : input.state),
      failure_cause: input.failureCause,
      record_complete: input.recordComplete,
      ended_at: input.now,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.passId)
    .where('state', '=', 'judging')
    .executeTakeFirst();
  return updated.numUpdatedRows > 0n;
}

/** The run's passes still judging: at most one, as a workspace judges one run at a time. */
export function findOpenPasses(executor: DatabaseExecutor, scope: RunScope) {
  return executor
    .selectFrom('simulation_judging_passes')
    .select(['id', 'execution_id'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('state', '=', 'judging')
    .execute();
}

export async function retireCurrentCoverage(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly kinds: readonly JudgedKind[] },
): Promise<void> {
  if (scope.kinds.length === 0) return;
  await executor
    .updateTable('simulation_data_point_coverage')
    .set({ is_current: false })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('kind', 'in', scope.kinds)
    .where('is_current', '=', true)
    .execute();
}

/**
 * The run's current rows of these kinds stop being current. Only the judged
 * kinds: a pass that re-asks one question leaves every other answer current.
 */
export async function retireCurrentRows(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly kinds: readonly JudgedKind[] },
): Promise<void> {
  if (scope.kinds.length === 0) return;
  await executor
    .updateTable('simulation_data_points')
    .set({ is_current: false })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('kind', 'in', scope.kinds)
    .where('is_current', '=', true)
    .execute();
  await retireCurrentCoverage(executor, scope);
}

export async function insertCoverage(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly passId: string; readonly now: Date },
  rows: readonly (Omit<CoverageRow, 'kind'> & {
    readonly kind: CoverageRow['kind'] | 'judged_phases';
  })[],
): Promise<void> {
  if (rows.length === 0) return;
  await executor
    .insertInto('simulation_data_point_coverage')
    .values(
      rows.map((row) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        run_id: scope.runId,
        pass_id: scope.passId,
        kind: row.kind,
        version: row.version,
        outcome: row.outcome,
        failure_cause: row.failureCause,
        failure_type: row.failureType ?? null,
        failed_checks:
          row.failedChecks === null ? null : JSON.stringify(row.failedChecks),
        is_current: true,
        created_at: scope.now,
      })),
    )
    .execute();
}

export async function insertDataPoints(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly passId: string; readonly now: Date },
  rows: readonly DataPointRow[],
): Promise<void> {
  if (rows.length === 0) return;
  await executor
    .insertInto('simulation_data_points')
    .values(
      rows.map((row) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        run_id: scope.runId,
        pass_id: scope.passId,
        kind: row.kind,
        version: row.version,
        subject_product_kind: row.subjectProduct?.kind ?? null,
        subject_product_key: keyOf(row.subjectProduct),
        subject_unlisted_name: unlistedNameOf(row.subjectProduct),
        subject_step_seq: row.subjectStepSeq,
        subject_surface: row.subjectSurface,
        subject_step_key: row.subjectStepKey,
        subject_signal_key: row.subjectSignalKey,
        matched_alternative_key: row.matchedAlternativeKey,
        response_status: row.responseStatus,
        error_code: row.errorCode,
        event_id: row.eventId ?? null,
        subject_host: row.subjectHost ?? null,
        fault_class: row.faultClass ?? null,
        request_summary: row.requestSummary ?? null,
        recovered: row.recovered ?? null,
        subject_place: row.subjectPlace,
        response_text: row.responseText,
        flag: row.flag,
        count: row.count,
        chosen_product_kind: row.chosenProduct?.kind ?? null,
        chosen_product_key: keyOf(row.chosenProduct),
        chosen_unlisted_name: unlistedNameOf(row.chosenProduct),
        no_choice_reason: row.noChoiceReason,
        claimed_outcome: row.claimedOutcome,
        failure_kind: row.failureKind,
        signal_verdict: row.signalVerdict,
        deciding: row.deciding,
        outcome: row.outcome,
        evidence_seq: row.evidenceSeq,
        evidence_text: row.evidenceText,
        model_answered: row.modelAnswered,
        received_bytes: row.receivedBytes,
        is_current: true,
        created_at: scope.now,
      })),
    )
    .execute();
}

/** A product as two columns: its vault key, or the name the agent wrote. */
function keyOf(product: JudgedProductRef | null): string | null {
  return product === null || product.kind === 'unlisted' ? null : product.key;
}

function unlistedNameOf(product: JudgedProductRef | null): string | null {
  return product?.kind === 'unlisted' ? product.name : null;
}

/** Publishes the pass under the caller's run lock, so current is unique even across retries. */
export async function publishPass(
  executor: DatabaseExecutor,
  input: RunScope & {
    readonly passId: string;
    readonly validity: SimulationRunValidity;
    readonly observability: SimulationRecordObservability;
    readonly askType: SimulationAskType;
    readonly status: SimulationJudgingStatus;
    readonly conclusion: SimulationJudgingConclusion | null;
    readonly flags?: readonly string[];
    readonly phaseWrite?: { readonly result: PhaseResult; readonly now: Date };
  },
): Promise<void> {
  const passes = () =>
    executor
      .updateTable('simulation_judging_passes')
      .where('org_id', '=', input.orgId)
      .where('workspace_id', '=', input.workspaceId)
      .where('run_id', '=', input.runId);
  // An in-flight judgment may finish after the historical billing cleanup.
  const billingSkip = await executor
    .selectFrom('simulation_judging_passes')
    .select('execution_id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('is_current', '=', true)
    .where('run_validity', '=', 'excluded_provider_credit')
    .executeTakeFirst();
  if (billingSkip !== undefined) {
    const attempt = await findPassAttempt(executor, input);
    if (attempt === billingSkip.execution_id) return;
  }
  await executor
    .updateTable('simulation_judged_phases')
    .set({ is_current: false })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('run_id', '=', input.runId)
    .where('is_current', '=', true)
    .execute();
  await passes()
    .set({ is_current: false })
    .where('is_current', '=', true)
    .execute();
  const updated = await passes()
    .set({
      is_current: true,
      run_validity: input.validity,
      record_observability: input.observability,
      ask_type: input.askType,
      judging_status: input.status,
      conclusion:
        input.conclusion === null ? null : JSON.stringify(input.conclusion),
      consistency_flags: [...(input.flags ?? [])],
    })
    .where('id', '=', input.passId)
    .executeTakeFirst();
  if (updated.numUpdatedRows !== 1n) {
    throw new InvariantViolationError(
      `judging pass ${input.passId} could not be published for run ${input.runId}`,
    );
  }
  if (input.phaseWrite !== undefined) {
    await writePhaseResult(
      executor,
      { ...input, now: input.phaseWrite.now },
      input.phaseWrite.result,
    );
  } else {
    await retirePhaseCoverage(executor, input);
  }
}

async function retirePhaseCoverage(
  executor: DatabaseExecutor,
  scope: RunScope,
) {
  await executor
    .updateTable('simulation_data_point_coverage')
    .set({ is_current: false })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('kind', '=', 'judged_phases')
    .where('is_current', '=', true)
    .execute();
}

export async function writePhaseResult(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly passId: string; readonly now: Date },
  result: PhaseResult,
): Promise<void> {
  const existing = await executor
    .selectFrom('simulation_data_point_coverage')
    .select('outcome')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('pass_id', '=', scope.passId)
    .where('kind', '=', 'judged_phases')
    .executeTakeFirst();
  if (
    existing?.outcome === 'judged' ||
    (existing !== undefined && result.kind === 'failed')
  )
    return;
  if (existing === undefined) {
    await retirePhaseCoverage(executor, scope);
    await insertCoverage(executor, scope, [
      {
        kind: 'judged_phases',
        version: PHASE_CLASSIFIER_VERSION,
        outcome: result.kind,
        failureCause: result.kind === 'failed' ? result.cause : null,
        failedChecks: null,
      },
    ]);
  } else {
    await executor
      .updateTable('simulation_data_point_coverage')
      .set({
        outcome: 'judged',
        version: PHASE_CLASSIFIER_VERSION,
        failure_cause: null,
        created_at: scope.now,
      })
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('run_id', '=', scope.runId)
      .where('pass_id', '=', scope.passId)
      .where('kind', '=', 'judged_phases')
      .where('outcome', '=', 'failed')
      .where('is_current', '=', true)
      .execute();
  }
  if (result.kind === 'judged') {
    await executor
      .insertInto('simulation_judged_phases')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        run_id: scope.runId,
        pass_id: scope.passId,
        is_current: true,
        classifier_version: PHASE_CLASSIFIER_VERSION,
        judged_at: scope.now,
        ...result.totals,
      })
      .execute();
  }
}

const AUDIT_RESPONSE_CHARS = 4000;

export async function insertLlmCall(
  executor: DatabaseExecutor,
  scope: RunScope & { readonly passId: string },
  call: LlmCallAudit,
): Promise<void> {
  const pass = executor
    .selectFrom('simulation_judging_passes')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('id', '=', scope.passId);
  await executor
    .insertInto('simulation_judging_llm_calls')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      pass_id: (await pass.executeTakeFirstOrThrow()).id,
      kind: call.kind === 'job_done' ? 'signal' : call.kind,
      prompt_version: call.promptVersion,
      model_requested: call.modelRequested,
      model_answered: call.modelAnswered,
      attempt: call.attempt,
      validator_status: call.validatorStatus,
      latency_ms: call.latencyMs,
      input_tokens: call.inputTokens,
      output_tokens: call.outputTokens,
      provider_request_id: call.requestId,
      raw_response_truncated:
        call.rawResponse === null
          ? null
          : [...call.rawResponse]
              .slice(0, AUDIT_RESPONSE_CHARS)
              .join('')
              .replaceAll('\u0000', '�')
              .toWellFormed(),
    })
    .execute();
}

export async function currentPassConclusion(
  executor: DatabaseExecutor,
  scope: RunScope & {
    readonly executionId: string;
    readonly askType: SimulationAskType;
  },
): Promise<SimulationJudgingConclusion | undefined> {
  const pass = await executor
    .selectFrom('simulation_judging_passes')
    .select('conclusion')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('run_id', '=', scope.runId)
    .where('execution_id', '=', scope.executionId)
    .where('ask_type', '=', scope.askType)
    .where('is_current', '=', true)
    .executeTakeFirst();
  if (pass?.conclusion == null) return undefined;
  try {
    return simulationJudgingConclusionSchema.parse(pass.conclusion);
  } catch (error: unknown) {
    if (!(error instanceof ZodError)) throw error;
    throw new InvariantViolationError(
      `run ${scope.runId} has an invalid current judging conclusion`,
      { cause: error },
    );
  }
}
