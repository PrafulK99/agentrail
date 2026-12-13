import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createModelRouter } from '../../src/adapters/models/router.js';
import { listUnjudgedRuns } from '../../src/modules/simulation-judging/history-repository.js';
import { createSimulationJudgingService } from '../../src/modules/simulation-judging/judging-service.js';
import { createSimulationPersonaService } from '../../src/modules/simulation-persona/service.js';
import {
  createSimulationExecutionService,
  type EndedRun,
  SimulationRunLostToPersonaError,
} from '../../src/modules/simulations/execution-service.js';
import { PERSONA_COULD_NOT_ANSWER } from '../../src/modules/simulations/persona-failure.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertProviderCall,
  reportedRecord,
} from '../support/simulation-builders.js';
import {
  insertSignUpRun,
  insertSignUpWorkflow,
  signUpSnapshots,
} from '../support/sign-up-runs.js';

/**
 * A readiness known-good run whose simulated user could not answer the
 * agent, against PostgreSQL: the persona marks the attempt, the runner's
 * report ends it as ours and sends the run back to the queue while it has
 * attempts left, the last one's run ends with no result and is reported,
 * and judging never judges it -- so the gate stays pending and no "Fix step
 * N" is written (prod, 2026-11-19: an inbox AgentMail refused failed
 * JobBoard's and AcmeBot's workflows at step 1). The decision is unit tested
 * in `simulation-persona-failure.test.ts`.
 */

const NOW = new Date('2026-11-19T10:20:00.000Z');
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';

/** A sign-up known-good run and the services its attempts go through. */
async function signUpRun(
  runtime: DatabaseRuntime,
  { maxAttempts }: { maxAttempts: number },
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const tenant = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
  };
  const links = await insertSignUpWorkflow(runtime.db, tenant);
  const run = await insertSignUpRun(runtime.db, { ...tenant, links });
  const reported: Error[] = [];
  const judged: EndedRun[] = [];
  const executions = createSimulationExecutionService({
    judging: {
      request: (ended) => {
        judged.push(ended);
        return Promise.resolve();
      },
    },
    snapshots: signUpSnapshots,
    testCredentialKey: Buffer.alloc(32, 7),
    reportFailure: (error) => {
      reported.push(error);
    },
    database: runtime.db,
    leaseSeconds: 60,
    maxAttempts,
    runTokenSecret: RUN_TOKEN_SECRET,
    gatewayBaseUrl: 'http://gateway.test:3002',
    now: () => NOW,
  });
  const persona = createSimulationPersonaService({
    database: runtime.db,
    model: '@cf/google/gemma-4-26b-a4b-it',
    lastTryMs: { words: 0, choice: 0 },
    chat: undefined,
    chooser: undefined,
    records: undefined,
    secrets: {
      snapshots: signUpSnapshots,
      testCredentialKey: Buffer.alloc(32, 7),
      runTokenSecret: RUN_TOKEN_SECRET,
      gatewayBaseUrl: 'http://gateway.test:3002',
    },
    now: () => NOW,
  });
  const scope = { ...tenant, runId: run.id };

  /** One attempt: claimed, its persona failing when told to, then reported finished. */
  const attempt = async (personaFails: boolean) => {
    const [claimed] = await executions.claim({
      runnerId: 'runner-a',
      capacity: 1,
    });
    if (!claimed) throw new Error('expected the run to be claimed');
    // The run reached its model, so only the persona's failure can keep it
    // from being judged.
    await insertProviderCall(runtime.db, {
      ...tenant,
      runId: run.id,
      executionId: claimed.executionId,
    });
    if (personaFails) await persona.recordUnanswered(claimed.executionId);
    expect(
      await executions.report({
        runnerId: 'runner-a',
        executionId: claimed.executionId,
        // The driver ends the agent on the failure; it exits 0.
        ending: 'finished',
        endingCause: 'The agent exited 0.',
        endedAt: NOW.toISOString(),
        stages: [],
        artifacts: [],
        ...reportedRecord,
      }),
    ).toEqual({ kind: 'recorded' });
    return claimed.executionId;
  };
  const runRow = () =>
    runtime.db
      .selectFrom('simulation_runs')
      .select(['state', 'ending', 'ending_cause'])
      .where('id', '=', run.id)
      .executeTakeFirstOrThrow();
  const executionRow = (id: string) =>
    runtime.db
      .selectFrom('simulation_executions')
      .select(['ending', 'ending_cause'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
  return { scope, attempt, runRow, executionRow, reported, judged };
}

describe('a known-good run whose simulated user could not answer', () => {
  // Fails if someone drops the reconciliation from the report (the attempt
  // keeps `finished`, is judged "asked a question" and the gate blames step
  // 1), requeues past the run's attempts, stops reporting the run it lost,
  // or lets judging or its daily backstop take the run up.
  it('is tried again, and its last attempt ends the run with no result, reported and never judged', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await signUpRun(runtime, { maxAttempts: 2 });

      const first = await run.attempt(true);
      expect(await run.executionRow(first)).toEqual({
        ending: 'interrupted',
        ending_cause: PERSONA_COULD_NOT_ANSWER,
      });
      expect(await run.runRow()).toMatchObject({ state: 'queued' });
      expect(run.judged).toEqual([]);
      expect(run.reported).toEqual([]);

      await run.attempt(true);
      expect(await run.runRow()).toEqual({
        state: 'ended',
        ending: 'interrupted',
        ending_cause: PERSONA_COULD_NOT_ANSWER,
      });
      const [lost, ...more] = run.reported;
      expect(more).toEqual([]);
      expect(lost).toBeInstanceOf(SimulationRunLostToPersonaError);
      expect(lost).toMatchObject({
        runId: run.scope.runId,
        attempt: 2,
        runKind: 'gate',
        gateRun: 'known_good',
      });

      const judging = createSimulationJudgingService({
        database: runtime.db,
        store: undefined,
        storageProfile: 'test',
        snapshots: signUpSnapshots,
        models: createModelRouter({ requestTimeoutMs: 1_000 }),
      });
      expect(
        await judging.start({ ...run.scope, trigger: 'run_ended' }),
      ).toEqual({
        kind: 'skipped',
        reason: 'the simulated user could not answer the agent',
        settledTestId: null,
      });
      const unjudged = await listUnjudgedRuns(runtime.db, 100);
      expect(unjudged.map((row) => row.id)).not.toContain(run.scope.runId);
    });
  });

  // Fails if someone reconciles every ending: a run whose persona answered
  // is the agent's own, and is judged.
  it('keeps the agent’s ending when the persona answered', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const run = await signUpRun(runtime, { maxAttempts: 2 });
      await run.attempt(false);
      expect(await run.runRow()).toMatchObject({
        state: 'ended',
        ending: 'finished',
      });
      expect(run.judged).toHaveLength(1);
    });
  });
});
