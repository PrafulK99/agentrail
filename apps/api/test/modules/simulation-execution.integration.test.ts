import type { DatabaseRuntime } from '@agentrail/db';
import { verifySimulationRunToken } from '@agentrail/simulation-tokens';
import { BlobBackendError } from '@agentrail/blob-storage';
import { describe, expect, it, vi } from 'vitest';

import { findAttemptRecord } from '../../src/modules/simulation-judging/judging-repository.js';
import { ASSIGNMENT_NOT_BUILT } from '../../src/modules/simulations/assignment-building.js';
import { addCallUsage } from '../../src/modules/simulations/usage-repository.js';
import { currentCorrelation } from '../../src/observability/correlation.js';
import {
  createSimulationExecutionService,
  type SimulationExecutionDependencies,
  SimulationLeaseExpiredError,
} from '../../src/modules/simulations/execution-service.js';
import {
  insertActiveOrganizationGraph,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  insertWorkflowVersion,
  seededStarter,
  reportedRecord,
} from '../support/simulation-builders.js';

/**
 * Handing work out, under a lease, against a real migrated database.
 *
 * Everything here needs PostgreSQL rather than a substitute: `for update skip
 * locked` is the mechanism that lets two hosts claim at once, the tenancy
 * predicate is a data-leak class, the unique constraint on
 * `(run, attempt)` is what makes a retry a second row rather than an
 * overwrite, and the fence that stops a stale holder is a comparison of
 * committed state. None of them is a decision over data already in hand, so
 * none of them belongs in a unit test.
 *
 * The rule that decides what an ending means for a run is separately unit
 * tested in `simulation-run-policy.test.ts` and is not restated here; what is
 * proven here is that the wiring calls it and writes what it decided.
 */

const CLAIMED_AT = new Date('2026-09-21T10:00:00.000Z');
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const GATEWAY = 'http://gateway.test:3002';

function serviceFor(
  runtime: DatabaseRuntime,
  now: () => Date,
  reported: Error[] = [],
  // The ids each report was made under: the reporter takes them from here.
  reportedUnder: unknown[] = [],
  requestRecordingSummary?: SimulationExecutionDependencies['requestRecordingSummary'],
) {
  return createSimulationExecutionService({
    // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
    judging: { request: () => Promise.resolve() },
    snapshots: undefined,
    testCredentialKey: Buffer.alloc(32, 7),
    reportFailure: (error) => {
      reported.push(error);
      reportedUnder.push(currentCorrelation());
    },
    ...(requestRecordingSummary === undefined
      ? {}
      : { requestRecordingSummary }),
    database: runtime.db,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    gatewayBaseUrl: GATEWAY,
    now,
  });
}

describe('handing simulation work out', () => {
  it('claims the oldest queued run and records the attempt against it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const older = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: new Date('2026-09-21T09:00:00.000Z'),
        // Not the fixture's default. The token's life is the RUN's own budget
        // plus the margin, and against 1800 the assertion below could not
        // tell that from a constant.
        timeBudgetSeconds: 900,
      });
      // Launched from the Next.js starter: the image and commit it froze.
      const starter = await seededStarter(runtime.db);
      await runtime.db
        .updateTable('simulation_runs')
        .set({
          starter_repository_id: starter.id,
          repository_url: starter.url,
          repository_revision: starter.ref,
          repository_commit: 'b'.repeat(40),
          prepared_image_reference: 'registry.test/argus/prepared-repositories',
          prepared_image_digest: `sha256:${'d'.repeat(64)}`,
        })
        .where('id', '=', older.run.id)
        .execute();
      const newer = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: new Date('2026-09-21T09:30:00.000Z'),
      });

      const assignments = await serviceFor(runtime, () => CLAIMED_AT).claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });

      expect(assignments).toHaveLength(1);
      const [assignment] = assignments;
      expect(assignment?.runId).toBe(older.run.id);
      expect(assignment?.image).toBe(
        `${older.agent.image_reference}@${older.agent.image_digest}`,
      );
      expect(assignment?.repository).toEqual({
        preparedImage: `registry.test/argus/prepared-repositories@sha256:${'d'.repeat(64)}`,
        commit: 'b'.repeat(40),
      });
      expect(assignment?.recordPrefix).toBe(
        `records/${older.run.id}/${assignment?.executionId ?? ''}/`,
      );
      // Beside it, the folder the agent's log is kept in while it works.
      expect(assignment?.livePrefix).toBe(
        `live/${older.run.id}/${assignment?.executionId ?? ''}/`,
      );
      // What the container is handed, and the whole credential rule: a token
      // worth nothing outside this attempt, and the address of the gateway
      // that holds the only real key. Verified rather than matched, because a
      // signature is the only thing that makes the token mean anything.
      const token = assignment?.environment.ANTHROPIC_API_KEY ?? '';
      expect(
        verifySimulationRunToken({
          secret: RUN_TOKEN_SECRET,
          token,
          now: CLAIMED_AT,
        }),
      ).toStrictEqual({
        kind: 'valid',
        claims: {
          executionId: assignment?.executionId,
          provider: 'anthropic',
          // The run's own budget plus the margin that covers pulling the
          // image and cloning the repository before the agent starts.
          expiresAt: new Date(CLAIMED_AT.getTime() + (900 + 300) * 1000),
        },
      });
      // The token is on every request, because Claude Code opens a connection
      // with one that carries no credential header at all.
      expect(assignment?.environment.ANTHROPIC_BASE_URL).toBe(
        `${GATEWAY}/r/${token}`,
      );
      expect(assignment?.leaseExpiresAt).toBe(
        new Date(CLAIMED_AT.getTime() + 60_000).toISOString(),
      );

      // Read the committed state, not the value the service returned.
      const execution = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('run_id', '=', older.run.id)
        .executeTakeFirstOrThrow();
      expect(execution.attempt).toBe(1);
      expect(execution.runner_id).toBe('runner-a/boot-1');
      expect(execution.ended_at).toBeNull();
      // Null until something is written: the prefix is where the record WILL
      // go, and claiming it now would say a record exists where none does.
      expect(execution.record_prefix).toBeNull();

      const runs = await runtime.db
        .selectFrom('simulation_runs')
        .select(['id', 'state', 'current_execution_id'])
        .orderBy('created_at')
        .execute();
      expect(runs).toEqual([
        {
          id: older.run.id,
          state: 'running',
          current_execution_id: execution.id,
        },
        { id: newer.run.id, state: 'queued', current_execution_id: null },
      ]);
    });
  }, 120_000);

  /**
   * `skip locked` is what makes a second runner host additive. Without it the
   * second claim blocks on the first's row lock and then finds the run
   * already running; with it, it steps over and takes different work.
   */
  it('never hands the same run to two runners claiming at once', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const first = await insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
          createdAt: new Date('2026-09-21T09:00:00.000Z'),
        });
        const second = await insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
          createdAt: new Date('2026-09-21T09:30:00.000Z'),
        });

        const service = serviceFor(runtime, () => CLAIMED_AT);
        const [a, b] = await Promise.all([
          service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
          service.claim({ runnerId: 'runner-b/boot-1', capacity: 1 }),
        ]);

        const handedOut = [...a, ...b].map((one) => one.runId).sort();
        expect(handedOut).toEqual([first.run.id, second.run.id].sort());

        const executions = await runtime.db
          .selectFrom('simulation_executions')
          .select(['run_id', 'attempt'])
          .execute();
        expect(executions).toHaveLength(2);
        expect(executions.every((row) => row.attempt === 1)).toBe(true);
      },
      // Two claims at once need two connections, or the second waits forever
      // for the pool rather than for the lock.
      { maxConnections: 4 },
    );
  }, 120_000);

  /**
   * Dispatching work requires an undeleted workspace inside an active
   * organization. A run in either is left where it is rather than started on a
   * host, and this is the predicate that keeps it there.
   */
  it('dispatches nothing from a deleted workspace or an inactive organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const active = await insertActiveOrganizationGraph(runtime.db);
      const deletedWorkspace = await workspaceBuilder({
        orgId: active.organization.id,
        createdBy: active.user.id,
        deletedAt: new Date('2026-09-20T00:00:00.000Z'),
        deletedBy: active.user.id,
      }).insert(runtime.db);

      const otherUser = await userBuilder().insert(runtime.db);
      const disabled = await organizationBuilder({
        createdBy: otherUser.id,
        status: 'disabled',
      }).insert(runtime.db);
      const disabledWorkspace = await workspaceBuilder({
        orgId: disabled.id,
        createdBy: otherUser.id,
      }).insert(runtime.db);

      await insertQueuedRun(runtime.db, {
        orgId: active.organization.id,
        workspaceId: deletedWorkspace.id,
        createdBy: active.user.id,
      });
      await insertQueuedRun(runtime.db, {
        orgId: disabled.id,
        workspaceId: disabledWorkspace.id,
        createdBy: otherUser.id,
      });

      const assignments = await serviceFor(runtime, () => CLAIMED_AT).claim({
        runnerId: 'runner-a/boot-1',
        capacity: 10,
      });

      expect(assignments).toEqual([]);
      const states = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state'])
        .execute();
      expect(states.map((row) => row.state)).toEqual(['queued', 'queued']);
    });
  }, 120_000);

  it('extends the lease and keeps the stage time the runner reported', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      let clock = CLAIMED_AT;
      const service = serviceFor(runtime, () => clock);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      clock = new Date('2026-09-21T10:00:20.000Z');
      const lease = await service.heartbeat({
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        stage: 'preparing',
        // Earlier than the heartbeat that carried it: the runner entered the
        // stage and told us at its next beat, and the record keeps when it
        // HAPPENED rather than when we heard.
        enteredAt: '2026-09-21T10:00:04.000Z',
      });
      expect(lease).toEqual({
        kind: 'held',
        leaseExpiresAt: '2026-09-21T10:01:20.000Z',
      });

      // The same stage again, later. The first arrival is the earliest we
      // could have known, so it is the one kept.
      clock = new Date('2026-09-21T10:00:40.000Z');
      await service.heartbeat({
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        stage: 'preparing',
        enteredAt: '2026-09-21T10:00:39.000Z',
      });

      const stages = await runtime.db
        .selectFrom('simulation_stages')
        .select(['stage', 'entered_at'])
        .where('execution_id', '=', assignment.executionId)
        .execute();
      expect(stages).toEqual([
        {
          stage: 'preparing',
          entered_at: new Date('2026-09-21T10:00:04.000Z'),
        },
      ]);

      const execution = await runtime.db
        .selectFrom('simulation_executions')
        .select(['lease_expires_at'])
        .where('id', '=', assignment.executionId)
        .executeTakeFirstOrThrow();
      expect(execution.lease_expires_at).toEqual(
        new Date('2026-09-21T10:01:40.000Z'),
      );
    });
  }, 120_000);

  // Fails if someone locks the execution `for update` again. A usage report
  // inserts its row first, which takes the lock a foreign key check takes on
  // the execution, and only then updates the execution; `for update` makes a
  // heartbeat wait on that insert, and the report's update then waits on the
  // heartbeat: the shape of the deadlock in which PostgreSQL cancelled a
  // heartbeat on 19 Nov 2026. The heartbeat must not
  // wait at all.
  it('extends the lease while a usage report on the same attempt is still open', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        await insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
        });
        let clock = CLAIMED_AT;
        const service = serviceFor(runtime, () => clock);
        const [assignment] = await service.claim({
          runnerId: 'runner-a/boot-1',
          capacity: 1,
        });
        if (!assignment) throw new Error('expected a claim');

        const report = await runtime.db.startTransaction().execute();
        try {
          await addCallUsage(report, {
            executionId: assignment.executionId,
            provider: 'anthropic',
            model: 'claude-sonnet-5-5',
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reasoningTokens: null,
            prices: null,
            now: CLAIMED_AT,
          });

          clock = new Date('2026-09-21T10:00:20.000Z');
          const beat = service.heartbeat({
            runnerId: 'runner-a/boot-1',
            executionId: assignment.executionId,
            stage: 'preparing',
            enteredAt: '2026-09-21T10:00:04.000Z',
          });
          const waited = new Promise<'waited'>((resolve) =>
            setTimeout(() => resolve('waited'), 2_000),
          );
          const first = await Promise.race([beat, waited]);
          await report.commit().execute();
          await beat;

          expect(first).toEqual({
            kind: 'held',
            leaseExpiresAt: '2026-09-21T10:01:20.000Z',
          });
        } finally {
          if (!report.isCommitted) await report.rollback().execute();
        }
      },
      { maxConnections: 3 },
    );
  }, 120_000);

  it('records what the attempt produced and ends the run with its own cause', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        repositoryUrl: 'https://github.com/acme/demo-api',
        repositoryRevision: 'main',
      });

      let clock = CLAIMED_AT;
      const service = serviceFor(runtime, () => clock);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      clock = new Date('2026-09-21T10:24:40.000Z');
      const report = {
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        ending: 'finished' as const,
        endingCause: 'agent exited 0',
        endedAt: '2026-09-21T10:24:38.000Z',
        stages: [
          { stage: 'running' as const, enteredAt: '2026-09-21T10:00:31.000Z' },
          {
            stage: 'finishing' as const,
            enteredAt: '2026-09-21T10:24:12.000Z',
          },
        ],
        repositoryCommit: 'a'.repeat(40),
        agentReportedVersion: 'claude-code 2.1.278',
        artifacts: [
          {
            kind: 'stream' as const,
            storageKey: `${assignment.recordPrefix}stream.jsonl`,
            byteCount: '49930',
            sha256: 'b'.repeat(64),
          },
          {
            kind: 'workspace' as const,
            storageKey: `${assignment.recordPrefix}workspace.tar`,
            byteCount: '522240',
            sha256: 'c'.repeat(64),
          },
        ],
        ...reportedRecord,
      };
      expect(await service.report(report)).toEqual({ kind: 'recorded' });

      const execution = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('id', '=', assignment.executionId)
        .executeTakeFirstOrThrow();
      expect(execution.ending).toBe('finished');
      expect(execution.ending_cause).toBe('agent exited 0');
      expect(execution.repository_commit).toBe('a'.repeat(40));
      expect(execution.agent_reported_version).toBe('claude-code 2.1.278');
      expect(execution.record_prefix).toBe(assignment.recordPrefix);
      // The runner's parts as it reported them, and the API's own: no
      // simulated-user file was written for this attempt.
      expect(execution.record_parts).toEqual({
        ...reportedRecord.parts,
        simulated_user: { state: 'not_applicable' },
      });
      expect(execution.cpus).toBe(reportedRecord.cpus);
      expect(execution.memory_bytes).toBe(reportedRecord.memoryBytes);

      const run = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'ending', 'ending_cause', 'ended_at'])
        .where('id', '=', assignment.runId)
        .executeTakeFirstOrThrow();
      expect(run).toEqual({
        state: 'ended',
        ending: 'finished',
        ending_cause: 'agent exited 0',
        ended_at: new Date('2026-09-21T10:24:38.000Z'),
      });

      const artifacts = await runtime.db
        .selectFrom('simulation_artifacts')
        .select(['kind', 'byte_count'])
        .where('execution_id', '=', assignment.executionId)
        .orderBy('kind')
        .execute();
      // `Int8` selects as a string all the way through: a byte count can pass
      // `Number.MAX_SAFE_INTEGER`, so nothing along this path narrows it to a
      // number -- not the wire shape, not the column, not the read.
      expect(artifacts).toEqual([
        { kind: 'stream', byte_count: '49930' },
        { kind: 'workspace', byte_count: '522240' },
      ]);

      // Delivered twice, because the first response was lost on the way back.
      // A second ending must not appear, and no artifact may be duplicated.
      expect(await service.report(report)).toEqual({ kind: 'replayed' });
      const afterReplay = await runtime.db
        .selectFrom('simulation_artifacts')
        .select(['id'])
        .where('execution_id', '=', assignment.executionId)
        .execute();
      expect(afterReplay).toHaveLength(2);
    });
  }, 120_000);
});

/**
 * No ceiling is placed on how much a run may produce.
 *
 * This needs a real database because the limit it crosses is PostgreSQL's,
 * not ours: the extended query protocol carries its parameter count in an
 * int16, so one statement binds at most 65,535. The artifact insert uses
 * eight per row, which makes 8,192 rows the first size that fails. A single
 * Claude Code run can offload more session files than that.
 *
 * Nothing about that limit is visible from the types, so only sending the
 * rows shows it.
 */
describe('a run that produced more than one statement can carry', () => {
  it('records every artifact', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      let clock = CLAIMED_AT;
      const service = serviceFor(runtime, () => clock);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      // One past the first failing size, so the chunk boundary is crossed
      // rather than merely approached.
      const count = 8_193;
      clock = new Date('2026-09-21T10:24:40.000Z');
      expect(
        await service.report({
          runnerId: 'runner-a/boot-1',
          executionId: assignment.executionId,
          ending: 'finished',
          endingCause: 'agent exited 0',
          endedAt: '2026-09-21T10:24:38.000Z',
          stages: [],
          artifacts: Array.from({ length: count }, (_unused, index) => ({
            kind: 'session' as const,
            storageKey: `${assignment.recordPrefix}session/${String(index)}.jsonl`,
            byteCount: '128',
            sha256: index.toString(16).padStart(64, '0'),
          })),
          ...reportedRecord,
        }),
      ).toEqual({ kind: 'recorded' });

      const stored = await runtime.db
        .selectFrom('simulation_artifacts')
        .select((eb) => eb.fn.countAll().as('stored'))
        .where('execution_id', '=', assignment.executionId)
        .executeTakeFirstOrThrow();
      expect(Number(stored.stored)).toBe(count);
    });
  }, 120_000);
});

/**
 * What happens when the host holding a run disappears.
 *
 * This is the case `simulation_executions` exists as its own table for: the
 * first attempt has a cause, a partial record and provider spend, and one
 * table would overwrite all of it.
 */
describe('a runner that stops reporting', () => {
  it('gives the attempt up, returns the run to the queue, and keeps the first attempt beside the second', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      let clock = CLAIMED_AT;
      const reported: Error[] = [];
      const reportedUnder: unknown[] = [];
      const service = serviceFor(runtime, () => clock, reported, reportedUnder);
      const [first] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!first) throw new Error('expected a claim');

      // Past the lease, with no heartbeat in between.
      clock = new Date('2026-09-21T10:02:00.000Z');
      expect(await service.expireDeadLeases()).toBe(1);
      // Fails if someone stops reporting a runner that went quiet: no retry
      // brings its host back, so a person has to see it.
      expect(reported).toEqual([expect.any(SimulationLeaseExpiredError)]);
      // Fails if someone reports it under the sweep's ids alone, which name
      // no run, organization or workspace.
      expect(reportedUnder).toHaveLength(1);
      expect(reportedUnder[0]).toMatchObject({
        simulationRunId: first.runId,
      });
      expect(Object.keys(reportedUnder[0] as object)).toEqual(
        expect.arrayContaining(['orgId', 'workspaceId']),
      );

      const abandoned = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('id', '=', first.executionId)
        .executeTakeFirstOrThrow();
      // `interrupted`, never `could_not_start`: the attempt was handed out and
      // may well have had an agent working. the run rules forbid
      // reporting our own infrastructure's failure as the agent's.
      expect(abandoned.ending).toBe('interrupted');
      expect(abandoned.ending_cause).toContain('stopped responding');
      // Every part a baseline run can have is incomplete, saying only what is
      // known; the rest are not applicable. The runner may have stored its
      // record and lost only the report; the sweep cannot tell, so it does
      // not say.
      const sweptNote = {
        state: 'incomplete',
        note: 'The machine running this run never reported back, so whether it saved anything is not known.',
      };
      expect(abandoned.record_parts).toEqual({
        stream: sweptNote,
        stderr: sweptNote,
        session: sweptNote,
        workspace: sweptNote,
        diff: sweptNote,
        network: sweptNote,
        setup: { state: 'not_applicable' },
        state_read: { state: 'not_applicable' },
        browser: { state: 'not_applicable' },
        simulated_user: { state: 'not_applicable' },
      });
      // Nothing was heard from it, so nothing is claimed about it.
      expect(abandoned.repository_commit).toBeNull();
      expect(abandoned.record_prefix).toBeNull();

      const requeued = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'ending'])
        .where('id', '=', first.runId)
        .executeTakeFirstOrThrow();
      expect(requeued).toEqual({ state: 'queued', ending: null });

      // A second host takes it. The first attempt is still there.
      clock = new Date('2026-09-21T10:03:00.000Z');
      const [second] = await service.claim({
        runnerId: 'runner-b/boot-1',
        capacity: 1,
      });
      expect(second?.runId).toBe(first.runId);
      expect(second?.executionId).not.toBe(first.executionId);

      const attempts = await runtime.db
        .selectFrom('simulation_executions')
        .select(['attempt', 'runner_id', 'ending'])
        .where('run_id', '=', first.runId)
        .orderBy('attempt')
        .execute();
      expect(attempts).toEqual([
        { attempt: 1, runner_id: 'runner-a/boot-1', ending: 'interrupted' },
        { attempt: 2, runner_id: 'runner-b/boot-1', ending: null },
      ]);

      // The runner that lost its lease wakes up and reports anyway. Accepting
      // it would let a stale holder overwrite a run somebody else now owns.
      expect(
        await service.report({
          runnerId: 'runner-a/boot-1',
          executionId: first.executionId,
          ending: 'finished',
          endingCause: 'agent exited 0',
          endedAt: '2026-09-21T10:02:30.000Z',
          stages: [],
          artifacts: [],
          ...reportedRecord,
        }),
      ).toEqual({ kind: 'lost' });

      // And the case the ending comparison could not see. `interrupted` is
      // what the sweep wrote AND an ending a runner legitimately reports: a
      // container that outlived the client reading it, a Docker failure after
      // the agent had produced output, anything thrown inside the sequence.
      // Comparing the two endings called this first delivery a replay, threw
      // its artifacts away, and told the runner it had been accepted -- which
      // is what made the runner delete the only local copy of objects already
      // uploaded under a prefix no row names.
      expect(
        await service.report({
          runnerId: 'runner-a/boot-1',
          executionId: first.executionId,
          ending: 'interrupted',
          endingCause:
            'This run stopped early because of a problem on our side. Run it again, and contact support if it continues.',
          endedAt: '2026-09-21T10:02:30.000Z',
          stages: [{ stage: 'running', enteredAt: '2026-09-21T10:00:30.000Z' }],
          artifacts: [
            {
              kind: 'stream',
              storageKey: `records/${first.runId}/${first.executionId}/stream.jsonl`,
              byteCount: '412',
              sha256: 'a'.repeat(64),
            },
          ],
          ...reportedRecord,
        }),
      ).toEqual({ kind: 'lost' });

      // Refused means refused: the row still says what the sweep said, and
      // nothing the refused report carried was written.
      const afterRefusal = await runtime.db
        .selectFrom('simulation_executions')
        .selectAll()
        .where('id', '=', first.executionId)
        .executeTakeFirstOrThrow();
      expect(afterRefusal.ending).toBe('interrupted');
      expect(afterRefusal.ending_cause).toContain('stopped responding');
      expect(afterRefusal.cpus).toBeNull();
      expect(afterRefusal.record_prefix).toBeNull();
      expect(
        await runtime.db
          .selectFrom('simulation_artifacts')
          .select('id')
          .where('execution_id', '=', first.executionId)
          .execute(),
      ).toEqual([]);

      expect(
        await service.heartbeat({
          runnerId: 'runner-a/boot-1',
          executionId: first.executionId,
          stage: 'running',
          enteredAt: '2026-09-21T10:02:30.000Z',
        }),
      ).toEqual({ kind: 'lost' });

      const stillQueuedElsewhere = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'ending', 'current_execution_id'])
        .where('id', '=', first.runId)
        .executeTakeFirstOrThrow();
      expect(stillQueuedElsewhere.state).toBe('running');
      expect(stillQueuedElsewhere.ending).toBeNull();
      expect(stillQueuedElsewhere.current_execution_id).toBe(
        second?.executionId,
      );
    });
  }, 120_000);

  /**
   * The bound is what stops a run that can never succeed from being claimed
   * ahead of real work forever: it keeps its original `created_at`, and work
   * is handed out oldest first.
   */
  it('ends the run once its attempts are used up, carrying the last cause', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        repositoryUrl: 'https://example.test/none',
        repositoryRevision: 'main',
      });

      let clock = CLAIMED_AT;
      const service = serviceFor(runtime, () => clock);
      const cause = "fatal: repository 'https://example.test/none' not found";
      let runId = '';

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        clock = new Date(CLAIMED_AT.getTime() + attempt * 10_000);
        // Each attempt claims, fails to prepare, and reports. Sequential
        // because the next claim depends on the previous report committing.
        const [assignment] = await service.claim({
          runnerId: `runner-a/boot-${String(attempt)}`,
          capacity: 1,
        });
        if (!assignment) throw new Error(`expected a claim on ${attempt}`);
        runId = assignment.runId;
        expect(
          await service.report({
            runnerId: `runner-a/boot-${String(attempt)}`,
            executionId: assignment.executionId,
            ending: 'could_not_start',
            endingCause: cause,
            endedAt: clock.toISOString(),
            stages: [{ stage: 'preparing', enteredAt: clock.toISOString() }],
            artifacts: [],
            ...reportedRecord,
          }),
        ).toEqual({ kind: 'recorded' });
      }

      const run = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'ending', 'ending_cause'])
        .where('id', '=', runId)
        .executeTakeFirstOrThrow();
      // The last attempt's own words, copied rather than mapped.
      expect(run).toEqual({
        state: 'ended',
        ending: 'could_not_start',
        ending_cause: cause,
      });

      // Ended means gone from the queue: nothing claims it a fourth time.
      clock = new Date(CLAIMED_AT.getTime() + 60_000);
      expect(
        await service.claim({ runnerId: 'runner-a/boot-4', capacity: 1 }),
      ).toEqual([]);

      const attempts = await runtime.db
        .selectFrom('simulation_executions')
        .select(['attempt'])
        .where('run_id', '=', runId)
        .execute();
      expect(attempts).toHaveLength(3);
    });
  }, 120_000);
});

describe('the claim, after its rebuild (runtime LLD 10)', () => {
  it("takes each workspace's first queued run before any workspace's second", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const busy = await insertActiveOrganizationGraph(runtime.db);
      const quiet = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-quiet-user',
        orgExternalAuthId: 'external-quiet-org',
        userEmail: 'quiet@example.com',
      });
      const queue = (graph: typeof busy, minutes: number) =>
        insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
          createdAt: new Date(CLAIMED_AT.getTime() - (60 - minutes) * 60_000),
        });
      // One workspace queued a batch; the other queued one run after it.
      const first = await queue(busy, 1);
      await queue(busy, 2);
      await queue(busy, 3);
      const later = await queue(quiet, 4);

      const claimed = await serviceFor(runtime, () => CLAIMED_AT).claim({
        runnerId: 'runner-a/boot-1',
        capacity: 2,
      });

      expect(claimed.map((one) => one.runId).sort()).toEqual(
        [first.run.id, later.run.id].sort(),
      );
    });
  });

  // Fails if someone holds a workspace's keyed runs back to one at a time
  // again: context.dev's 75 known-good gate runs took 3 to 4 hours that way
  // (2026-11-09). A state read counts only the run's own item, so runs that
  // share the test account no longer wait on each other.
  it("claims a workspace's keyed runs side by side", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mine = await insertActiveOrganizationGraph(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-other-user',
        orgExternalAuthId: 'external-other-org',
        userEmail: 'other@example.com',
      });
      const queue = async (
        graph: typeof mine,
        minutes: number,
        keyed: boolean,
      ) => {
        const queued = await insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
          createdAt: new Date(CLAIMED_AT.getTime() - (60 - minutes) * 60_000),
        });
        if (keyed)
          await runtime.db
            .updateTable('simulation_runs')
            .set({ key_placement: 'proxy_swap' })
            .where('id', '=', queued.run.id)
            .execute();
        return queued.run.id;
      };
      const firstKeyed = await queue(mine, 1, true);
      const secondKeyed = await queue(mine, 2, true);
      const unkeyed = await queue(mine, 3, false);
      const otherKeyed = await queue(other, 4, true);

      // The keyed runs here have no vault key variable, so their assignments
      // cannot be built and the claim ends them; that it took them, no
      // longer queued, is what is read.
      const service = serviceFor(runtime, () => CLAIMED_AT);
      const running = async () =>
        (
          await runtime.db
            .selectFrom('simulation_runs')
            .select('id')
            .where('state', '<>', 'queued')
            .execute()
        )
          .map((row) => row.id)
          .sort();
      await service.claim({ runnerId: 'runner-a/boot-1', capacity: 4 });
      expect(await running()).toEqual(
        [firstKeyed, secondKeyed, unkeyed, otherKeyed].sort(),
      );
    });
  });

  // Fails if someone puts every gate run ahead of every workspace's queue
  // again (Tailspin's gate runs held Buildrunner's scenarios 20 minutes on
  // 2026-11-09), or drops gate runs' place ahead of their own workspace's
  // older runs.
  it("takes a workspace's gate runs before its own runs, and never before another workspace's turn", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const gating = await insertActiveOrganizationGraph(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-other-user',
        orgExternalAuthId: 'external-other-org',
        userEmail: 'other@example.com',
      });
      const queue = async (graph: typeof gating, minutes: number) =>
        (
          await insertQueuedRun(runtime.db, {
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            createdBy: graph.user.id,
            createdAt: new Date(CLAIMED_AT.getTime() - (60 - minutes) * 60_000),
          })
        ).run.id;
      const links = await insertWorkflowVersion(runtime.db, {
        orgId: gating.organization.id,
        workspaceId: gating.workspace.id,
        content: { schemaVersion: 1 },
      });
      const gate = async (minutes: number) => {
        const id = await queue(gating, minutes);
        await runtime.db
          .updateTable('simulation_runs')
          .set({
            run_kind: 'gate',
            product_key: 'payouts',
            gate_run: 'known_good',
            workflow_version_id: links.workflowVersionId,
            brand_vault_version_id: links.brandVaultVersionId,
          })
          .where('id', '=', id)
          .execute();
        return id;
      };
      // The gating workspace's older run, then its gate runs; the other
      // workspace queued one run after them all.
      await queue(gating, 1);
      const firstGate = await gate(2);
      await gate(3);
      const othersRun = await queue(other, 4);

      // The gate runs' content won't parse, so the answer leaves them out;
      // the claim takes them, so they are no longer queued, which is what is read.
      await serviceFor(runtime, () => CLAIMED_AT).claim({
        runnerId: 'runner-a/boot-1',
        capacity: 2,
      });

      const running = await runtime.db
        .selectFrom('simulation_runs')
        .select('id')
        .where('state', '<>', 'queued')
        .execute();
      expect(running.map((row) => row.id).sort()).toEqual(
        [firstGate, othersRun].sort(),
      );
    });
  });

  // Fails if someone reads the state read's start from the attempt's claim
  // instead: the seeds run before the agent, so what they create would count
  // as the agent's work.
  it("marks the agent's start by its running stage, after the seeds", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
        createdAt: new Date(CLAIMED_AT.getTime() - 60_000),
      });
      const [assignment] = await serviceFor(runtime, () => CLAIMED_AT).claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        runId: assignment?.runId ?? '',
        executionId: assignment?.executionId ?? '',
      };
      const seedsDone = new Date(CLAIMED_AT.getTime() + 90_000);
      await runtime.db
        .insertInto('simulation_stages')
        .values([
          {
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: scope.runId,
            execution_id: scope.executionId,
            stage: 'preparing',
            entered_at: CLAIMED_AT,
          },
          {
            org_id: scope.orgId,
            workspace_id: scope.workspaceId,
            run_id: scope.runId,
            execution_id: scope.executionId,
            stage: 'running',
            entered_at: seedsDone,
          },
        ])
        .execute();

      const { agentStartedAt } = await findAttemptRecord(runtime.db, scope);

      expect(agentStartedAt).toEqual(seedsDone);
    });
  });

  // Checkpoint 5's Mailer run needed a key the workspace never got: every
  // claim failed to build it, and it ended "interrupted: the machine stopped
  // responding" once its lease ran out. Fails if someone leaves such a run to
  // its lease again, retries it, stores the build's internal reason for the
  // run page instead of the customer's sentence, or stops reporting it.
  it('ends a run whose assignment could not be built could_not_start, with the customer sentence, and reports the reason', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const { run } = await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      // Given a key, but linked to no workflow version naming its product.
      await runtime.db
        .updateTable('simulation_runs')
        .set({ key_placement: 'proxy_swap' })
        .where('id', '=', run.id)
        .execute();
      const reported: Error[] = [];

      const claimed = await serviceFor(
        runtime,
        () => CLAIMED_AT,
        reported,
      ).claim({ runnerId: 'runner-a/boot-1', capacity: 1 });

      expect(claimed).toEqual([]);
      expect(reported).toMatchObject([{ name: 'AssignmentBuildError' }]);
      const ended = await runtime.db
        .selectFrom('simulation_runs')
        .select(['state', 'ending', 'ending_cause'])
        .where('id', '=', run.id)
        .executeTakeFirstOrThrow();
      // The customer reads our sentence; the build's reason is reported.
      expect(ended).toEqual({
        state: 'ended',
        ending: 'could_not_start',
        ending_cause: ASSIGNMENT_NOT_BUILT,
      });
      expect(reported[0]?.message).toBe(
        "Building a run's assignment failed: it is given a key but links to no workflow version naming its product",
      );
      expect(
        await runtime.db
          .selectFrom('simulation_executions')
          .select(['ending', 'closed_by'])
          .where('run_id', '=', run.id)
          .execute(),
      ).toEqual([{ ending: 'could_not_start', closed_by: 'claim' }]);
    });
  });

  it('sends no baseline run to judging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      const judged: unknown[] = [];
      const service = createSimulationExecutionService({
        judging: {
          request: (run) => {
            judged.push(run);
            return Promise.resolve();
          },
        },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: RUN_TOKEN_SECRET,
        gatewayBaseUrl: GATEWAY,
        now: () => CLAIMED_AT,
      });
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      const outcome = await service.report({
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        ending: 'finished',
        endingCause: 'agent exited 0',
        endedAt: '2026-09-21T10:24:38.000Z',
        stages: [],
        artifacts: [],
        ...reportedRecord,
      });

      expect(outcome).toEqual({ kind: 'recorded' });
      expect(judged).toEqual([]);
      // Ended with both fingerprints, as every ended run is.
      expect(
        await runtime.db
          .selectFrom('simulation_runs')
          .select(['state', 'setup_fingerprint', 'agent_fingerprint'])
          .executeTakeFirstOrThrow(),
      ).toMatchObject({
        state: 'ended',
        setup_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
        agent_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      });
    });
  });
});

describe('the claim and the judging send, for runs that link to a workflow', () => {
  it("answers the claim's other runs when one run's workflow content won't parse", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const good = await insertQueuedRun(runtime.db, {
        ...scope,
        createdBy: graph.user.id,
      });
      const broken = await insertQueuedRun(runtime.db, {
        ...scope,
        createdBy: graph.user.id,
      });
      // A gate run whose stored content the contract refuses (synthetic).
      const links = await insertWorkflowVersion(runtime.db, {
        ...scope,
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
        .where('id', '=', broken.run.id)
        .execute();
      const reported: Error[] = [];

      const claimed = await serviceFor(
        runtime,
        () => CLAIMED_AT,
        reported,
      ).claim({ runnerId: 'runner-a/boot-1', capacity: 2 });

      expect(claimed.map((one) => one.runId)).toEqual([good.run.id]);
      expect(reported).toMatchObject([
        { name: 'AssignmentBuildError', runId: broken.run.id },
      ]);
    });
  });

  it('sends an ended gate run to judging once its ending has committed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const { run } = await insertQueuedRun(runtime.db, {
        ...scope,
        createdBy: graph.user.id,
      });
      const judged: { runId: string; ended: unknown }[] = [];
      const service = createSimulationExecutionService({
        judging: {
          request: async (request) => {
            // Read in another connection: only a committed ending is seen.
            const seen = await runtime.db
              .selectFrom('simulation_runs')
              .select('state')
              .where('id', '=', request.runId)
              .executeTakeFirstOrThrow();
            judged.push({ runId: request.runId, ended: seen.state });
          },
        },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        reportFailure: (error) => {
          throw error;
        },
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: RUN_TOKEN_SECRET,
        gatewayBaseUrl: GATEWAY,
        now: () => CLAIMED_AT,
      });
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      // Claimed as a baseline run, then made a gate run, so the claim needs
      // no snapshot; the report reads only the run's kind and links.
      const links = await insertWorkflowVersion(runtime.db, {
        ...scope,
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
        .where('id', '=', run.id)
        .execute();

      await service.report({
        runnerId: 'runner-a/boot-1',
        executionId: assignment.executionId,
        ending: 'finished',
        endingCause: 'agent exited 0',
        endedAt: '2026-09-21T10:24:38.000Z',
        stages: [],
        artifacts: [],
        ...reportedRecord,
      });

      expect(judged).toEqual([{ runId: run.id, ended: 'ended' }]);
    });
  });
});

describe('the claim, for a run whose vault snapshot will not read', () => {
  // Fails if someone ends a run for good on the snapshot store's passing
  // outage (it ran again before the claim ended runs it could not build),
  // or retries one whose snapshot will never parse or that the store
  // refused for good.
  it.each([
    {
      case: 'the store does not answer',
      error: new BlobBackendError('get', {
        httpStatus: null,
        providerCode: null,
        requestId: null,
        extendedRequestId: null,
        networkCode: 'ECONNRESET',
        sdkErrorName: null,
      }),
      state: 'queued',
    },
    {
      case: 'the store refuses the read',
      error: new BlobBackendError('get', {
        httpStatus: 403,
        providerCode: 'AccessDenied',
        requestId: null,
        extendedRequestId: null,
        networkCode: null,
        sdkErrorName: 'AccessDenied',
      }),
      state: 'ended',
    },
    {
      case: 'the snapshot will not parse',
      error: new SyntaxError('Unexpected end of JSON input'),
      state: 'ended',
    },
  ])(
    'when $case, closes the attempt and leaves the run $state',
    async ({ error, state }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        const scope = {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
        };
        const { run } = await insertQueuedRun(runtime.db, {
          ...scope,
          createdBy: graph.user.id,
        });
        const links = await insertWorkflowVersion(runtime.db, {
          ...scope,
          content: {
            schemaVersion: 2,
            job: {
              text: 'create a payout',
              outcome: 'A payout was created.',
            },
            writtenFrom: { kind: 'job' },
            steps: [],
            results: [
              {
                key: 'r1',
                title: 'A payout was created.',
                confirms: null,
                signals: [
                  {
                    kind: 'judge',
                    key: 'r1a',
                    templateId: 'job_done',
                    slot: 'outcome',
                  },
                ],
              },
            ],
            claimKeys: [],
            seed: [],
          },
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
          .where('id', '=', run.id)
          .execute();
        const service = createSimulationExecutionService({
          judging: { request: () => Promise.resolve() },
          snapshots: {
            readVaultSnapshot: () => Promise.reject(error),
            currentVersionId: () => Promise.resolve(links.brandVaultVersionId),
          },
          testCredentialKey: Buffer.alloc(32, 7),
          reportFailure: () => undefined,
          database: runtime.db,
          leaseSeconds: 60,
          maxAttempts: 3,
          runTokenSecret: RUN_TOKEN_SECRET,
          gatewayBaseUrl: GATEWAY,
          now: () => CLAIMED_AT,
        });

        expect(
          await service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
        ).toEqual([]);
        expect(
          await runtime.db
            .selectFrom('simulation_executions')
            .select(['ending', 'closed_by'])
            .execute(),
        ).toEqual([{ ending: 'could_not_start', closed_by: 'claim' }]);
        expect(
          (
            await runtime.db
              .selectFrom('simulation_runs')
              .select('state')
              .where('id', '=', run.id)
              .executeTakeFirstOrThrow()
          ).state,
        ).toBe(state);
      });
    },
  );
});

describe('the claim, for a run whose workflow content will not parse', () => {
  // Fails if someone closes such an attempt without its parts, or marks the
  // parts its unreadable content cannot rule out as missing rather than
  // incomplete.
  it('closes the attempt, marking the parts it cannot rule out incomplete', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const { run } = await insertQueuedRun(runtime.db, {
        ...scope,
        createdBy: graph.user.id,
      });
      const links = await insertWorkflowVersion(runtime.db, {
        ...scope,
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
        .where('id', '=', run.id)
        .execute();
      const service = serviceFor(runtime, () => CLAIMED_AT);
      // Its build fails, so the claim leaves it out and closes it.
      expect(
        await service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
      ).toEqual([]);

      const attempt = await runtime.db
        .selectFrom('simulation_executions')
        .select(['ending', 'closed_by', 'record_parts'])
        .executeTakeFirstOrThrow();
      expect([attempt.ending, attempt.closed_by]).toEqual([
        'could_not_start',
        'claim',
      ]);
      expect(attempt.record_parts).toMatchObject({
        setup: { state: 'incomplete' },
        state_read: { state: 'incomplete' },
      });
    });
  });
});

// Fails if report queues the wrong scope, publishes before commit, or lets a failed publish change the accepted report.
it('requests the exact attempt summary after commit and reports a failed enqueue separately', async () => {
  await withApiDatabaseTestFixture(
    async ({ runtime }) => {
      const { db } = runtime;
      const graph = await insertActiveOrganizationGraph(db);
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const { run } = await insertQueuedRun(db, {
        ...scope,
        createdBy: graph.user.id,
        createdAt: CLAIMED_AT,
      });
      const reported: Error[] = [];
      const failure = new TypeError('Queue connection reset');
      const requestRecordingSummary = vi.fn(
        async (target: { executionId: string }) => {
          const { ended_at } = await db
            .selectFrom('simulation_executions')
            .select('ended_at')
            .where('org_id', '=', scope.orgId)
            .where('workspace_id', '=', scope.workspaceId)
            .where('id', '=', target.executionId)
            .executeTakeFirstOrThrow();
          expect(ended_at).toEqual(CLAIMED_AT);
          throw failure;
        },
      );
      const service = serviceFor(
        runtime,
        () => CLAIMED_AT,
        reported,
        [],
        requestRecordingSummary,
      );
      const [assignment] = await service.claim({
        runnerId: 'northwind/runner',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a Northwind claim');

      expect(
        await service.report({
          runnerId: 'northwind/runner',
          executionId: assignment.executionId,
          ending: 'finished',
          endingCause: 'agent exited 0',
          endedAt: CLAIMED_AT.toISOString(),
          stages: [],
          artifacts: [],
          ...reportedRecord,
        }),
      ).toEqual({ kind: 'recorded' });
      expect(requestRecordingSummary).toHaveBeenCalledExactlyOnceWith({
        ...scope,
        runId: run.id,
        executionId: assignment.executionId,
      });
      expect(reported).toEqual([
        expect.objectContaining({
          name: 'RecordingSummaryRequestNotSentError',
          executionId: assignment.executionId,
          cause: failure,
        }),
      ]);
    },
    { maxConnections: 2 },
  );
});
