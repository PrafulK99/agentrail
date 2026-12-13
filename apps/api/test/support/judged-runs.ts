/**
 * Judged scenario runs in a real database, as Analytics and Recommendations
 * read them: Mailer's workspace (labelled), `wf_send_email` v1 with its
 * `POST api.mailer.test/emails` step `s2`, its not-named scenario, pairs, and ended runs
 * judged pass by pass through judging's own writers.
 */
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  SimulationGateRun,
} from '@agentrail/db';

import {
  KIND_VERSIONS,
  type JudgedKind,
} from '../../src/modules/simulation-judging/catalogue.js';
import {
  endPass,
  insertCoverage,
  insertPass,
  retireCurrentCoverage,
} from '../../src/modules/simulation-judging/judging-repository.js';
import { writeJudgment } from '../../src/modules/simulation-judging/judging-write.js';
import type {
  CoverageRow,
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

/** `wf_send_email` v1: one step, `s2`, sending through the REST call. */
export const SEND_EMAIL_CONTENT = {
  schemaVersion: 1,
  steps: [
    {
      key: 's2',
      title: 'Send the email',
      cites: ['0194a1d8-2b3c-7d4e-8f50-000000000012'],
      alternatives: [
        {
          key: 'rest',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
      ],
    },
  ],
  results: [
    {
      key: 'sent',
      title: 'An email was accepted',
      confirms: 's2',
      signals: [
        {
          kind: 'request',
          key: 'sent-api',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: '2xx',
        },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
};

export async function insertMailer(db: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const { workflowVersionId, brandVaultVersionId } =
    await insertWorkflowVersion(db, {
      ...scope,
      content: SEND_EMAIL_CONTENT,
    });
  const topic = await db
    .insertInto('topics')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      name: 'Transactional email',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const scenario = await db
    .insertInto('scenarios')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      topic_id: topic.id,
      kind: 'not_named',
      product_key: 'mailer',
    })
    .returning(['id', 'product_key'])
    .executeTakeFirstOrThrow();
  const scenarioVersion = await db
    .insertInto('scenario_versions')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      scenario_id: scenario.id,
      version: 1,
      ask_text:
        'Send an invoice email from our Node backend when an order is paid.',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const workflow = await db
    .selectFrom('workflow_versions as v')
    .innerJoin('workflows as w', (join) =>
      join
        .onRef('w.id', '=', 'v.workflow_id')
        .onRef('w.org_id', '=', 'v.org_id')
        .onRef('w.workspace_id', '=', 'v.workspace_id'),
    )
    .select('w.product_key')
    .where('v.org_id', '=', scope.orgId)
    .where('v.workspace_id', '=', scope.workspaceId)
    .where('v.id', '=', workflowVersionId)
    .executeTakeFirstOrThrow();
  return {
    graph,
    scope,
    workflowVersionId,
    brandVaultVersionId,
    scenarioVersionId: scenarioVersion.id,
    scenarioProductKey: scenario.product_key,
    workflowProductKey: workflow.product_key,
  };
}
export type Mailer = Awaited<ReturnType<typeof insertMailer>>;

export async function insertPair(db: DatabaseExecutor, name: string) {
  const agent = await simulationAgentBuilder({ name }).insert(db);
  const model = await simulationAgentModelBuilder({ agentId: agent.id }).insert(
    db,
  );
  return { agent, model };
}
export type Pair = Awaited<ReturnType<typeof insertPair>>;

const EMPTY: Omit<DataPointRow, 'kind' | 'version'> = {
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
export const point = (
  kind: JudgedKind,
  fields: Partial<DataPointRow>,
  version = KIND_VERSIONS[kind],
): DataPointRow => ({ ...EMPTY, ...fields, kind, version });
export const judged = (
  kind: JudgedKind,
  version = KIND_VERSIONS[kind],
): CoverageRow => ({
  kind,
  version,
  outcome: 'judged',
  failureCause: null,
  failedChecks: null,
});

/** A run that sent through the REST call and failed once on `POST api.mailer.test/emails` with a 422. */
export function sentWithAFailure(
  mailer: Mailer,
  failureVersion = KIND_VERSIONS.failure_kind,
): JudgmentRows {
  return {
    coverage: [
      judged('outcome'),
      judged('step_reached'),
      judged('failure_kind', failureVersion),
    ],
    dataPoints: [
      point('outcome', { outcome: 'used_the_product' }),
      point('step_reached', {
        subjectStepKey: 's2',
        subjectSurface: 'api',
        matchedAlternativeKey: 'rest',
        flag: true,
      }),
      point(
        'failure_kind',
        {
          subjectStepSeq: 41,
          subjectStepKey: 's2',
          subjectSurface: 'api',
          failureKind: 'product_api_error',
          responseStatus: 422,
          errorCode: 'validation_error',
          subjectPlace: 'POST api.mailer.test/emails',
        },
        failureVersion,
      ),
    ],
    failures: [],
  };
}

export interface RunInput {
  readonly pair: Pair;
  readonly at: Date;
  readonly kind?: 'scenario' | 'gate';
  readonly gate?: SimulationGateRun;
  /** A later pass that fails, as judging's failure path ends one. */
  readonly rejudgeFails?: boolean;
  readonly harness?: string;
  /** The model the provider served, from the usage rows; null for an agent that reports none. */
  readonly served?: string | null;
  readonly judging?: readonly JudgmentRows[];
}

/** An ended run of the pair, its one attempt, its usage, and each judging pass in turn. */
export async function insertEndedRun(
  runtime: DatabaseRuntime,
  mailer: Mailer,
  input: RunInput,
) {
  const db = runtime.db;
  const kind = input.kind ?? 'scenario';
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
      org_id: mailer.scope.orgId,
      workspace_id: mailer.scope.workspaceId,
      run_id: run.id,
      attempt: 1,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: input.at,
      ending: 'finished',
      ending_cause: 'agent exited 0',
      record_prefix: `records/${run.id}/exec/`,
      record_parts: storedRecordParts,
      closed_by: 'runner',
      agent_reported_version: input.harness ?? '0.166.0',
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
      run_kind: kind,
      product_key:
        kind === 'scenario'
          ? mailer.scenarioProductKey
          : mailer.workflowProductKey,
      gate_run: kind === 'gate' ? (input.gate ?? 'known_good') : null,
      scenario_version_id:
        kind === 'scenario' ? mailer.scenarioVersionId : null,
      scenario_kind: kind === 'scenario' ? 'not_named' : null,
      workflow_version_id: mailer.workflowVersionId,
      brand_vault_version_id: mailer.brandVaultVersionId,
      state: 'ended',
      ...endedRunFingerprints,
      ending: 'finished',
      ending_cause: 'agent exited 0',
      ended_at: input.at,
      current_execution_id: execution.id,
    })
    .where('id', '=', run.id)
    .execute();
  if (input.served !== null)
    await db
      .insertInto('simulation_execution_usage')
      .values({
        org_id: mailer.scope.orgId,
        workspace_id: mailer.scope.workspaceId,
        run_id: run.id,
        execution_id: execution.id,
        provider: 'openai',
        model: input.served ?? 'gpt-6.1-sol-2026-10-01',
        input_tokens: 40_000n,
        output_tokens: 6_000n,
        cache_read_tokens: 0n,
        cache_write_tokens: 0n,
        provider_calls: 12,
      })
      .execute();
  const runScope = { ...mailer.scope, runId: run.id };
  for (const rows of input.judging ?? [sentWithAFailure(mailer)]) {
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
  if (input.rejudgeFails === true) {
    const pass = await insertPass(db, {
      ...runScope,
      executionId: execution.id,
      brandVaultVersionId: mailer.brandVaultVersionId,
      setupFingerprint: endedRunFingerprints.setup_fingerprint,
      agentFingerprint: endedRunFingerprints.agent_fingerprint,
      now: input.at,
    });
    // judging-service.ts's failure path: earlier answers stay current, the
    // failed coverage is what stops them counting.
    const cause = 'The model answered no valid kind.';
    await endPass(db, {
      ...runScope,
      passId: pass.id,
      state: 'failed',
      failureCause: cause,
      recordComplete: null,
      now: input.at,
    });
    await retireCurrentCoverage(db, { ...runScope, kinds: ['failure_kind'] });
    await insertCoverage(db, { ...runScope, passId: pass.id, now: input.at }, [
      {
        kind: 'failure_kind',
        version: KIND_VERSIONS.failure_kind,
        outcome: 'failed',
        failureCause: cause,
        failedChecks: null,
      },
    ]);
  }
  return run.id;
}
