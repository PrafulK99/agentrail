import type { DatabaseRuntime } from '@agentrail/db';
import { mintSimulationGatewayStamp } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { createModelRouter } from '../../src/adapters/models/router.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { listUnjudgedRuns } from '../../src/modules/simulation-judging/history-repository.js';
import { createSimulationJudgingService } from '../../src/modules/simulation-judging/judging-service.js';
import {
  createSimulationExecutionService,
  type EndedRun,
} from '../../src/modules/simulations/execution-service.js';
import {
  PROVIDER_CREDIT_RAN_OUT,
  PROVIDER_RATE_LIMITED,
} from '../../src/modules/simulations/provider-refusal.js';
import { createSimulationProviderRefusalService } from '../../src/modules/simulations/provider-refusal-service.js';
import { countQueuedRuns } from '../../src/modules/simulations/prompt-schedule-repository.js';
import { MAX_CAPACITY_REFUSAL_ATTEMPTS } from '../../src/modules/simulations/run-policy.js';
import { reopenEndedRun } from '../../src/modules/simulations/run-repository.js';
import { createRunnerWorkService } from '../../src/modules/simulations/runner-work-service.js';
import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  insertQueuedRun,
  insertWorkflowVersion,
  reportedRecord,
} from '../support/simulation-builders.js';

/**
 * A run the AI model provider refused is ours, not the customer's: the
 * credential gateway reports each refusal, the runner's report and a late
 * refusal both reconcile the attempt's ending with it, and judging leaves
 * the run alone. Against PostgreSQL, because the latest-refusal rule, the
 * clearing condition and the run fence are comparisons of committed rows
 * under a lock. The decision itself is unit tested in
 * `simulation-provider-refusal.test.ts` and not restated here.
 */

const CLAIMED_AT = new Date('2026-11-14T02:00:00.000Z');
const ENDED_AT = '2026-11-14T02:30:00.000Z';
const BEFORE_END = '2026-11-14T02:29:00.000Z';
const EARLIER_ANSWER = '2026-11-14T02:10:00.000Z';
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const RUNNER_SECRET = 'another-secret-long-enough-for-an-hmac-0123';

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
  simulations: {
    timeBudgetSeconds: 1800,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    runnerSecret: RUNNER_SECRET,
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
};

/** An Anthropic run claimed once, the gateway's routes, and the runner's. */
async function claimedRun(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const { run } = await insertQueuedRun(runtime.db, {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
    provider: 'anthropic',
  });
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.reject(new Error('no customer call')),
    },
    externalAuth: createExternalAuthStub(),
  };
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant,
  });

  let clock = CLAIMED_AT;
  // The judging send has its own test in simulation-execution.integration.test.ts.
  const judged: EndedRun[] = [];
  const runner = createSimulationExecutionService({
    judging: {
      request: (ended) => {
        judged.push(ended);
        return Promise.resolve();
      },
    },
    snapshots: undefined,
    testCredentialKey: Buffer.alloc(32, 7),
    reportFailure: () => undefined,
    database: runtime.db,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    gatewayBaseUrl: 'http://gateway.test:3002',
    now: () => clock,
    random: () => 0.5,
  });
  const tryClaim = async () => {
    const [assignment] = await runner.claim({
      runnerId: 'runner-a/boot-1',
      capacity: 1,
    });
    return assignment?.executionId;
  };
  const claim = async () => {
    const id = await tryClaim();
    if (!id) throw new Error('expected a claim');
    return id;
  };
  const executionId = await claim();

  const gateway = (url: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url,
      headers: {
        'x-argus-gateway-stamp': mintSimulationGatewayStamp({
          secret: RUN_TOKEN_SECRET,
          issuedAt: new Date(),
        }),
      },
      payload,
    });
  const refuse = async (
    reason: 'rate_limit' | 'overload' | 'credit' | 'quota',
    at: string,
    execution = executionId,
    retryAt?: string,
  ) => {
    const response = await gateway('/internal/simulations/provider-refusals', {
      executionId: execution,
      provider: 'anthropic',
      status: reason === 'credit' ? 400 : 429,
      reason,
      at,
      ...(retryAt === undefined ? {} : { retryAt }),
    });
    expect(response.statusCode, response.body).toBe(200);
  };
  const spend = async (
    answeredAt: string,
    completed: boolean,
    execution = executionId,
  ) => {
    const response = await gateway('/internal/simulations/usage', {
      executionId: execution,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      inputTokens: 2,
      outputTokens: 177,
      cacheReadTokens: 0,
      cacheWriteTokens: 28_831,
      reasoningTokens: 0,
      answeredAt,
      completed,
    });
    expect(response.statusCode, response.body).toBe(200);
  };
  const report = async (
    ending:
      | 'finished'
      | 'agent_failed'
      | 'time_limit_reached'
      | 'could_not_start'
      | 'interrupted',
    execution = executionId,
    options: {
      readonly endedAt?: string;
      readonly now?: Date;
      readonly cause?: string;
    } = {},
  ) => {
    clock = options.now ?? new Date('2026-11-14T02:30:05.000Z');
    expect(
      await runner.report({
        runnerId: 'runner-a/boot-1',
        executionId: execution,
        ending,
        endingCause: options.cause ?? 'agent exited 1',
        endedAt: options.endedAt ?? ENDED_AT,
        stages: [],
        artifacts: [],
        ...reportedRecord,
      }),
    ).toEqual({ kind: 'recorded' });
  };
  const executionRow = (id = executionId) =>
    runtime.db
      .selectFrom('simulation_executions')
      .select(['ending', 'ending_cause'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  const runRow = () =>
    runtime.db
      .selectFrom('simulation_runs')
      .select([
        'state',
        'ending',
        'ending_cause',
        'current_execution_id',
        'retry_not_before',
      ])
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    runId: run.id,
  };
  return {
    app,
    runner,
    executionId,
    scope,
    judged,
    setClock: (next: Date) => {
      clock = next;
    },
    getClock: () => clock,
    tryClaim,
    claim,
    refuse,
    spend,
    report,
    executionRow,
    runRow,
  };
}

/**
 * Makes the claimed run a gate run, which judging reads: `insertQueuedRun`
 * makes a baseline run, which is never judged.
 */
async function makeGateRun(
  runtime: DatabaseRuntime,
  scope: { orgId: string; workspaceId: string; runId: string },
) {
  const links = await insertWorkflowVersion(runtime.db, {
    orgId: scope.orgId,
    workspaceId: scope.workspaceId,
    content: { schemaVersion: 1 },
  });
  await runtime.db
    .updateTable('simulation_runs')
    .set({
      run_kind: 'gate',
      product_key: 'payouts',
      gate_run: 'known_good',
      workflow_version_id: links.workflowVersionId,
      brand_vault_version_id: links.brandVaultVersionId,
    })
    .where('id', '=', scope.runId)
    .execute();
}

describe('a refusal that stands when the runner reports', () => {
  // Fails if someone drops the reconciliation from the report, writes the
  // runner's ending instead of the reconciled one, or requeues a run whose
  // provider ran out of credit.
  it.each([
    ['agent_failed', 'rate_limit', 'queued', PROVIDER_RATE_LIMITED],
    ['time_limit_reached', 'overload', 'queued', PROVIDER_RATE_LIMITED],
    ['finished', 'credit', 'ended', PROVIDER_CREDIT_RAN_OUT],
  ] as const)(
    '%s with a %s refusal ends the attempt interrupted, and the run is %s',
    async (ending, reason, runState, sentence) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const run = await claimedRun(runtime);
        await run.refuse(reason, BEFORE_END);
        await run.report(ending);

        expect(await run.executionRow()).toEqual({
          ending: 'interrupted',
          ending_cause: sentence,
        });
        expect(await run.runRow()).toMatchObject(
          runState === 'queued'
            ? { state: 'queued', ending: null }
            : { state: 'ended', ending: 'interrupted', ending_cause: sentence },
        );
        await run.app.close();
      });
    },
    120_000,
  );

  // Fails if someone clears a refusal on any usage report, on one answered
  // before the refusal (a delayed report of an earlier call), or on usage
  // from a stream that broke before completing.
  it.each([
    ['completed after it', 'agent_failed', '2026-11-14T02:29:30.000Z', true],
    ['completed before it', 'interrupted', '2026-11-14T02:28:30.000Z', true],
    [
      'after it, not completed',
      'interrupted',
      '2026-11-14T02:29:30.000Z',
      false,
    ],
  ] as const)(
    'a call answered %s leaves the attempt %s',
    async (_name, ending, answeredAt, completed) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const run = await claimedRun(runtime);
        await run.refuse('rate_limit', BEFORE_END);
        await run.spend(answeredAt, completed);
        await run.report('agent_failed');

        expect((await run.executionRow()).ending).toBe(ending);
        await run.app.close();
      });
    },
    120_000,
  );

  // Fails if someone drops the completed-answer watermark: a refusal
  // delivered after an answer that began later than it (an in-stream error
  // read late, or one timed between an earlier refusal and the answer that
  // got past it) would stand again, and a recovered `finished` run would be
  // requeued and left out of judging and Analytics.
  it.each([
    [
      'the answer arrives before an earlier refusal',
      [
        { answer: '2026-11-14T02:29:30.000Z' },
        { refusal: '2026-11-14T02:29:00.000Z' },
      ],
    ],
    [
      'a delayed refusal is timed between a refusal and the answer after it',
      [
        { refusal: '2026-11-14T02:28:00.000Z' },
        { answer: '2026-11-14T02:29:30.000Z' },
        { refusal: '2026-11-14T02:29:00.000Z' },
      ],
    ],
    [
      'a refusal earlier than the answer arrives after the attempt closed',
      [
        { answer: '2026-11-14T02:29:30.000Z' },
        { report: 'finished' },
        { refusal: '2026-11-14T02:29:00.000Z' },
      ],
    ],
    [
      'a delayed refusal is earlier than both',
      [
        { refusal: '2026-11-14T02:29:00.000Z' },
        { answer: '2026-11-14T02:29:30.000Z' },
        { refusal: '2026-11-14T02:20:00.000Z' },
      ],
    ],
  ] as const)(
    'keeps `finished` when %s',
    async (_name, deliveries) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const run = await claimedRun(runtime);
        for (const delivery of deliveries) {
          await ('answer' in delivery
            ? run.spend(delivery.answer, true)
            : 'report' in delivery
              ? run.report(delivery.report)
              : run.refuse('rate_limit', delivery.refusal));
        }
        if (!deliveries.some((delivery) => 'report' in delivery)) {
          await run.report('finished');
        }

        expect((await run.executionRow()).ending).toBe('finished');
        expect(await run.runRow()).toMatchObject({
          state: 'ended',
          ending: 'finished',
        });
        await run.app.close();
      });
    },
    120_000,
  );
});

describe('a refusal that arrives after the attempt closed', () => {
  // Fails if someone stores a late refusal without reconciling the closed
  // attempt and its run, reconciles the attempt but not the run, or gives a
  // credit refusal another attempt.
  it.each([
    ['rate_limit', PROVIDER_RATE_LIMITED, { state: 'queued', ending: null }],
    [
      'credit',
      PROVIDER_CREDIT_RAN_OUT,
      {
        state: 'ended',
        ending: 'interrupted',
        ending_cause: PROVIDER_CREDIT_RAN_OUT,
      },
    ],
  ] as const)(
    'a %s refusal from before it ended makes it ours',
    async (reason, sentence, runAfter) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const run = await claimedRun(runtime);
        await run.report('agent_failed');
        expect(await run.runRow()).toMatchObject({
          state: 'ended',
          ending: 'agent_failed',
        });

        await run.refuse(reason, BEFORE_END);

        expect(await run.executionRow()).toEqual({
          ending: 'interrupted',
          ending_cause: sentence,
        });
        expect(await run.runRow()).toMatchObject(runAfter);
        await run.app.close();
      });
    },
    120_000,
  );

  // Fails if someone stops `reopenEndedRun` clearing the run's judging
  // start: the attempt that ends a run sent back to the queue would never
  // be judged, and the answers judged from the refused one would stand.
  it('judges a run again when the attempt after a late refusal ends it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      await makeGateRun(runtime, run.scope);
      await run.report('finished');
      // Judging started on the first attempt's ending.
      await runtime.db
        .updateTable('simulation_runs')
        .set({ judging_started_at: new Date() })
        .where('id', '=', run.scope.runId)
        .execute();

      await run.refuse('rate_limit', BEFORE_END);
      const reopenedRow = await run.runRow();
      expect(reopenedRow.retry_not_before).not.toBeNull();
      // Claimed again once its backoff is due, as a baseline run so the claim
      // needs no vault snapshot (one it cannot build it now ends), then a gate
      // run again.
      run.setClock(
        new Date((reopenedRow.retry_not_before?.getTime() ?? 0) + 1_000),
      );
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'baseline',
          product_key: null,
          gate_run: null,
          workflow_version_id: null,
          brand_vault_version_id: null,
        })
        .where('id', '=', run.scope.runId)
        .execute();
      await run.runner.claim({ runnerId: 'runner-a/boot-1', capacity: 1 });
      await makeGateRun(runtime, run.scope);
      const second = (await run.runRow()).current_execution_id;
      if (second === null) throw new Error('expected a second attempt');
      // The second attempt reached the model.
      await run.spend('2026-11-14T02:29:30.000Z', true, second);
      await run.report('finished', second);

      expect(run.judged).toEqual([
        { ...run.scope, executionId: run.executionId },
        { ...run.scope, executionId: second },
      ]);
      const unjudged = await listUnjudgedRuns(runtime.db, 100);
      expect(unjudged.find((row) => row.id === run.scope.runId)).toMatchObject({
        current_execution_id: second,
      });
      await run.app.close();
    });
  }, 120_000);

  // Fails if someone drops `recordProviderRefusal`'s `ended_at >= at`
  // condition: a refusal the gateway saw after the attempt ended would
  // replace the standing one from before, and the run the provider refused
  // would no longer be skipped by judging.
  it('keeps the refusal from before it ended over one from after', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      // It reached the model before the refusal, so only the refusal keeps
      // it out of the backstop.
      await run.spend(EARLIER_ANSWER, true);
      await run.refuse('credit', BEFORE_END);
      await run.report('agent_failed');
      await run.refuse('credit', '2026-11-14T02:30:01.000Z');

      expect(
        await runtime.db
          .selectFrom('simulation_executions')
          .select('provider_refused_at')
          .where('id', '=', run.executionId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ provider_refused_at: new Date(BEFORE_END) });
      const unjudged = await listUnjudgedRuns(runtime.db, 100);
      expect(unjudged.map((row) => row.id)).not.toContain(run.scope.runId);
      await run.app.close();
    });
  }, 120_000);

  // Fails if someone drops `reopenEndedRun`'s `current_execution_id`
  // condition: a late refusal of an earlier attempt would put back in the
  // queue a run a later attempt had already ended.
  it('reopens a run only for the attempt that ended it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      await run.report('agent_failed');
      // A second attempt ended the run, as after a first one was refused.
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          state: 'queued',
          ending: null,
          ending_cause: null,
          ended_at: null,
          setup_fingerprint: null,
          agent_fingerprint: null,
        })
        .where('id', '=', run.scope.runId)
        .execute();
      await run.report('agent_failed', await run.claim());

      expect(
        await reopenEndedRun(runtime.db, {
          ...run.scope,
          executionId: run.executionId,
          now: new Date(),
        }),
      ).toBe(0);
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'agent_failed',
      });
      await run.app.close();
    });
  }, 120_000);

  // Fails if someone answers an unknown attempt as recorded: the gateway
  // would stop resending a refusal nothing ever stored.
  it('answers 404 for an attempt that does not exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      const response = await run.app.inject({
        method: 'POST',
        url: '/internal/simulations/provider-refusals',
        headers: {
          'x-argus-gateway-stamp': mintSimulationGatewayStamp({
            secret: RUN_TOKEN_SECRET,
            issuedAt: new Date(),
          }),
        },
        payload: {
          executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
          provider: 'anthropic',
          status: 429,
          reason: 'rate_limit',
          at: BEFORE_END,
        },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toStrictEqual({ kind: 'unknown_execution' });
      await run.app.close();
    });
  }, 120_000);
});

describe('judging a run the provider refused', () => {
  const noVault: SnapshotReader = {
    readVaultSnapshot: () => Promise.reject(new Error('start read a vault')),
    currentVersionId: () => Promise.reject(new Error('start read a vault')),
  };

  // Fails if someone drops the skip from judging's start or from the daily
  // backstop: a run that says nothing about the agent would be judged, and
  // the backstop would hand it to judging every day.
  it('skips it at the start and leaves it out of the backstop', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      await makeGateRun(runtime, run.scope);
      // It reached the model before the refusal, so only the refusal skips it.
      await run.spend(EARLIER_ANSWER, true);
      await run.report('agent_failed');
      await run.refuse('credit', BEFORE_END);

      const judging = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: noVault,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
      });
      expect(
        await judging.start({ ...run.scope, trigger: 'run_ended' }),
      ).toEqual({
        kind: 'skipped',
        reason: "the AI model provider refused the run's requests",
        // Not a test run: no test waits on it.
        settledTestId: null,
      });
      const unjudged = await listUnjudgedRuns(runtime.db, 100);
      expect(unjudged.map((row) => row.id)).not.toContain(run.scope.runId);
      await run.app.close();
    });
  }, 120_000);
});

describe('capacity refusal backoff and separate retry budget', () => {
  // Fails if someone charges `rate_limit` attempts against the ordinary
  // 3-attempt budget, ignores `retry_not_before` in claim or worker demand,
  // drops deferred runs from the prompt scheduler's queued count, or shortens
  // `providerRetryAt`.
  it('survives 3 consecutive rate_limit attempts with retry_not_before gating and completes on attempt 4', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Clear seeded starter builds so runnerWork.count() reflects only this run.
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ preparation_state: null })
        .execute();
      const run = await claimedRun(runtime);
      let currentExec = run.executionId;
      let cursorMs = CLAIMED_AT.getTime();

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const refusedAt = new Date(cursorMs + 10_000);
        const endedAt = new Date(cursorMs + 20_000);
        const reportedAt = new Date(cursorMs + 25_000);
        // On attempt 1, supply a provider retryAt longer than 1m backoff (5m)
        // to prove providerRetryAt is preserved verbatim.
        const providerRetryAt =
          attempt === 1
            ? new Date(reportedAt.getTime() + 5 * 60_000).toISOString()
            : undefined;

        await run.refuse(
          'rate_limit',
          refusedAt.toISOString(),
          currentExec,
          providerRetryAt,
        );
        await run.report('agent_failed', currentExec, {
          endedAt: endedAt.toISOString(),
          now: reportedAt,
        });

        const row = await run.runRow();
        expect(row.state).toBe('queued');
        expect(row.ending).toBeNull();
        expect(row.retry_not_before).not.toBeNull();
        const retryAt = row.retry_not_before!;
        if (attempt === 1) {
          expect(retryAt.toISOString()).toBe(providerRetryAt);
        } else {
          expect(retryAt.getTime()).toBeGreaterThan(reportedAt.getTime());
        }

        // Before `retry_not_before`: claim and worker demand see 0 work,
        // while the prompt scheduler still counts the deferred run.
        const beforeDue = new Date(retryAt.getTime() - 1_000);
        run.setClock(beforeDue);
        expect(await run.tryClaim()).toBeUndefined();
        expect(
          await createRunnerWorkService({
            database: runtime.db,
            now: () => beforeDue,
          }).count(),
        ).toEqual({ waiting: 0, running: 0, oldestAgeSeconds: 0 });
        expect(await countQueuedRuns(runtime.db)).toBe(1);

        // Once due (`retry_not_before <= now`): worker demand wakes and claim succeeds.
        run.setClock(retryAt);
        expect(
          await createRunnerWorkService({
            database: runtime.db,
            now: () => retryAt,
          }).count(),
        ).toMatchObject({ waiting: 1, running: 0, oldestAgeSeconds: 0 });
        currentExec = await run.claim();
        expect((await run.runRow()).retry_not_before).toBeNull();
        cursorMs = retryAt.getTime();
      }

      // Attempt 4 completes and ends the run `finished`.
      const finishedAt = new Date(cursorMs + 30_000);
      await run.report('finished', currentExec, {
        endedAt: finishedAt.toISOString(),
        now: finishedAt,
      });
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'finished',
        retry_not_before: null,
      });
      const attempts = await runtime.db
        .selectFrom('simulation_executions')
        .select(['attempt', 'ending'])
        .where('run_id', '=', run.scope.runId)
        .orderBy('attempt')
        .execute();
      expect(attempts).toEqual([
        { attempt: 1, ending: 'interrupted' },
        { attempt: 2, ending: 'interrupted' },
        { attempt: 3, ending: 'interrupted' },
        { attempt: 4, ending: 'finished' },
      ]);
      await run.app.close();
    });
  }, 120_000);

  // Fails if an intervening capacity interruption consumes one of the run's
  // 3 ordinary failure attempts.
  it('does not let an intervening capacity interruption consume an ordinary failure attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      let cursorMs = CLAIMED_AT.getTime();

      // Attempt 1: ordinary failure #1 -> immediately requeued.
      await run.report('could_not_start', run.executionId, {
        endedAt: new Date(cursorMs + 10_000).toISOString(),
        now: new Date(cursorMs + 10_000),
        cause: 'repository clone failed',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        retry_not_before: null,
      });

      // Attempt 2: capacity interruption -> deferred requeue.
      const exec2 = await run.claim();
      await run.refuse(
        'overload',
        new Date(cursorMs + 20_000).toISOString(),
        exec2,
      );
      await run.report('agent_failed', exec2, {
        endedAt: new Date(cursorMs + 30_000).toISOString(),
        now: new Date(cursorMs + 30_000),
      });
      const afterCap = await run.runRow();
      expect(afterCap.state).toBe('queued');
      expect(afterCap.retry_not_before).not.toBeNull();

      // Attempt 3: ordinary failure #2 -> STILL requeued (only 2nd ordinary failure).
      cursorMs = afterCap.retry_not_before!.getTime();
      run.setClock(new Date(cursorMs));
      const exec3 = await run.claim();
      await run.report('could_not_start', exec3, {
        endedAt: new Date(cursorMs + 10_000).toISOString(),
        now: new Date(cursorMs + 10_000),
        cause: 'repository clone failed',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        retry_not_before: null,
      });

      // Attempt 4: ordinary failure #3 -> ends the run.
      const exec4 = await run.claim();
      await run.report('could_not_start', exec4, {
        endedAt: new Date(cursorMs + 20_000).toISOString(),
        now: new Date(cursorMs + 20_000),
        cause: 'repository clone failed',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'could_not_start',
        ending_cause: 'repository clone failed',
      });
      await run.app.close();
    });
  }, 120_000);

  // Fails if someone drops the capacity cap so a permanently throttled run
  // loops forever instead of ending cleanly.
  it('ends a permanently rate-limited run once it reaches the capacity cap', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      let currentExec = run.executionId;
      let cursorMs = CLAIMED_AT.getTime();

      for (
        let attempt = 1;
        attempt <= MAX_CAPACITY_REFUSAL_ATTEMPTS;
        attempt += 1
      ) {
        const refusedAt = new Date(cursorMs + 10_000);
        const endedAt = new Date(cursorMs + 20_000);
        await run.refuse('rate_limit', refusedAt.toISOString(), currentExec);
        await run.report('agent_failed', currentExec, {
          endedAt: endedAt.toISOString(),
          now: endedAt,
        });
        const row = await run.runRow();
        if (attempt < MAX_CAPACITY_REFUSAL_ATTEMPTS) {
          expect(row.state).toBe('queued');
          expect(row.retry_not_before).not.toBeNull();
          cursorMs = row.retry_not_before!.getTime();
          run.setClock(new Date(cursorMs));
          currentExec = await run.claim();
        } else {
          expect(row).toMatchObject({
            state: 'ended',
            ending: 'interrupted',
            ending_cause: PROVIDER_RATE_LIMITED,
            retry_not_before: null,
          });
        }
      }
      await run.app.close();
    });
  }, 120_000);

  // Fails if someone skips late-refusal reconciliation when an execution
  // already ended `interrupted`, or lets a stale late refusal from an earlier
  // execution reschedule or defer a newer execution.
  it('reopens an already-interrupted ended run on late capacity refusal and ignores stale late refusals for earlier executions', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      let clock = CLAIMED_AT;
      const refusals = createSimulationProviderRefusalService({
        database: runtime.db,
        maxAttempts: 3,
        now: () => clock,
        random: () => 0.5,
      });

      // Attempts 1, 2, 3 all end `interrupted` without a refusal on record yet,
      // so attempt 3 exhausts the ordinary 3-attempt budget and ends the run.
      const exec1 = run.executionId;
      await run.report('interrupted', exec1, {
        endedAt: '2026-11-14T02:01:00.000Z',
        now: new Date('2026-11-14T02:01:00.000Z'),
        cause: 'container exited unexpectedly',
      });
      const exec2 = await run.claim();
      await run.report('interrupted', exec2, {
        endedAt: '2026-11-14T02:02:00.000Z',
        now: new Date('2026-11-14T02:02:00.000Z'),
        cause: 'container exited unexpectedly',
      });
      const exec3 = await run.claim();
      await run.report('interrupted', exec3, {
        endedAt: '2026-11-14T02:03:00.000Z',
        now: new Date('2026-11-14T02:03:00.000Z'),
        cause: 'container exited unexpectedly',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'interrupted',
        current_execution_id: exec3,
      });

      // Late capacity refusal for exec3 arrives after exec3 already ended
      // `interrupted`: ownership still matches, so the run must reopen with
      // `retry_not_before` honoring `retryAt`.
      clock = new Date('2026-11-14T02:03:10.000Z');
      const expectedRetryAt = new Date('2026-11-14T02:10:00.000Z');
      await refusals.record({
        executionId: exec3,
        provider: 'anthropic',
        status: 429,
        reason: 'rate_limit',
        at: '2026-11-14T02:02:50.000Z',
        retryAt: expectedRetryAt.toISOString(),
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        ending: null,
        current_execution_id: exec3,
        retry_not_before: expectedRetryAt,
      });

      // Advance clock and claim exec4; then deliver a STALE late refusal for
      // exec1 with a far-future retryAt: it must not touch exec4's running run.
      run.setClock(expectedRetryAt);
      const exec4 = await run.claim();
      clock = new Date('2026-11-14T02:10:05.000Z');
      await refusals.record({
        executionId: exec1,
        provider: 'anthropic',
        status: 429,
        reason: 'rate_limit',
        at: '2026-11-14T02:00:50.000Z',
        retryAt: '2026-11-14T05:00:00.000Z',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'running',
        current_execution_id: exec4,
        retry_not_before: null,
      });

      // Also verify that if a run is `queued` under exec4 (immediately requeued
      // after `interrupted`) and a stale refusal arrives for exec3, it cannot
      // reschedule exec4's queued run either.
      await run.report('interrupted', exec4, {
        endedAt: '2026-11-14T02:11:00.000Z',
        now: new Date('2026-11-14T02:11:00.000Z'),
        cause: 'container exited unexpectedly',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        current_execution_id: exec4,
        retry_not_before: null,
      });
      clock = new Date('2026-11-14T02:11:05.000Z');
      await refusals.record({
        executionId: exec2,
        provider: 'anthropic',
        status: 429,
        reason: 'rate_limit',
        at: '2026-11-14T02:01:50.000Z',
        retryAt: '2026-11-14T06:00:00.000Z',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        current_execution_id: exec4,
        retry_not_before: null,
      });
      await run.app.close();
    });
  }, 120_000);

  // Fails if lease sweep ignores standing capacity refusals or fails to set
  // `retry_not_before` when closing an abandoned attempt that was rate-limited.
  it('applies capacity backoff on lease sweep when a rate_limit refusal stands', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      const retryAt = '2026-11-14T02:15:00.000Z';
      await run.refuse(
        'rate_limit',
        '2026-11-14T02:00:30.000Z',
        run.executionId,
        retryAt,
      );
      // Lease expires at 02:01:00; sweep runs at 02:02:00.
      run.setClock(new Date('2026-11-14T02:02:00.000Z'));
      expect(await run.runner.expireDeadLeases()).toBe(1);

      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        ending: null,
        retry_not_before: new Date(retryAt),
      });
      await run.app.close();
    });
  }, 120_000);

  // Fails if a late provider refusal reopens or overwrites a run that was
  // explicitly cancelled after an earlier interruption (e.g. interrupt ->
  // cancel -> late refusal).
  it('never reopens or rewrites a customer-cancelled run when a late refusal arrives', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await claimedRun(runtime);
      const cancelCause = 'Cancelled by customer.';

      // Attempt 1 is interrupted and requeued, still owned by exec1.
      await run.report('interrupted', run.executionId, {
        endedAt: '2026-11-14T02:05:00.000Z',
        now: new Date('2026-11-14T02:05:00.000Z'),
        cause: 'container exited unexpectedly',
      });
      expect(await run.runRow()).toMatchObject({
        state: 'queued',
        current_execution_id: run.executionId,
      });

      // Customer cancels the queued run (matching `cancelQueuedRuns` shape:
      // state='ended', ending='cancelled', keeping current_execution_id).
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          state: 'ended',
          ending: 'cancelled',
          ending_cause: cancelCause,
          ended_at: new Date('2026-11-14T02:06:00.000Z'),
          retry_not_before: null,
          setup_fingerprint: 'a'.repeat(64),
          agent_fingerprint: 'b'.repeat(64),
          updated_at: new Date('2026-11-14T02:06:00.000Z'),
        })
        .where('id', '=', run.scope.runId)
        .execute();

      // Late rate_limit refusal for exec1 arrives: must NOT reopen the cancelled run.
      await run.refuse(
        'rate_limit',
        '2026-11-14T02:04:00.000Z',
        run.executionId,
        '2026-11-14T02:15:00.000Z',
      );
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'cancelled',
        ending_cause: cancelCause,
        retry_not_before: null,
      });

      // Even a newer late credit refusal must NOT overwrite the cancelled ending.
      await run.refuse('credit', '2026-11-14T02:04:30.000Z', run.executionId);
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'cancelled',
        ending_cause: cancelCause,
        retry_not_before: null,
      });

      // And `reopenEndedRun` itself must refuse cancelled rows at the DB boundary.
      expect(
        await reopenEndedRun(runtime.db, {
          ...run.scope,
          executionId: run.executionId,
          now: new Date('2026-11-14T02:07:00.000Z'),
        }),
      ).toBe(0);
      await run.app.close();
    });
  }, 120_000);

  // Fails if a newer hard refusal (`credit`/`quota`) arriving after an
  // earlier `rate_limit` leaves the execution or terminal run cause saying
  // rate limit instead of credit/quota.
  it('updates both execution and terminal run cause when a newer credit refusal supersedes a rate-limit interruption', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Case 1: queued after rate_limit -> newer credit refusal ends run with credit cause.
      const queuedRun = await claimedRun(runtime);
      await queuedRun.refuse(
        'rate_limit',
        '2026-11-14T02:28:00.000Z',
        queuedRun.executionId,
      );
      await queuedRun.report('agent_failed', queuedRun.executionId);
      expect(await queuedRun.executionRow()).toEqual({
        ending: 'interrupted',
        ending_cause: PROVIDER_RATE_LIMITED,
      });
      expect(await queuedRun.runRow()).toMatchObject({
        state: 'queued',
        ending: null,
      });

      await queuedRun.refuse(
        'credit',
        '2026-11-14T02:29:00.000Z',
        queuedRun.executionId,
      );
      expect(await queuedRun.executionRow()).toEqual({
        ending: 'interrupted',
        ending_cause: PROVIDER_CREDIT_RAN_OUT,
      });
      expect(await queuedRun.runRow()).toMatchObject({
        state: 'ended',
        ending: 'interrupted',
        ending_cause: PROVIDER_CREDIT_RAN_OUT,
        retry_not_before: null,
      });
      await queuedRun.app.close();

      // Case 2: already ended with PROVIDER_RATE_LIMITED (at capacity cap) ->
      // newer credit refusal updates both execution and ended run cause.
      const endedRun = await claimedRun(runtime);
      let currentExec = endedRun.executionId;
      let cursorMs = CLAIMED_AT.getTime();
      for (
        let attempt = 1;
        attempt <= MAX_CAPACITY_REFUSAL_ATTEMPTS;
        attempt += 1
      ) {
        const refusedAt = new Date(cursorMs + 10_000);
        const endedAt = new Date(cursorMs + 30_000);
        await endedRun.refuse(
          'rate_limit',
          refusedAt.toISOString(),
          currentExec,
        );
        await endedRun.report('agent_failed', currentExec, {
          endedAt: endedAt.toISOString(),
          now: endedAt,
        });
        if (attempt < MAX_CAPACITY_REFUSAL_ATTEMPTS) {
          const next = await endedRun.runRow();
          cursorMs = next.retry_not_before!.getTime();
          endedRun.setClock(new Date(cursorMs));
          currentExec = await endedRun.claim();
        }
      }
      expect(await endedRun.runRow()).toMatchObject({
        state: 'ended',
        ending: 'interrupted',
        ending_cause: PROVIDER_RATE_LIMITED,
      });

      // Newer credit refusal from before the final attempt's endedAt (+20s < +30s).
      await endedRun.refuse(
        'credit',
        new Date(cursorMs + 20_000).toISOString(),
        currentExec,
      );
      expect(await endedRun.executionRow(currentExec)).toEqual({
        ending: 'interrupted',
        ending_cause: PROVIDER_CREDIT_RAN_OUT,
      });
      expect(await endedRun.runRow()).toMatchObject({
        state: 'ended',
        ending: 'interrupted',
        ending_cause: PROVIDER_CREDIT_RAN_OUT,
      });
      await endedRun.app.close();
    });
  }, 120_000);
});
