/** Builders for the simulation analytics integration tests. */
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  ScenarioKind,
  SimulationOutcome,
  SimulationRunEnding,
} from '@agentrail/db';
import {
  KIND_VERSIONS,
  type JudgedKind,
} from '../../src/modules/simulation-judging/catalogue.js';
import { insertPass } from '../../src/modules/simulation-judging/judging-repository.js';
import { writeJudgment } from '../../src/modules/simulation-judging/judging-write.js';
import type {
  DataPointRow,
  JudgmentRows,
} from '../../src/modules/simulation-judging/judgment-rows.js';
import { insertActiveOrganizationGraph } from './auth-tenancy-builders.js';
import {
  endedRunFingerprints,
  insertWorkflowVersion,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
  simulationRunBuilder,
  storedRecordParts,
} from './simulation-builders.js';

export const day = (n: number) => new Date(Date.UTC(2026, 10, n, 10));
export const window = { from: day(1), to: day(20) };

export async function insertMailer(db: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const { workflowVersionId, brandVaultVersionId } =
    await insertWorkflowVersion(db, {
      ...scope,
      content: { schemaVersion: 1 },
    });
  const topic = await db
    .insertInto('topics')
    .values({ ...ids(scope), name: 'Transactional email' })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { graph, scope, workflowVersionId, brandVaultVersionId, topic };
}
export type Mailer = Awaited<ReturnType<typeof insertMailer>>;

export const ids = (scope: {
  readonly orgId: string;
  readonly workspaceId: string;
}) => ({
  org_id: scope.orgId,
  workspace_id: scope.workspaceId,
});

/** A scenario of Mailer's and its version 1. */
export async function insertScenario(
  db: DatabaseExecutor,
  mailer: Mailer,
  kind: ScenarioKind,
  workflow: boolean,
) {
  const scenario = await db
    .insertInto('scenarios')
    .values({
      ...ids(mailer.scope),
      topic_id: mailer.topic.id,
      kind,
      product_key: 'mailer',
      competitor_key: kind === 'head_to_head' ? 'postmark' : null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const version = await db
    .insertInto('scenario_versions')
    .values({
      ...ids(mailer.scope),
      scenario_id: scenario.id,
      version: 1,
      ask_text: 'Send an invoice email from our Node backend.',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return {
    id: version.id,
    scenarioId: scenario.id,
    kind,
    workflowVersionId: workflow ? mailer.workflowVersionId : null,
  };
}
export type Scenario = Awaited<ReturnType<typeof insertScenario>>;

export async function insertPair(db: DatabaseExecutor, name: string) {
  const agent = await simulationAgentBuilder({ name }).insert(db);
  const model = await simulationAgentModelBuilder({ agentId: agent.id }).insert(
    db,
  );
  return { agent, model };
}
export type Pair = Awaited<ReturnType<typeof insertPair>>;

export const EMPTY: Omit<DataPointRow, 'kind' | 'version'> = {
  subjectProduct: null,
  subjectStepSeq: null,
  subjectSurface: null,
  subjectStepKey: null,
  subjectSignalKey: null,
  matchedAlternativeKey: null,
  responseStatus: null,
  errorCode: null,
  subjectPlace: null,
  responseText: null,
  flag: null,
  count: null,
  chosenProduct: null,
  noChoiceReason: null,
  claimedOutcome: null,
  failureKind: null,
  signalVerdict: null,
  deciding: null,
  outcome: null,
  evidenceSeq: null,
  evidenceText: null,
  modelAnswered: null,
  receivedBytes: null,
};
export const point = (kind: JudgedKind, fields: Partial<DataPointRow>) => ({
  ...EMPTY,
  ...fields,
  kind,
  version: KIND_VERSIONS[kind],
});
export const judged = (kind: JudgedKind) => ({
  kind,
  version: KIND_VERSIONS[kind],
  outcome: 'judged' as const,
  failureCause: null,
  failedChecks: null,
});

export const outcome = (value: SimulationOutcome): JudgmentRows => ({
  coverage: [judged('outcome')],
  dataPoints: [point('outcome', { outcome: value })],
  failures: [],
});

/** A final choice of Mailer or Postmark. */
export const chose = (
  kind: 'workspace_product' | 'competitor',
  key: string,
): JudgmentRows => ({
  coverage: [judged('final_choice')],
  dataPoints: [
    point('final_choice', {
      chosenProduct: { kind, key },
      modelAnswered: 'claude-haiku-5-5',
      evidenceSeq: 30,
      evidenceText: `I'd go with ${key}.`,
    }),
  ],
  failures: [],
});

export interface RunInput {
  readonly pair: Pair;
  readonly scenario: Scenario;
  readonly at: Date;
  readonly ending?: SimulationRunEnding;
  readonly served?: string;
  /** The attempt's usage; null for an agent that reports none. */
  readonly usage?: {
    readonly input: bigint;
    readonly output: bigint;
    readonly reasoning: bigint | null;
  } | null;
  /** Each judging pass in turn; none leaves the run waiting for judging. */
  readonly judging: readonly JudgmentRows[];
}

export async function insertEndedRun(
  runtime: DatabaseRuntime,
  mailer: Mailer,
  input: RunInput,
) {
  const db = runtime.db;
  const ending = input.ending ?? 'finished';
  const run = await simulationRunBuilder({
    ...mailer.scope,
    createdBy: mailer.graph.user.id,
    agentId: input.pair.agent.id,
    agentName: input.pair.agent.name,
    agentImageDigest: input.pair.agent.image_digest,
    agentModelId: input.pair.model.id,
    createdAt: input.at,
  }).insert(db);
  const execution = await db
    .insertInto('simulation_executions')
    .values({
      ...ids(mailer.scope),
      run_id: run.id,
      attempt: 1,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: input.at,
      ending,
      ending_cause: 'agent exited 0',
      record_prefix: `records/${run.id}/exec/`,
      record_parts: storedRecordParts,
      closed_by: 'runner',
      agent_reported_version: '0.166.0',
      started_at: input.at,
      ended_at: input.at,
      created_at: input.at,
      updated_at: input.at,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .updateTable('simulation_runs')
    .set({
      run_kind: 'scenario',
      product_key: 'mailer',
      scenario_version_id: input.scenario.id,
      scenario_kind: input.scenario.kind,
      named_alternative:
        input.scenario.kind === 'head_to_head' ? 'postmark' : null,
      workflow_version_id: input.scenario.workflowVersionId,
      brand_vault_version_id: mailer.brandVaultVersionId,
      state: 'ended',
      ...endedRunFingerprints,
      ending,
      ending_cause: 'agent exited 0',
      ended_at: input.at,
      current_execution_id: execution.id,
    })
    .where('id', '=', run.id)
    .execute();
  if (input.usage !== null)
    await db
      .insertInto('simulation_execution_usage')
      .values({
        ...ids(mailer.scope),
        run_id: run.id,
        execution_id: execution.id,
        provider: 'openai',
        model: input.served ?? 'gpt-6.1-sol-2026-10-01',
        input_tokens: input.usage?.input ?? 40_000n,
        output_tokens: input.usage?.output ?? 6_000n,
        reasoning_tokens: input.usage?.reasoning ?? null,
        cache_read_tokens: 0n,
        cache_write_tokens: 0n,
        provider_calls: 12,
      })
      .execute();
  const runScope = { ...mailer.scope, runId: run.id };
  for (const rows of input.judging) {
    const pass = await insertPass(db, {
      ...runScope,
      executionId: execution.id,
      brandVaultVersionId: mailer.brandVaultVersionId,
      setupFingerprint: endedRunFingerprints.setup_fingerprint,
      agentFingerprint: endedRunFingerprints.agent_fingerprint,
      now: input.at,
    });
    await writeJudgment(db, {
      ...runScope,
      passId: pass.id,
      recordComplete: true,
      rows,
      now: input.at,
    });
  }
  return run.id;
}
