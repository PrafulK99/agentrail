import { type DatabaseRuntime, sql } from '@agentrail/db';
import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_EXECUTION_HEADER,
  SIMULATION_MODEL_CALL_HEADER,
} from '@agentrail/simulation-tokens';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../../src/app.js';
import {
  createSdkSetupLeaseSweepFunction,
  SDK_SETUP_LEASE_SWEEP,
} from '../../../src/inngest/functions/sdk-setup/lease-sweep.js';
import { createSdkSetupWakeFunction } from '../../../src/inngest/functions/sdk-setup/wake.js';
import type { Telemetry } from '../../../src/observability/reporter.js';
import type { WorkerBatch } from '../../../src/ports/worker-batch.js';
import {
  createSimulationPersonaService,
  NO_ONE_TO_ASK,
} from '../../../src/modules/simulation-persona/index.js';
import {
  createSdkSetupGatewayCalls,
  createSdkSetupSweep,
  createSdkSetupWorkService,
  SDK_SETUP_CAPS,
  type SdkSetupSwitch,
} from '../../../src/modules/sdk-setup/index.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createExternalAuthStub } from '../../support/external-auth.js';
import {
  addPlanRepository,
  insertAttempt,
  readAttempt,
  recordedEvents,
  type SeededWorkspace,
  seedWorkspace,
} from './attempt-fixtures.js';
import { fakeGithub } from './fake-github.js';

/**
 * What moves Cloud attempts with no runner or Admin asking, against
 * PostgreSQL: the lease
 * sweep, the wake's count, and the credential gateway's usage and refusal
 * reports for an attempt.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ON: SdkSetupSwitch = { enabled: true, organizationIds: null };
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

let repositories = 0;
async function repositoryOf(
  runtime: DatabaseRuntime,
  seeded: SeededWorkspace,
): Promise<string> {
  repositories += 1;
  return addPlanRepository(runtime.db, seeded, {
    githubRepositoryId: 6000 + repositories,
    fullName: `example-org/repository-${String(repositories)}`,
  });
}

describe('the lease sweep', () => {
  // Fails if someone reads leases before connections, so an attempt whose
  // heartbeat stopped with its connection is called `lease_expired`; leaves
  // a Cloud attempt of an ended connection live; touches a local attempt,
  // which cannot fail; or ends a lease that has not lapsed (HLD §12, §13).
  it('ends the attempts of an ended connection before it reads any lease, and leaves local attempts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const ended = await seedWorkspace(runtime.db, {
        connection: 'disconnected',
      });
      const queued = await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        { status: 'queued' },
      );
      const lapsed = await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        { status: 'running', leaseExpiresAt: minutes(-5) },
      );
      const publishing = await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        { status: 'publishing', statusChangedAt: minutes(-1) },
      );
      const local = await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        { status: 'queued', mode: 'local' },
      );
      const live = await seedWorkspace(runtime.db);
      const stopped = await insertAttempt(
        runtime.db,
        live,
        await repositoryOf(runtime, live),
        { status: 'running', leaseExpiresAt: minutes(-1) },
      );
      const beating = await insertAttempt(
        runtime.db,
        live,
        await repositoryOf(runtime, live),
        { status: 'running', leaseExpiresAt: minutes(1) },
      );
      const { events, sent } = recordedEvents();

      const swept = await createSdkSetupSweep({
        database: runtime.db,
        events,
        now: () => NOW,
      }).sweep();

      for (const attempt of [queued, lapsed, publishing])
        expect(await readAttempt(runtime.db, attempt)).toMatchObject({
          status: 'failed',
          failure: 'connection_ended',
        });
      expect((await readAttempt(runtime.db, local)).status).toBe('queued');
      expect(await readAttempt(runtime.db, stopped)).toMatchObject({
        status: 'failed',
        failure: 'lease_expired',
        runner_id: null,
      });
      expect((await readAttempt(runtime.db, beating)).status).toBe('running');
      expect(swept).toEqual({
        connectionEnded: 3,
        leaseExpired: [
          {
            attemptId: stopped,
            orgId: live.orgId,
            workspaceId: live.workspaceId,
          },
        ],
        gaveUp: [],
        resent: 0,
      });
      expect(sent.at(-1)).toEqual({ name: 'work.available' });
    });
  });

  // Fails if someone leaves an attempt `publishing` for ever when its first
  // hand-off is lost, sends the hand-off again before the publish had its
  // time, or never gives up (HLD §4.4: re-send at 10 minutes, give up at
  // 60).
  it('sends a lost hand-off again, and gives up on a publish past the hour', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const fresh = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'publishing', statusChangedAt: minutes(-5) },
      );
      const lost = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'publishing', statusChangedAt: minutes(-11) },
      );
      const stuck = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'publishing', statusChangedAt: minutes(-61) },
      );
      const { events, sent } = recordedEvents();

      await createSdkSetupSweep({
        database: runtime.db,
        events,
        now: () => NOW,
      }).sweep();

      expect(sent).toEqual([
        { name: 'attempt.reported', attemptId: lost },
        { name: 'work.available' },
      ]);
      expect((await readAttempt(runtime.db, fresh)).status).toBe('publishing');
      expect((await readAttempt(runtime.db, lost)).status).toBe('publishing');
      expect(await readAttempt(runtime.db, stuck)).toMatchObject({
        status: 'failed',
        failure: 'publish_gave_up',
      });
    });
  });

  // Fails if someone removes the `workspace.deleted_at is null` or
  // `organization.status = 'active'` filter from `listPublishingSince`:
  // stuck publishing attempts in disabled orgs or soft-deleted workspaces
  // would have their publish hand-off resent on every sweep.
  it('skips publishing hand-off resends for a disabled organization or deleted workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const active = await seedWorkspace(runtime.db);
      const activeLost = await insertAttempt(
        runtime.db,
        active,
        await repositoryOf(runtime, active),
        { status: 'publishing', statusChangedAt: minutes(-11) },
      );

      const disabled = await seedWorkspace(runtime.db);
      await insertAttempt(
        runtime.db,
        disabled,
        await repositoryOf(runtime, disabled),
        { status: 'publishing', statusChangedAt: minutes(-11) },
      );
      await runtime.db
        .updateTable('organizations')
        .set({ status: 'disabled' })
        .where('id', '=', disabled.orgId)
        .execute();

      const deleted = await seedWorkspace(runtime.db);
      await insertAttempt(
        runtime.db,
        deleted,
        await repositoryOf(runtime, deleted),
        { status: 'publishing', statusChangedAt: minutes(-11) },
      );
      await runtime.db
        .updateTable('workspaces')
        .set({ deleted_at: NOW, deleted_by: deleted.userId })
        .where('id', '=', deleted.workspaceId)
        .execute();

      const { events, sent } = recordedEvents();

      const result = await createSdkSetupSweep({
        database: runtime.db,
        events,
        now: () => NOW,
      }).sweep();

      expect(result.resent).toBe(1);
      expect(sent).toEqual([
        { name: 'attempt.reported', attemptId: activeLost },
        { name: 'work.available' },
      ]);
    });
  });
});

describe('the lease sweep function', () => {
  // Fails if someone stops reporting an attempt the sweep ended for a
  // reason of ours (a runner that died, a publish that never finished),
  // reports one without its tenant, or reports a customer's disconnect as
  // a failure (HLD §13).
  it("reports each lapsed lease and given-up publish under its attempt's tenant, and no ended connection", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const ended = await seedWorkspace(runtime.db, {
        connection: 'disconnected',
      });
      await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        {
          status: 'queued',
        },
      );
      const live = await seedWorkspace(runtime.db);
      const lapsed = await insertAttempt(
        runtime.db,
        live,
        await repositoryOf(runtime, live),
        { status: 'running', leaseExpiresAt: minutes(-1) },
      );
      const stuck = await insertAttempt(
        runtime.db,
        live,
        await repositoryOf(runtime, live),
        { status: 'publishing', statusChangedAt: minutes(-61) },
      );
      const reported: { error: unknown; context: unknown }[] = [];
      const telemetry: Telemetry = {
        captureException: (error, context) => {
          reported.push({ error, context });
        },
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      };
      const inngest = new Inngest({ id: 'argus-sdk-setup-sweep-test' });
      const fn = createSdkSetupLeaseSweepFunction(
        inngest,
        createSdkSetupSweep({
          database: runtime.db,
          events: recordedEvents().events,
          now: () => NOW,
        }),
        telemetry,
      );

      const run = await new InngestTestEngine({ function: fn }).execute({
        events: [
          {
            name: 'inngest/scheduled.timer',
            data: { cron: SDK_SETUP_LEASE_SWEEP.crontab },
            ts: NOW.getTime(),
          },
        ],
      });

      expect(run.error).toBeUndefined();
      expect(
        reported.map(({ error, context }) => ({
          name: (error as Error).name,
          attemptId: (error as { attemptId: string }).attemptId,
          orgId: (context as { orgId?: string }).orgId,
          workspaceId: (context as { workspaceId?: string }).workspaceId,
        })),
      ).toEqual([
        {
          name: 'SdkSetupLeaseExpiredError',
          attemptId: lapsed,
          orgId: live.orgId,
          workspaceId: live.workspaceId,
        },
        {
          name: 'SdkSetupPublishGaveUpError',
          attemptId: stuck,
          orgId: live.orgId,
          workspaceId: live.workspaceId,
        },
      ]);
    });
  });
});

describe('the wake function', () => {
  // Fails if someone submits Batch jobs where no setup pool is deployed,
  // or stops waking the pool for claimable work: it submits
  // min(capacity, waiting + running) - active jobs, through the unchanged
  // `wakeBatchWorkers` (HLD §11, §12).
  it('submits nothing without a setup pool, and asks the pool for what a claim could take', async () => {
    const inngest = new Inngest({ id: 'argus-sdk-setup-wake-test' });
    const work = {
      count: () => Promise.resolve({ waiting: 3, running: 1 }),
    };
    let submitted = 0;
    const batch: WorkerBatch = {
      countActive: () => Promise.resolve(1),
      submit: () => {
        submitted += 1;
        return Promise.resolve();
      },
    };
    const wake = (pool?: { batch: WorkerBatch; capacity: number }) =>
      new InngestTestEngine({
        function: createSdkSetupWakeFunction(inngest, work, pool),
      }).execute({
        events: [{ name: 'sdk-setup/work.available', data: {} }],
      });

    const absent = await wake();
    expect(absent.error).toBeUndefined();
    expect(absent.result).toEqual({ pool: 'absent', submitted: 0 });
    expect(submitted).toBe(0);

    const present = await wake({ batch, capacity: 3 });
    expect(present.error).toBeUndefined();
    expect(present.result).toMatchObject({ pool: 'present', submitted: 2 });
    expect(submitted).toBe(2);
  });
});

describe("the wake's count", () => {
  // Fails if someone counts queued attempts past a workspace's free slots
  // (counting only the running attempts of the queued attempts' own plan),
  // counts local attempts, a plan whose connection ended or is paused, a
  // deleted workspace, a disabled organization or one outside the
  // allowlist in `waiting`, leaves a
  // draining organization's running attempts out of `running`, or counts
  // anything with the switch off: Batch jobs would start that claim
  // nothing, or available organizations would be held back (HLD §11).
  it('counts as waiting only what a claim could take, and as running every running attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // Three running and four queued: two free slots.
      const busy = await seedWorkspace(runtime.db);
      for (let index = 0; index < 3; index += 1)
        await insertAttempt(
          runtime.db,
          busy,
          await repositoryOf(runtime, busy),
          {
            status: 'running',
          },
        );
      for (let index = 0; index < 4; index += 1)
        await insertAttempt(
          runtime.db,
          busy,
          await repositoryOf(runtime, busy),
          {
            status: 'queued',
          },
        );
      await insertAttempt(runtime.db, busy, await repositoryOf(runtime, busy), {
        status: 'queued',
        mode: 'local',
      });
      // A plan of a connection that ended, in a workspace of its own.
      const ended = await seedWorkspace(runtime.db, {
        connection: 'disconnected',
      });
      await insertAttempt(
        runtime.db,
        ended,
        await repositoryOf(runtime, ended),
        {
          status: 'queued',
        },
      );
      // Full: five running, one waiting for a slot.
      const full = await seedWorkspace(runtime.db);
      for (let index = 0; index < 5; index += 1)
        await insertAttempt(
          runtime.db,
          full,
          await repositoryOf(runtime, full),
          {
            status: 'running',
          },
        );
      await insertAttempt(runtime.db, full, await repositoryOf(runtime, full), {
        status: 'queued',
      });
      // Outside the allowlist: one running, draining, and one queued.
      const outside = await seedWorkspace(runtime.db);
      await insertAttempt(
        runtime.db,
        outside,
        await repositoryOf(runtime, outside),
        { status: 'running' },
      );
      await insertAttempt(
        runtime.db,
        outside,
        await repositoryOf(runtime, outside),
        { status: 'queued' },
      );
      // A local attempt in a workspace with every slot free.
      const idle = await seedWorkspace(runtime.db);
      await insertAttempt(runtime.db, idle, await repositoryOf(runtime, idle), {
        status: 'queued',
        mode: 'local',
      });
      // A disabled organization's queued attempt.
      const disabled = await seedWorkspace(runtime.db);
      await insertAttempt(
        runtime.db,
        disabled,
        await repositoryOf(runtime, disabled),
        { status: 'queued' },
      );
      await runtime.db
        .updateTable('organizations')
        .set({ status: 'disabled' })
        .where('id', '=', disabled.orgId)
        .execute();
      // A deleted workspace's queued attempt.
      const deleted = await seedWorkspace(runtime.db);
      await insertAttempt(
        runtime.db,
        deleted,
        await repositoryOf(runtime, deleted),
        { status: 'queued' },
      );
      await runtime.db
        .updateTable('workspaces')
        .set({ deleted_at: NOW, deleted_by: deleted.userId })
        .where('id', '=', deleted.workspaceId)
        .execute();
      // A paused connection's queued attempt.
      const paused = await seedWorkspace(runtime.db, { connection: 'paused' });
      await insertAttempt(
        runtime.db,
        paused,
        await repositoryOf(runtime, paused),
        { status: 'queued' },
      );
      // One workspace, two plans: an ended connection's plan whose four
      // attempts still run, and the live connection's with three queued.
      // The four take four of the workspace's five slots.
      const before = await seedWorkspace(runtime.db, {
        connection: 'disconnected',
      });
      for (let index = 0; index < 4; index += 1)
        await insertAttempt(
          runtime.db,
          before,
          await repositoryOf(runtime, before),
          { status: 'running' },
        );
      const after = await seedWorkspace(runtime.db, { graph: before.graph });
      for (let index = 0; index < 3; index += 1)
        await insertAttempt(
          runtime.db,
          after,
          await repositoryOf(runtime, after),
          { status: 'queued' },
        );
      const allowed = new Set([
        busy.orgId,
        ended.orgId,
        full.orgId,
        idle.orgId,
        disabled.orgId,
        deleted.orgId,
        paused.orgId,
        before.orgId,
      ]);
      const countWith = (setup: SdkSetupSwitch) =>
        createSdkSetupWorkService({
          database: runtime.db,
          setup,
          caps: SDK_SETUP_CAPS,
        }).count();

      expect(
        await countWith({ enabled: true, organizationIds: allowed }),
      ).toEqual({ waiting: 3, running: 13 });
      expect(await countWith(ON)).toEqual({ waiting: 4, running: 13 });
      expect(
        await countWith({ enabled: false, organizationIds: null }),
      ).toEqual({ waiting: 0, running: 0 });
    });
  });
});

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
  sdkSetup: ON,
  simulations: {
    timeBudgetSeconds: 1800,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
  // The persona route is served where the persona is configured; a setup
  // agent's question never reaches its model.
  simulationPersona: {
    model: '@cf/test/persona',
    requestTimeoutMs: 5_000,
    deadlineMs: 5_000,
    lastTryMs: { words: 0, choice: 0 },
  },
};

/** The application as the credential gateway reaches it. */
async function gatewayOf(runtime: DatabaseRuntime) {
  const reported: unknown[] = [];
  const telemetry: Telemetry = {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
  const inngest = new Inngest({ id: 'argus-sdk-setup-gateway-test' });
  const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient: inngest,
    inngestFunctions: [],
    telemetry,
    sdkSetupGithub: fakeGithub(),
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () =>
          Promise.reject(new Error('no person signs in here')),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  const gateway = (
    url: string,
    payload: object,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: 'POST',
      url,
      headers: {
        'x-argus-gateway-stamp': mintSimulationGatewayStamp({
          secret: RUN_TOKEN_SECRET,
          issuedAt: new Date(),
        }),
        ...headers,
      },
      payload,
    });
  const woken = () =>
    send.mock.calls.filter(
      ([event]) =>
        (event as { name?: string }).name === 'sdk-setup/work.available',
    ).length;
  return { gateway, woken, reported };
}

const callHeader = (callId: string) => ({
  [SIMULATION_MODEL_CALL_HEADER]: callId,
});

const CALL = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  inputTokens: 1_200,
  outputTokens: 300,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: null,
  answeredAt: NOW.toISOString(),
  completed: true,
};

describe("the gateway's reports for an attempt", () => {
  // Fails if someone records a setup call in simulation_execution_usage,
  // under a simulation's attribution, twice for one retried report, or
  // with no call id to count it once by (HLD §11).
  it('records a setup call once in model_spend under its attempt, and nothing as a simulation', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'running' },
      );
      const { gateway, reported } = await gatewayOf(runtime);
      const callId = '123e4567-e89b-42d3-a456-426614174000';
      const report = { ...CALL, executionId: attempt };

      for (let delivery = 0; delivery < 2; delivery += 1) {
        const recorded = await gateway(
          '/internal/simulations/usage',
          report,
          callHeader(callId),
        );
        expect(recorded.statusCode, recorded.body).toBe(200);
      }
      const refused = await gateway('/internal/simulations/usage', report);
      expect(refused.statusCode, refused.body).toBe(400);
      // Refused for want of a call id, and reported: the gateway always
      // sends one, so its absence is ours to look at.
      expect(
        reported.map((error) => ({
          name: (error as Error).name,
          attemptId: (error as { attemptId?: string }).attemptId,
        })),
      ).toEqual([{ name: 'SetupUsageWithoutCallIdError', attemptId: attempt }]);

      const spend = await runtime.db
        .selectFrom('model_spend')
        .select([
          'org_id',
          'workspace_id',
          'feature',
          'source',
          'resource_type',
          'resource_id',
          'call_id',
          'model',
        ])
        .execute();
      expect(spend).toEqual([
        {
          org_id: seeded.orgId,
          workspace_id: seeded.workspaceId,
          feature: 'sdk_setup',
          source: 'agent',
          resource_type: 'sdk_setup_attempt',
          resource_id: attempt,
          call_id: callId,
          model: 'claude-sonnet-5-5',
        },
      ]);
      const usage = await sql<{ n: number }>`
        select count(*)::int as n from simulation_execution_usage
      `.execute(runtime.db);
      expect(usage.rows[0]?.n).toBe(0);
    });
  });

  // Fails if someone keeps a refused attempt running until its lease
  // lapses or never wakes the pool for the slot it frees, leaves an ending
  // of ours as the agent's (`agent_ended`, `no_result`), or rewrites an
  // ending the refusal did not cause (HLD §11, Q15 A).
  it('fails a running attempt the provider refused, and names the refusal as the cause of an agent that stopped', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const running = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'running' },
      );
      const stopped = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'failed', failure: 'agent_ended' },
      );
      const unreported = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'failed', failure: 'no_result' },
      );
      const lapsed = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'failed', failure: 'lease_expired' },
      );
      const { gateway, woken } = await gatewayOf(runtime);

      for (const executionId of [running, stopped, unreported, lapsed]) {
        const recorded = await gateway(
          '/internal/simulations/provider-refusals',
          {
            executionId,
            provider: 'anthropic',
            status: 400,
            reason: 'credit',
            at: NOW.toISOString(),
          },
        );
        expect(recorded.statusCode, recorded.body).toBe(200);
      }

      expect(await readAttempt(runtime.db, running)).toMatchObject({
        status: 'failed',
        failure: 'provider_refused',
        runner_id: null,
      });
      for (const attempt of [stopped, unreported])
        expect((await readAttempt(runtime.db, attempt)).failure).toBe(
          'provider_refused',
        );
      expect((await readAttempt(runtime.db, lapsed)).failure).toBe(
        'lease_expired',
      );
      // Only the running one held a slot, which its end frees.
      expect(woken()).toBe(1);
    });
  });
});

describe('a setup agent asking through the persona route', () => {
  // Fails if someone stops handing the persona route its setup attempt
  // lookup (app.ts), so a setup agent's ask tool gets a 404 instead of
  // being told no one is there.
  it('is told nobody is there', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'running' },
      );
      const { gateway } = await gatewayOf(runtime);

      const answered = await gateway(
        '/internal/simulations/persona',
        { via: 'tool', agentText: 'Which file holds the server?', options: [] },
        { [SIMULATION_GATEWAY_EXECUTION_HEADER]: attempt },
      );

      expect(answered.statusCode, answered.body).toBe(200);
      expect(answered.json()).toEqual({ reply: NO_ONE_TO_ASK });
    });
  });
});

describe('a setup agent asking its developer', () => {
  // Fails if someone answers a setup agent's question as a run's persona
  // would, or as an id that is no attempt, so its ask tool fails instead of
  // being told no one is there (HLD §11).
  it('is told nobody is there, and a turn that ends is the agent finished', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryOf(runtime, seeded),
        { status: 'running' },
      );
      const persona = createSimulationPersonaService({
        database: runtime.db,
        model: '@cf/test/persona',
        lastTryMs: { words: 0, choice: 0 },
        chat: undefined,
        chooser: undefined,
        records: undefined,
        secrets: {
          snapshots: undefined,
          testCredentialKey: Buffer.alloc(32, 7),
          runTokenSecret: RUN_TOKEN_SECRET,
          gatewayBaseUrl: 'http://gateway.test:3002',
        },
        isSetupAttempt: (executionId) =>
          createSdkSetupGatewayCalls({
            database: runtime.db,
            events: recordedEvents().events,
          }).isAttempt(executionId),
      });
      const ask = (executionId: string, via: 'tool' | 'turn') =>
        persona.answer(
          executionId,
          { via, agentText: 'Which file holds the server?', options: [] },
          undefined,
          { answerBy: Date.now() + 60_000, onRefusal: () => undefined },
        );

      expect(await ask(attempt, 'tool')).toEqual({
        kind: 'answered',
        reply: NO_ONE_TO_ASK,
      });
      expect(await ask(attempt, 'turn')).toEqual({
        kind: 'answered',
        reply: null,
      });
      expect(await ask('01a1f000-0000-7000-8000-00000000c0de', 'tool')).toEqual(
        { kind: 'unknown_execution' },
      );
    });
  });
});
