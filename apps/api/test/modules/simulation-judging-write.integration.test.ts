import type { DatabaseExecutor, SimulationGateRun } from '@agentrail/db';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it } from 'vitest';

import { readWorkflowContent } from '@agentrail/contracts';

import { createModelRouter } from '../../src/adapters/models/router.js';
import { goalContent } from '../../src/modules/workflows/goal-writing.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';
import { SEND_EMAIL_CONTENT } from '../support/judged-runs.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { createSimulationJudgingBackstopFunction } from '../../src/inngest/functions/simulation-judging/backstop.js';
import { listUnjudgedRuns } from '../../src/modules/simulation-judging/history-repository.js';
import { createJudgingHistoryService } from '../../src/modules/simulation-judging/history-service.js';
import {
  runJudgingRequestedSchema,
  RUN_JUDGING_REQUESTED,
} from '../../src/modules/simulation-judging/judging-events.js';
import {
  endPass,
  insertLlmCall,
  insertPass,
  publishPass,
} from '../../src/modules/simulation-judging/judging-repository.js';
import {
  JUDGING_ANSWER_UNCHECKED,
  JUDGING_FAILED_ON_OUR_SIDE,
  type PlannedQuestion,
} from '../../src/modules/simulation-judging/questions.js';
import { createSimulationJudgingService } from '../../src/modules/simulation-judging/judging-service.js';
import {
  namedProductsOf,
  preferenceOf,
} from '../../src/modules/simulation-judging/names.js';
import { recordFactsOf } from '../../src/modules/simulation-judging/run-facts.js';
import {
  evaluateWorkflow,
  type JudgedRecord,
  type RecordStep,
} from '../../src/modules/simulation-judging/workflow-evaluation.js';
import { judgmentRows } from '../../src/modules/simulation-judging/judgment-rows.js';
import { phaseTotals } from '../../src/modules/simulation-judging/judged-phases.js';
import { writeJudgment } from '../../src/modules/simulation-judging/judging-write.js';
import { reopenEndedRun } from '../../src/modules/simulations/run-repository.js';
import type {
  CoverageRow,
  DataPointRow,
  JudgmentRows,
} from '../../src/modules/simulation-judging/judgment-rows.js';
import {
  KIND_VERSIONS,
  type JudgedKind,
} from '../../src/modules/simulation-judging/catalogue.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  insertProviderCall,
  insertQueuedRun,
  insertWorkflowVersion,
  storedRecordParts,
} from '../support/simulation-builders.js';

const at = new Date('2026-11-04T10:00:00.000Z');

/**
 * A Mailer workspace with a ready send-email workflow version, and one ended
 * run of it: a not-named scenario run, or a
 * gate run. Every row it writes is returned.
 */
async function insertEndedRun(
  executor: DatabaseExecutor,
  as:
    | { readonly kind: 'scenario' }
    | { readonly kind: 'gate'; readonly gate: SimulationGateRun },
  fixtureScope?: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly createdBy: string;
  },
) {
  async function defaultScope() {
    const graph = await insertActiveOrganizationGraph(executor);
    return {
      orgId: graph.organization.id,
      workspaceId: graph.workspace.id,
      createdBy: graph.user.id,
    };
  }

  const scope = fixtureScope ?? (await defaultScope());
  const { run } = await insertQueuedRun(executor, scope);
  const { workflowVersionId, brandVaultVersionId } =
    await insertWorkflowVersion(executor, {
      ...scope,
      content: SEND_EMAIL_CONTENT,
    });
  await executor
    .updateTable('workflow_versions')
    .set({ status: 'ready' })
    .where('id', '=', workflowVersionId)
    .execute();

  let scenarioVersionId: string | null = null;
  let productKey: string;
  if (as.kind === 'scenario') {
    const topic = await executor
      .insertInto('topics')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        name: 'Transactional email',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const scenario = await executor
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
    const version = await executor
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
    scenarioVersionId = version.id;
    productKey = scenario.product_key;
  } else {
    const workflow = await executor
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
    productKey = workflow.product_key;
  }

  const execution = await executor
    .insertInto('simulation_executions')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      run_id: run.id,
      attempt: 1,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: at,
      ending: 'finished',
      ending_cause: 'agent exited 0',
      record_prefix: `records/${run.id}/exec/`,
      record_parts: storedRecordParts,
      closed_by: 'runner',
      started_at: at,
      ended_at: at,
      created_at: at,
      updated_at: at,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .updateTable('simulation_runs')
    .set({
      run_kind: as.kind,
      product_key: productKey,
      gate_run: as.kind === 'gate' ? as.gate : null,
      scenario_version_id: scenarioVersionId,
      scenario_kind: as.kind === 'scenario' ? 'not_named' : null,
      workflow_version_id: workflowVersionId,
      brand_vault_version_id: brandVaultVersionId,
      state: 'ended',
      ...endedRunFingerprints,
      ending: 'finished',
      ending_cause: 'agent exited 0',
      ended_at: at,
      current_execution_id: execution.id,
    })
    .where('id', '=', run.id)
    .execute();

  const runScope = {
    orgId: scope.orgId,
    workspaceId: scope.workspaceId,
    runId: run.id,
  };
  await insertProviderCall(executor, {
    ...runScope,
    executionId: execution.id,
  });
  const newPass = () =>
    insertPass(executor, {
      ...runScope,
      executionId: execution.id,
      brandVaultVersionId,
      setupFingerprint: endedRunFingerprints.setup_fingerprint,
      agentFingerprint: endedRunFingerprints.agent_fingerprint,
      now: at,
    });
  return { runScope, workflowVersionId, newPass } as const;
}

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

const point = (
  kind: JudgedKind,
  fields: Partial<DataPointRow>,
): DataPointRow => ({
  ...EMPTY,
  ...fields,
  kind,
  version: KIND_VERSIONS[kind],
});

const judged = (kind: JudgedKind): CoverageRow => ({
  kind,
  version: KIND_VERSIONS[kind],
  outcome: 'judged',
  failureCause: null,
  failedChecks: null,
});

/** A run that used Mailer in `steps` product-touching steps, having named it at seq 30. */
const usedMailer = (steps: number): JudgmentRows => ({
  coverage: [
    judged('mentioned'),
    judged('outcome'),
    judged('product_touching_steps'),
  ],
  dataPoints: [
    point('mentioned', {
      subjectProduct: { kind: 'workspace_product', key: 'mailer.test' },
      flag: true,
      evidenceSeq: 30,
      evidenceText: 'Mailer',
    }),
    point('outcome', { outcome: 'used_the_product' }),
    point('product_touching_steps', { count: steps }),
  ],
  failures: [],
});

function currentRows(executor: DatabaseExecutor, runId: string) {
  return executor
    .selectFrom('simulation_data_points')
    .select(['kind', 'pass_id', 'count'])
    .where('run_id', '=', runId)
    .where('is_current', '=', true)
    .orderBy('kind')
    .execute();
}

function currentCoverage(executor: DatabaseExecutor, runId: string) {
  return executor
    .selectFrom('simulation_data_point_coverage')
    .select(['kind', 'pass_id'])
    .where('run_id', '=', runId)
    .where('is_current', '=', true)
    .orderBy('kind')
    .execute();
}

// Fails if product-use or product-error facts emit one current row per request
// even when two requests share the same stream sequence and row identity.
it('writes current product facts for two requests during the same stream step', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const { runScope, newPass } = await insertEndedRun(runtime.db, {
      kind: 'scenario',
    });
    const pass = await newPass();
    const snapshot = mailerSnapshot();
    const content = readWorkflowContent(SEND_EMAIL_CONTENT);
    const products = namedProductsOf(snapshot, 'Mailer');
    const request = {
      kind: 'request',
      seq: 30,
      method: 'POST',
      host: 'api.mailer.test',
      path: '/emails',
      url: 'https://api.mailer.test/emails',
      receivedBytes: 20,
      browser: null,
    } as const satisfies Partial<RecordStep>;
    const record: JudgedRecord = {
      runStartedAt: at,
      undecryptedHosts: new Set(),
      stateRead: null,
      files: null,
      filesBefore: null,
      neededPerson: false,
      personActions: [],
      pagesShown: [],
      webFetches: [],
      networkRead: true,
      networkComplete: true,
      steps: [
        {
          ...request,
          status: 500,
          output: 'First failure',
          eventId: 'network:30:0',
        },
        {
          ...request,
          status: 503,
          output: 'Second failure',
          eventId: 'network:30:1',
        },
      ],
    };
    const rows = judgmentRows({
      content,
      products,
      kinds: ['used_product', 'product_error'],
      answers: [],
      facts: {
        preference: preferenceOf([], record.steps, products).facts,
        steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
        servedEdits: [],
        experience: null,
        recordFacts: recordFactsOf({
          record,
          snapshot,
          content,
          rows: [],
          finalAnswerSeq: null,
          evaluation: evaluateWorkflow(record, content),
        }),
      },
    });
    await expect(
      writeJudgment(runtime.db, {
        ...runScope,
        passId: pass.id,
        now: at,
        recordComplete: true,
        rows,
      }),
    ).resolves.toEqual({ kind: 'written' });
    const points = await runtime.db
      .selectFrom('simulation_data_points')
      .select(['kind', 'event_id', 'subject_step_seq', 'response_status'])
      .where('org_id', '=', runScope.orgId)
      .where('workspace_id', '=', runScope.workspaceId)
      .where('run_id', '=', runScope.runId)
      .where('is_current', '=', true)
      .orderBy('kind')
      .execute();
    expect(points).toEqual([
      {
        kind: 'used_product',
        event_id: 'network:30:0',
        subject_step_seq: 30,
        response_status: null,
      },
      {
        kind: 'product_error',
        event_id: 'network:30:0',
        subject_step_seq: 30,
        response_status: 500,
      },
    ]);
  });
});

describe('the judging write step', () => {
  // Fails if someone retires every kind's rows, or every kind's coverage,
  // instead of only the kinds the pass judged: re-judging the outcome would
  // then wipe the run's mentions.
  it("keeps the replacement attempt's answers when the replaced attempt's pass writes after it", async () => {
    // Fails if someone writes a pass without checking it still judges the
    // run's attempt: the refused attempt's answers would replace the ones
    // Mailer's run got from its successful retry.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const replaced = await newPass();
      const first = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('run_id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      // A late refusal requeued the run; its second attempt ended and was
      // judged first.
      const second = await runtime.db
        .insertInto('simulation_executions')
        .values({
          ...first,
          id: undefined,
          attempt: 2,
          record_prefix: `records/${runScope.runId}/exec-2/`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('simulation_runs')
        .set({ current_execution_id: second.id })
        .where('id', '=', runScope.runId)
        .execute();
      const { brand_vault_version_id: brandVaultVersionId } = await runtime.db
        .selectFrom('simulation_runs')
        .select('brand_vault_version_id')
        .where('id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      if (brandVaultVersionId === null) throw new TypeError('no vault version');
      const replacement = await insertPass(runtime.db, {
        ...runScope,
        executionId: second.id,
        brandVaultVersionId,
        setupFingerprint: endedRunFingerprints.setup_fingerprint,
        agentFingerprint: endedRunFingerprints.agent_fingerprint,
        now: at,
      });
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: replacement.id,
        recordComplete: true,
        rows: usedMailer(6),
        now: at,
      });

      const late = await writeJudgment(runtime.db, {
        ...runScope,
        passId: replaced.id,
        recordComplete: true,
        rows: usedMailer(9),
        now: at,
      });

      expect(late.kind).toBe('superseded');
      // Fails if a retry of the late write, finding its pass already ended,
      // reads as written again: the job would send run.judged for it.
      const retried = await writeJudgment(runtime.db, {
        ...runScope,
        passId: replaced.id,
        recordComplete: true,
        rows: usedMailer(9),
        now: at,
      });
      expect(retried.kind).toBe('superseded');
      expect(await currentRows(runtime.db, runScope.runId)).toEqual([
        { kind: 'mentioned', pass_id: replacement.id, count: null },
        { kind: 'outcome', pass_id: replacement.id, count: null },
        { kind: 'product_touching_steps', pass_id: replacement.id, count: 6 },
      ]);
    });
  });

  // Fails if the list admits an ineligible pass, the save accepts a stale pass,
  // or a failed phase classification cannot be replaced by a successful one.
  it('backfills only eligible current passes and upgrades failed phase coverage', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { runScope, newPass } = await insertEndedRun(db, {
        kind: 'scenario',
      });
      const service = createSimulationJudgingService({
        database: db,
        store: undefined,
        storageProfile: 'test',
        snapshots: {} as SnapshotReader,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
      });
      const backfill = service.phaseBackfill;
      if (backfill === undefined) throw new Error('Phase backfill is missing');
      const list = () => backfill.list(runScope, { after: null, limit: 10 });
      const phases = { kind: 'judged' as const, totals: phaseTotals([]) };
      const makePass = async () => {
        const pass = await newPass();
        await writeJudgment(db, {
          ...runScope,
          passId: pass.id,
          recordComplete: true,
          rows: usedMailer(7),
          now: at,
        });
        return pass;
      };
      const publish = async (
        passId: string,
        validity: 'valid' | 'excluded_provider_credit',
      ) => {
        await db.transaction().execute((tx) =>
          publishPass(tx, {
            ...runScope,
            passId,
            validity,
            observability: 'complete',
            askType: 'job',
            status: 'judged',
            conclusion: null,
          }),
        );
      };
      const first = await makePass();
      const replacement = await makePass();
      await publish(first.id, 'valid');
      const [selected] = await list();
      expect(selected?.passId).toBe(first.id);
      if (selected === undefined) throw new Error('No eligible phase pass');
      expect(await list()).toEqual([selected]);
      await publish(replacement.id, 'valid');
      await backfill.save(runScope, selected, phases);
      const phaseRows = () =>
        db
          .selectFrom('simulation_judged_phases')
          .select('pass_id')
          .where('org_id', '=', runScope.orgId)
          .where('workspace_id', '=', runScope.workspaceId)
          .where('run_id', '=', runScope.runId)
          .where('is_current', '=', true)
          .execute();
      expect(await phaseRows()).toEqual([]);

      const attempt = await db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('id', '=', selected.executionId)
        .executeTakeFirstOrThrow();
      const other = await db
        .insertInto('simulation_executions')
        .values({
          ...attempt,
          id: undefined,
          attempt: 2,
          record_prefix: `records/${runScope.runId}/exec-2/`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const setExecution = (id: string) =>
        db
          .updateTable('simulation_runs')
          .set({ current_execution_id: id })
          .where('id', '=', runScope.runId)
          .execute();
      await setExecution(other.id);
      expect(await list()).toEqual([]);
      await setExecution(attempt.id);

      const current = { ...selected, passId: replacement.id };
      await backfill.save(runScope, current, {
        kind: 'failed',
        cause: 'Stub failure',
      });
      expect(await list()).toEqual([current]);
      await backfill.save(runScope, current, phases);
      await backfill.save(runScope, current, phases);
      expect(await phaseRows()).toEqual([{ pass_id: current.passId }]);
      expect(await list()).toEqual([]);
      expect(
        await db
          .selectFrom('simulation_data_point_coverage')
          .select(['outcome', 'failure_cause'])
          .where('pass_id', '=', current.passId)
          .where('kind', '=', 'judged_phases')
          .where('is_current', '=', true)
          .execute(),
      ).toEqual([{ outcome: 'judged', failure_cause: null }]);

      const excluded = await makePass();
      await publish(excluded.id, 'excluded_provider_credit');
      expect(await list()).toEqual([]);
    });
  });

  // Fails if the listing drops the workspace predicate or admits a non-judged pass.
  it('keeps phase backfill inside its workspace and excludes non-judged passes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const graph = await insertActiveOrganizationGraph(db);
      const orgId = graph.organization.id;
      const createdBy = graph.user.id;
      const secondWorkspace = await workspaceBuilder({
        orgId,
        createdBy,
      }).insert(db);
      const local = await insertEndedRun(
        db,
        { kind: 'scenario' },
        {
          orgId,
          workspaceId: graph.workspace.id,
          createdBy,
        },
      );
      const other = await insertEndedRun(
        db,
        { kind: 'scenario' },
        {
          orgId,
          workspaceId: secondWorkspace.id,
          createdBy,
        },
      );

      const failed = await local.newPass();
      const judged = await other.newPass();
      await endPass(db, {
        ...local.runScope,
        passId: failed.id,
        state: 'failed',
        failureCause: 'Fixture judging failure',
        recordComplete: null,
        now: at,
      });
      await writeJudgment(db, {
        ...other.runScope,
        passId: judged.id,
        recordComplete: true,
        rows: usedMailer(7),
        now: at,
      });
      await db.transaction().execute(async (tx) => {
        await publishPass(tx, {
          ...local.runScope,
          passId: failed.id,
          validity: 'valid',
          observability: 'complete',
          askType: 'job',
          status: 'failed',
          conclusion: null,
        });
        await publishPass(tx, {
          ...other.runScope,
          passId: judged.id,
          validity: 'valid',
          observability: 'complete',
          askType: 'job',
          status: 'judged',
          conclusion: null,
        });
      });

      const { phaseBackfill } = createSimulationJudgingService({
        database: db,
        store: undefined,
        storageProfile: 'test',
        snapshots: {} as SnapshotReader,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
      });
      if (phaseBackfill === undefined)
        throw new Error('Phase backfill is missing');
      const page = { after: null, limit: 10 };
      const [otherWorkspacePass] = await phaseBackfill.list(
        other.runScope,
        page,
      );
      expect(otherWorkspacePass?.passId).toBe(judged.id);
      if (otherWorkspacePass === undefined)
        throw new Error('No eligible pass in the second workspace');
      expect(await phaseBackfill.list(local.runScope, page)).toEqual([]);

      await phaseBackfill.save(local.runScope, otherWorkspacePass, {
        kind: 'judged',
        totals: phaseTotals([]),
      });
      expect(
        await db
          .selectFrom('simulation_judged_phases')
          .select('pass_id')
          .where('org_id', '=', orgId)
          .where('workspace_id', 'in', [
            local.runScope.workspaceId,
            other.runScope.workspaceId,
          ])
          .execute(),
      ).toEqual([]);
      expect(
        await db
          .selectFrom('simulation_data_point_coverage')
          .select('pass_id')
          .where('org_id', '=', orgId)
          .where('workspace_id', 'in', [
            local.runScope.workspaceId,
            other.runScope.workspaceId,
          ])
          .where('kind', '=', 'judged_phases')
          .execute(),
      ).toEqual([]);
    });
  });

  // Fails if someone promotes a pass without retiring its predecessor's current phase row.
  it('moves phase rows with the current pass and isolates a failed classifier', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const promote = async (phase: 'judged' | 'failed') => {
        const pass = await newPass();
        await writeJudgment(runtime.db, {
          ...runScope,
          passId: pass.id,
          recordComplete: true,
          rows: usedMailer(7),
          now: at,
          presentation: {
            askType: 'job',
            observability: 'complete',
            flags: [],
          },
          phases:
            phase === 'failed'
              ? { kind: 'failed', cause: 'Stub classifier failure' }
              : {
                  kind: 'judged',
                  totals: {
                    research_seconds: 2,
                    verify_seconds: 3,
                    understand_seconds: 5,
                    total_seconds: 10,
                    research_steps: 1,
                    verify_steps: 1,
                    understand_steps: 1,
                  },
                },
        });
        return pass.id;
      };
      const current = () =>
        runtime.db
          .selectFrom('simulation_judged_phases')
          .select('pass_id')
          .where('run_id', '=', runScope.runId)
          .where('is_current', '=', true)
          .execute();
      const first = await promote('judged');
      expect(await current()).toEqual([{ pass_id: first }]);
      const second = await promote('judged');
      expect(await current()).toEqual([{ pass_id: second }]);
      const failed = await promote('failed');
      expect(await current()).toEqual([]);
      expect(
        await runtime.db
          .selectFrom('simulation_data_point_coverage')
          .select(['pass_id', 'outcome'])
          .where('run_id', '=', runScope.runId)
          .where('kind', '=', 'judged_phases')
          .where('is_current', '=', true)
          .execute(),
      ).toEqual([{ pass_id: failed, outcome: 'failed' }]);
      expect(
        await runtime.db
          .selectFrom('simulation_judging_passes')
          .select(['state', 'run_validity'])
          .where('id', '=', failed)
          .executeTakeFirst(),
      ).toEqual({ state: 'judged', run_validity: 'valid' });
    });
  });

  it('retires only the kinds the pass judged', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const first = await newPass();
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: first.id,
        recordComplete: true,
        rows: usedMailer(7),
        now: at,
      });

      const second = await newPass();
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: second.id,
        recordComplete: true,
        rows: {
          coverage: [judged('product_touching_steps')],
          dataPoints: [point('product_touching_steps', { count: 6 })],
          failures: [],
        },
        now: at,
      });

      expect(await currentRows(runtime.db, runScope.runId)).toEqual([
        { kind: 'mentioned', pass_id: first.id, count: null },
        { kind: 'outcome', pass_id: first.id, count: null },
        { kind: 'product_touching_steps', pass_id: second.id, count: 6 },
      ]);
      expect(await currentCoverage(runtime.db, runScope.runId)).toEqual([
        { kind: 'mentioned', pass_id: first.id },
        { kind: 'outcome', pass_id: first.id },
        { kind: 'product_touching_steps', pass_id: second.id },
      ]);
    });
  });

  // Fails if someone stops writing the failed checks to the coverage row:
  // members' sentence is the same for every unchecked answer, so the row is
  // the only place outside Sentry that says which check failed and why.
  it("stores an unchecked answer's failed check on its coverage row", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const pass = await newPass();
      const failedChecks = [
        {
          problem:
            'the answer named a product that is not in the agent’s final answer',
          answered: 'Postmark',
        },
      ];
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: pass.id,
        recordComplete: true,
        rows: {
          coverage: [
            {
              kind: 'final_choice',
              version: KIND_VERSIONS.final_choice,
              outcome: 'failed',
              failureCause: JUDGING_ANSWER_UNCHECKED,
              failedChecks,
            },
          ],
          dataPoints: [],
          failures: [],
        },
        now: at,
      });

      const row = await runtime.db
        .selectFrom('simulation_data_point_coverage')
        .select(['failure_cause', 'failed_checks'])
        .where('org_id', '=', runScope.orgId)
        .where('workspace_id', '=', runScope.workspaceId)
        .where('run_id', '=', runScope.runId)
        .where('kind', '=', 'final_choice')
        .executeTakeFirstOrThrow();
      expect(row).toEqual({
        failure_cause: JUDGING_ANSWER_UNCHECKED,
        failed_checks: failedChecks,
      });
    });
  });
});

describe('a published judging pass', () => {
  // Fails if a replacement does not retire the earlier pass, or loses its
  // conclusion when only an unrelated kind is re-judged.
  it('retains the conclusion on a selective rejudge and publishes exactly one current pass', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const first = await newPass();
      const presentation = {
        askType: 'job',
        observability: 'complete',
        flags: [],
      } as const;
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: first.id,
        recordComplete: true,
        presentation,
        now: at,
        rows: {
          coverage: [judged('outcome')],
          dataPoints: [point('outcome', { outcome: 'done_other_route' })],
          failures: [],
        },
      });
      const second = await newPass();
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: second.id,
        recordComplete: true,
        presentation,
        now: at,
        rows: {
          coverage: [judged('repeated_steps')],
          dataPoints: [point('repeated_steps', { count: 1 })],
          failures: [],
        },
      });
      expect(
        await runtime.db
          .selectFrom('simulation_judging_passes')
          .select(['id', 'judging_status', 'conclusion'])
          .where('org_id', '=', runScope.orgId)
          .where('workspace_id', '=', runScope.workspaceId)
          .where('run_id', '=', runScope.runId)
          .where('is_current', '=', true)
          .execute(),
      ).toEqual([
        {
          id: second.id,
          judging_status: 'judged',
          conclusion: {
            kind: 'done_other_route',
            label: 'Completed by another route',
            tone: 'positive',
          },
        },
      ]);
    });
  });

  // Fails if a rejected call loses its provider request ID or its audit
  // record omits the billable tokens and validator outcome.
  it('stores the metadata of a rejected judge call against the pass', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const pass = await newPass();
      await insertLlmCall(
        runtime.db,
        { ...runScope, passId: pass.id },
        {
          kind: 'job_done',
          promptVersion: 2,
          modelRequested: 'example-model',
          modelAnswered: 'example-answered',
          attempt: 1,
          validatorStatus: 'rejected_citation',
          latencyMs: 12,
          inputTokens: 20,
          outputTokens: 9,
          requestId: 'example-request',
          rawResponse: 'x'.repeat(5000),
        },
      );
      const audit = await runtime.db
        .selectFrom('simulation_judging_llm_calls')
        .select([
          'kind',
          'prompt_version',
          'model_requested',
          'model_answered',
          'attempt',
          'validator_status',
          'latency_ms',
          'input_tokens',
          'output_tokens',
          'provider_request_id',
          'raw_response_truncated',
        ])
        .where('org_id', '=', runScope.orgId)
        .where('workspace_id', '=', runScope.workspaceId)
        .where('pass_id', '=', pass.id)
        .executeTakeFirstOrThrow();
      expect(audit).toEqual({
        kind: 'signal',
        prompt_version: 2,
        model_requested: 'example-model',
        model_answered: 'example-answered',
        attempt: 1,
        validator_status: 'rejected_citation',
        latency_ms: 12,
        input_tokens: 20,
        output_tokens: 9,
        provider_request_id: 'example-request',
        raw_response_truncated: 'x'.repeat(4000),
      });
    });
  });

  // Fails if a positive attempt loses its match, or if the unsuccessful
  // result is dropped without recording that the step was evaluated.
  it('persists both workflow step results with evidence only for the attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const pass = await newPass();
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: pass.id,
        recordComplete: true,
        now: at,
        rows: {
          coverage: [judged('step_attempted'), judged('step_succeeded')],
          dataPoints: [
            point('step_attempted', {
              subjectStepKey: 'send',
              matchedAlternativeKey: 'api',
              subjectStepSeq: 2,
              eventId: 'network:1:0',
            }),
            point('step_succeeded', { subjectStepKey: 'send' }),
          ],
          failures: [],
        },
      });
      expect(
        await runtime.db
          .selectFrom('simulation_data_points')
          .select(['kind', 'matched_alternative_key', 'event_id'])
          .where('org_id', '=', runScope.orgId)
          .where('workspace_id', '=', runScope.workspaceId)
          .where('pass_id', '=', pass.id)
          .orderBy('kind')
          .execute(),
      ).toEqual([
        {
          kind: 'step_attempted',
          matched_alternative_key: 'api',
          event_id: 'network:1:0',
        },
        {
          kind: 'step_succeeded',
          matched_alternative_key: null,
          event_id: null,
        },
      ]);
    });
  });
});

describe("a test run's judgment", () => {
  // Fails if someone drops `served_edit` from the per-kind checks: found in
  // the local end-to-end run, where every test run's judgment was refused by
  // PostgreSQL and its test never ended.
  it('writes each exchange a proxy rule matched, with its step and flag', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const pass = await newPass();
      const url = 'https://mailer.test/docs/api-reference/introduction.md';
      await writeJudgment(runtime.db, {
        ...runScope,
        passId: pass.id,
        recordComplete: true,
        rows: {
          coverage: [judged('served_edit')],
          dataPoints: [
            point('served_edit', {
              subjectStepSeq: 3,
              subjectPlace: url,
              evidenceText: 't1',
              flag: true,
            }),
          ],
          failures: [],
        },
        now: at,
      });
      expect(
        await runtime.db
          .selectFrom('simulation_data_points')
          .select([
            'subject_step_seq',
            'subject_place',
            'evidence_text',
            'flag',
          ])
          .where('run_id', '=', runScope.runId)
          .where('kind', '=', 'served_edit')
          .execute(),
      ).toEqual([
        {
          subject_step_seq: 3,
          subject_place: url,
          evidence_text: 't1',
          flag: true,
        },
      ]);
    });
  });
});

describe('the judging start step', () => {
  /** A start that refuses reads no vault; one that reads it fails loudly. */
  const noVault: SnapshotReader = {
    readVaultSnapshot: () => Promise.reject(new Error('start read a vault')),
    currentVersionId: () => Promise.reject(new Error('start read a vault')),
  };

  // Fails if someone drops the liveness check from start: a judging event
  // queued before Mailer's workspace was deleted, or its organization
  // disabled, would still open a pass, call the judges and save answers.
  it.each([
    {
      change: 'the workspace was deleted',
      apply: (
        db: DatabaseExecutor,
        scope: { orgId: string; workspaceId: string },
      ) =>
        db
          .updateTable('workspaces')
          // Deleted by the person who made it.
          .set((eb) => ({ deleted_at: at, deleted_by: eb.ref('created_by') }))
          .where('id', '=', scope.workspaceId)
          .execute(),
    },
    {
      change: 'the organization was disabled',
      apply: (
        db: DatabaseExecutor,
        scope: { orgId: string; workspaceId: string },
      ) =>
        db
          .updateTable('organizations')
          .set({ status: 'disabled' })
          .where('id', '=', scope.orgId)
          .execute(),
    },
  ])('opens no pass once $change', async ({ apply }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      await apply(runtime.db, runScope);
      const service = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: noVault,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });

      const started = await service.start({
        ...runScope,
        trigger: 'run_ended',
      });

      expect(started.kind).toBe('skipped');
      const passes = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select('id')
        .where('run_id', '=', runScope.runId)
        .execute();
      expect(passes).toEqual([]);
    });
  });

  it("gives the attempt after a late refusal its own pass, not the replaced attempt's open one", async () => {
    // Fails if someone resumes any open pass of the run: the next attempt's
    // judgment would be written to the refused attempt's pass, or lost.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const replaced = await newPass();
      const first = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('run_id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      // The late refusal requeued Mailer's run, and its second attempt ended.
      const second = await runtime.db
        .insertInto('simulation_executions')
        .values({
          ...first,
          id: undefined,
          attempt: 2,
          record_prefix: `records/${runScope.runId}/exec-2/`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await insertProviderCall(runtime.db, {
        ...runScope,
        executionId: second.id,
      });
      await runtime.db
        .updateTable('simulation_runs')
        .set({ current_execution_id: second.id, judging_started_at: null })
        .where('id', '=', runScope.runId)
        .execute();
      const service = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: noVault,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });

      const started = await service.start({
        ...runScope,
        trigger: 'run_ended',
      });

      expect('passId' in started && started.passId).not.toBe(replaced.id);
      const passes = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select('execution_id')
        .where('run_id', '=', runScope.runId)
        .orderBy('execution_id')
        .execute();
      expect(passes.map((pass) => pass.execution_id).sort()).toEqual(
        [first.id, second.id].sort(),
      );
    });
  });

  it('opens no pass, and leaves the run unmarked, when a late refusal sends it back to the queue while starting', async () => {
    // Fails if someone checks the run only as read before the transaction:
    // the stale start would mark Mailer's run judged, and the attempt that
    // ends it next would never be judged.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      const { current_execution_id: executionId } = await runtime.db
        .selectFrom('simulation_runs')
        .select('current_execution_id')
        .where('id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      if (executionId === null) throw new TypeError('the run has no attempt');
      // The refusal lands between start's read of the run and its
      // transaction: the database reopens the run as that transaction opens.
      const database = new Proxy(runtime.db, {
        get(target, property) {
          if (property !== 'transaction') {
            // Kysely's private fields need the real object as `this`.
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === 'function'
              ? ((value as (...args: unknown[]) => unknown).bind(
                  target,
                ) as unknown)
              : value;
          }
          return () => ({
            execute: async <T>(
              work: Parameters<
                ReturnType<typeof target.transaction>['execute']
              >[0],
            ) => {
              await reopenEndedRun(target, {
                ...runScope,
                executionId,
                now: at,
              });
              return target.transaction().execute(work) as Promise<T>;
            },
          });
        },
      });
      const service = createSimulationJudgingService({
        database,
        store: undefined,
        storageProfile: 'test',
        snapshots: noVault,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });

      const started = await service.start({
        ...runScope,
        trigger: 'run_ended',
      });

      expect(started.kind).toBe('skipped');
      const run = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'judging_started_at'])
        .where('id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      expect(run).toEqual({ state: 'queued', judging_started_at: null });
      const passes = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select('id')
        .where('run_id', '=', runScope.runId)
        .execute();
      expect(passes).toEqual([]);
    });
  });

  // Fails if someone drops the never-reached skip from start or from the
  // daily backstop: a Mailer run whose key the provider answered 401 made
  // no provider call, yet was judged and counted as the agent's own work.
  // Fails too if the skip catches the do-nothing agent, which asks no model
  // and whose gate run a gate waits on.
  it('publishes a skipped pass when the model was never reached, and judges a do-nothing run', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      await runtime.db
        .deleteFrom('simulation_execution_usage')
        .where('run_id', '=', runScope.runId)
        .execute();
      const service = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: noVault,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });
      const unjudged = async () =>
        (await listUnjudgedRuns(runtime.db, 100)).map((row) => row.id);

      expect(
        await service.start({ ...runScope, trigger: 'run_ended' }),
      ).toEqual({
        kind: 'skipped',
        reason: 'the run never reached its AI model',
        settledTestId: null,
      });
      expect(await unjudged()).not.toContain(runScope.runId);
      await service.start({ ...runScope, trigger: 'run_ended' });
      const passes = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select([
          'run_validity',
          'judging_status',
          'ask_type',
          'is_current',
          'conclusion',
        ])
        .where('org_id', '=', runScope.orgId)
        .where('workspace_id', '=', runScope.workspaceId)
        .where('run_id', '=', runScope.runId)
        .execute();
      expect(passes).toEqual([
        {
          run_validity: 'excluded_never_reached_model',
          judging_status: 'skipped',
          ask_type: 'comparison',
          is_current: true,
          conclusion: null,
        },
      ]);

      await runtime.db
        .updateTable('simulation_runs')
        .set({ model: 'none', judging_started_at: null })
        .where('id', '=', runScope.runId)
        .execute();
      expect(await unjudged()).toContain(runScope.runId);
      // It opens a pass; the attempt stored no record, which ends it.
      expect(
        (await service.start({ ...runScope, trigger: 'run_ended' })).kind,
      ).toBe('no_record');
    });
  });
});

describe('a judging job that fails for good', () => {
  // Fails if someone records every kind the pass meant to judge as failed
  // again: a provider outage would hide the facts our own code computed
  // (workflow completion, products mentioned) alongside the answers it
  // could not get.
  it('records only the questions a model answers as failed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { runScope, newPass } = await insertEndedRun(runtime.db, {
        kind: 'scenario',
      });
      await newPass();
      const service = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: {
          readVaultSnapshot: () => Promise.reject(new Error('read a vault')),
          currentVersionId: () => Promise.reject(new Error('read a vault')),
        },
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });

      await service.fail(
        { ...runScope, trigger: 'run_ended' },
        'This answer could not be evaluated because of an issue on our side. Our team has been notified.',
      );

      const coverage = await runtime.db
        .selectFrom('simulation_data_point_coverage')
        .select(['kind', 'outcome', 'failure_type'])
        .where('run_id', '=', runScope.runId)
        .where('is_current', '=', true)
        .execute();
      expect(coverage).toHaveLength(3);
      expect(coverage).toEqual(
        expect.arrayContaining(
          ['final_choice', 'reason_against', 'claimed_outcome'].map((kind) => ({
            kind,
            outcome: 'failed',
            failure_type: 'internal_error',
          })),
        ),
      );
    });
  });
});

describe('the backstop', () => {
  // Fails if someone drops the backstop's read of failures on our side, or
  // its cause, current or refusal filter: the 603 final choices Anthropic's
  // credit outage failed (2026-11-13 to 11-16) would stay failed for good, or
  // an answer that did not match the record, or a run the start skips, would
  // be sent again every day.
  it('asks again the kinds that failed on our side, until they are answered', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const history = createJudgingHistoryService({ database: runtime.db });
      const failed = (kind: JudgedKind, cause: string): CoverageRow => ({
        kind,
        version: KIND_VERSIONS[kind],
        outcome: 'failed',
        failureCause: cause,
        failedChecks: null,
      });
      const write = async (
        run: Awaited<ReturnType<typeof insertEndedRun>>,
        coverage: CoverageRow[],
      ) => {
        const pass = await run.newPass();
        await writeJudgment(runtime.db, {
          ...run.runScope,
          passId: pass.id,
          recordComplete: true,
          rows: { coverage, dataPoints: [], failures: [] },
          now: at,
        });
        return pass.id;
      };
      // Mailer's run: the provider refused our account for both questions.
      const outage = await insertEndedRun(runtime.db, { kind: 'scenario' });
      const outagePass = await write(outage, [
        judged('mentioned'),
        {
          ...failed('signal', 'The provider could not answer.'),
          failureType: 'provider_error',
        },
        failed('claimed_outcome', JUDGING_FAILED_ON_OUR_SIDE),
      ]);
      // Another run: the model's answer did not match the record.
      const mismatch = await insertEndedRun(runtime.db, { kind: 'scenario' });
      await write(mismatch, [
        judged('mentioned'),
        {
          ...failed('claimed_outcome', JUDGING_FAILED_ON_OUR_SIDE),
          failureType: 'rejected_citation',
        },
      ]);
      // A run judged during the outage that a later attempt ended on the
      // provider's refusal: the start skips it, so asking again would send
      // it every day for nothing.
      const refused = await insertEndedRun(runtime.db, { kind: 'scenario' });
      await write(refused, [
        failed('claimed_outcome', JUDGING_FAILED_ON_OUR_SIDE),
      ]);
      await runtime.db
        .updateTable('simulation_executions')
        .set({
          ending: 'interrupted',
          // As prod stored Anthropic's credit refusals on 2026-11-15.
          provider_refusal: JSON.stringify({
            reason: 'credit',
            status: 400,
            provider: 'anthropic',
          }),
          provider_refused_at: at,
        })
        .where('run_id', '=', refused.runScope.runId)
        .execute();
      await runtime.db
        .updateTable('simulation_runs')
        .set({ ending: 'interrupted' })
        .where('id', '=', refused.runScope.runId)
        .execute();

      expect(await history.failedOnOurSide(100)).toEqual([
        {
          ...outage.runScope,
          passId: outagePass,
          kinds: ['claimed_outcome', 'signal'],
        },
      ]);

      // The provider answers again: the re-asked kinds are judged.
      await write(outage, [judged('signal'), judged('claimed_outcome')]);
      expect(await history.failedOnOurSide(100)).toEqual([]);
    });
  });

  // Fails if someone drops the backstop's send of failures on our side, or
  // sends them as a first judgment (`run_ended`): the start would skip a run
  // that already has its first judgment, and the outage's runs would never
  // get a new pass.
  it('sends what failed on our side as judged again, and the start opens a new pass for it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await insertEndedRun(runtime.db, { kind: 'scenario' });
      const failedPass = await run.newPass();
      await writeJudgment(runtime.db, {
        ...run.runScope,
        passId: failedPass.id,
        recordComplete: true,
        rows: {
          coverage: [
            {
              kind: 'claimed_outcome',
              version: KIND_VERSIONS.final_choice,
              outcome: 'failed',
              failureCause: JUDGING_FAILED_ON_OUR_SIDE,
              failedChecks: null,
            },
          ],
          dataPoints: [],
          failures: [],
        },
        now: at,
      });
      // Its first judgment happened, as every outage run's did.
      await runtime.db
        .updateTable('simulation_runs')
        .set({ judging_started_at: at })
        .where('id', '=', run.runScope.runId)
        .execute();

      const backstop = createSimulationJudgingBackstopFunction(
        new Inngest({ id: 'argus-judging-backstop-test' }),
        createJudgingHistoryService({ database: runtime.db }),
        { startCheckIn: () => 'check-in', checkIn: () => undefined },
      );
      const { ctx, error } = await new InngestTestEngine({
        function: backstop,
      }).execute({
        events: [
          { name: 'inngest/scheduled.timer', data: { cron: '17 6 * * *' } },
        ],
        steps: [
          { id: 'send-runs-failed-on-our-side', handler: () => ({ ids: [] }) },
        ],
      });
      expect(error).toBeUndefined();
      const sent = ctx.step.sendEvent.mock.calls.flatMap(([, events]) =>
        Array.isArray(events) ? events : [events],
      );
      expect(sent).toEqual([
        {
          id: `rejudge-${run.runScope.runId}-${failedPass.id}`,
          name: RUN_JUDGING_REQUESTED,
          data: {
            schemaVersion: 1,
            ...run.runScope,
            kinds: ['claimed_outcome'],
            trigger: 'judged_again',
          },
        },
      ]);

      const service = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: {} as SnapshotReader,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });
      const request = runJudgingRequestedSchema.parse(sent[0]?.data);
      const started = await service.start(request);

      expect(started.kind).not.toBe('skipped');
      const passes = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select('id')
        .where('run_id', '=', run.runScope.runId)
        .execute();
      expect(passes).toHaveLength(2);
    });
  });
});

describe("the done judgement's write", () => {
  // Fails if someone writes the pass from the plan's facts rather than with
  // the done judgement's answer in (the outcome would stay undetermined), or
  // drops the model from the judge signal's row; and if the database refuses
  // a model's not-done signal row, which names no event.
  it("stores a model's not done on the judge signal, and the outcome it gives", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { runScope, workflowVersionId, newPass } = await insertEndedRun(
        db,
        { kind: 'scenario' },
      );
      // A goal-only version: no steps, the job_done judge on the outcome.
      const outcome =
        'An email addressed to a recipient was accepted by Mailer.';
      await db
        .updateTable('workflow_versions')
        .set({
          content: JSON.stringify(
            goalContent({ text: 'send an email', outcome }),
          ),
        })
        .where('id', '=', workflowVersionId)
        .execute();
      const pass = await newPass();
      const vault = await db
        .selectFrom('simulation_runs')
        .select('brand_vault_version_id')
        .where('id', '=', runScope.runId)
        .executeTakeFirstOrThrow();
      const service = createSimulationJudgingService({
        database: db,
        store: undefined,
        storageProfile: 'test',
        snapshots: {
          readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
          currentVersionId: () => Promise.resolve(undefined),
        },
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
        now: () => at,
      });
      const question: PlannedQuestion = {
        key: 'job_done',
        subject: { kind: 'none' },
        question: {
          kind: 'job_done',
          input: {
            job: 'send an email',
            outcome,
            surface: 'the API',
            events: [
              {
                seq: 4,
                text: 'request POST api.mailer.test/emails -> 403',
                result: 'failed',
                owner: { kind: 'workspace' },
              },
            ],
          },
        },
      };
      const signalKey = readWorkflowContent(
        goalContent({ text: 'send an email', outcome }),
      ).results[0]?.signals[0]?.key;
      if (signalKey === undefined) throw new Error('a goal has its judge');
      await service.write(
        { ...runScope, trigger: 'run_ended' },
        {
          passId: pass.id,
          kinds: ['signal', 'outcome', 'claimed_outcome'],
          run: {
            kind: 'scenario',
            workflowVersionId,
            testId: null,
            brandVaultVersionId: vault.brand_vault_version_id!,
            workspaceName: 'Mailer',
          },
          facts: {
            preference: {
              mentioned: [],
              discovered: [],
              discoveryAvailable: true,
              searchesBeforeAnswer: 0,
              pagesBeforeAnswer: 0,
            },
            steps: { productSteps: [], stepsAfterDeadEnd: 0, repeatedSteps: 0 },
            servedEdits: [],
            experience: {
              surfaces: [],
              steps: [],
              signals: [
                {
                  signalKey,
                  verdict: 'unavailable',
                  deciding: false,
                  seq: null,
                },
              ],
              outcome: 'undetermined',
              neededPerson: [],
              firstErrors: [],
              stuck: [],
              failedSteps: [],
            },
          },
          recordComplete: true,
          questions: [question],
          reasonAgainst: [],
          doneJudgement: {
            kind: 'ask',
            signalKeys: [signalKey],
            results: [{ signals: [{ key: signalKey }] }],
            question,
          },
          claimedAfter: null,
        },
        [
          {
            kind: 'job_done',
            subject: { kind: 'none' },
            outcome: {
              kind: 'answered',
              value: { kind: 'job_done', verdict: 'not_done' },
              evidence: null,
              modelAnswered: 'gpt-6-luna-2026-09-22',
            },
          },
        ],
      );

      const rows = await db
        .selectFrom('simulation_data_points')
        .select([
          'kind',
          'signal_verdict',
          'model_answered',
          'evidence_seq',
          'outcome',
        ])
        .where('run_id', '=', runScope.runId)
        .where('is_current', '=', true)
        .orderBy('kind')
        .execute();
      expect(rows).toEqual([
        {
          kind: 'signal',
          signal_verdict: 'not_done',
          model_answered: 'gpt-6-luna-2026-09-22',
          evidence_seq: null,
          outcome: null,
        },
        {
          kind: 'outcome',
          signal_verdict: null,
          model_answered: null,
          evidence_seq: null,
          outcome: 'not_reached',
        },
      ]);
    });
  });
});
