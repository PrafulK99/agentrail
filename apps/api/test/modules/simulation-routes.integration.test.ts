import type { DatabaseRuntime } from '@agentrail/db';
import { mintSimulationRunnerStamp } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
  reportedRecord,
} from '../support/simulation-builders.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * The four routes at their real boundary.
 *
 * Every other simulation test drives a service directly, which is right for
 * what those prove — locking, tenancy predicates, the lease. But it leaves
 * everything Fastify owns unexamined: which routes exist, what guards them,
 * and what status an outcome maps to. A defect lived in exactly that gap: a
 * request the schema accepted but the column refused came back as a 503
 * claiming the database was down.
 *
 * The three runner routes require a runner stamp: a recent proof that the
 * caller holds the shared runner secret.
 */

const NOW = new Date('2026-09-21T10:00:00.000Z');

function configFor(): ApiConfig {
  return {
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
      runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
      runnerSecret: RUNNER_SECRET,
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://gateway.test:3002',
      recordRoot: '/tmp/argus/records-unused-by-this-test',
      recordStorageProfile: 'local',
    },
  };
}

/**
 * What a runner sends on every call: a proof it holds the shared secret, made
 * fresh for this request. The secret itself never crosses the wire.
 */
const RUNNER_SECRET = 'another-secret-long-enough-for-an-hmac-0123';
const stamped = (runnerId = 'runner-a/boot-1') => ({
  'x-argus-runner-stamp': mintSimulationRunnerStamp({
    secret: RUNNER_SECRET,
    runnerId,
    issuedAt: new Date(),
  }),
});

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-simulation-test',
    tokenId: 'token-simulation-test',
    issuedAt: new Date('2026-09-21T09:00:00.000Z'),
    expiresAt: new Date('2026-09-21T11:00:00.000Z'),
  };
}

function buildSimulationApp(input: {
  runtime: DatabaseRuntime;
  currentPrincipal: () => AuthenticatedPrincipal;
}) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(input.currentPrincipal()),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  return buildApp({
    config: configFor(),
    database: { ...input.runtime, close: () => Promise.resolve() },
    authTenant,
  });
}

describe('what a person can launch with', () => {
  it('lists the agent/models that can be launched, and not a retired one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-catalogue-user',
        orgExternalAuthId: 'external-catalogue-org',
      });
      const agent = await simulationAgentBuilder({
        name: 'claude-code',
      }).insert(runtime.db);
      const live = await simulationAgentModelBuilder({
        agentId: agent.id,
        model: 'claude-sonnet-5-5',
      }).insert(runtime.db);
      const notDefault = await simulationAgentModelBuilder({
        agentId: agent.id,
        model: 'claude-sonnet-5',
      }).insert(runtime.db);
      await simulationAgentModelBuilder({
        agentId: agent.id,
        model: 'claude-opus-4',
        deletedAt: NOW,
      }).insert(runtime.db);
      const retiredAgent = await simulationAgentBuilder({
        name: 'retired-agent',
        deletedAt: NOW,
      }).insert(runtime.db);
      await simulationAgentModelBuilder({
        agentId: retiredAgent.id,
        model: 'claude-opus-5',
      }).insert(runtime.db);

      const app = await buildSimulationApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });
      const listed = await app.inject({
        method: 'GET',
        url: '/v1/simulation-agent-models',
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      // A picker checks the default pairs for a new prompt from this flag.
      expect(
        listed
          .json<{ items: { id: string; isDefault: boolean }[] }>()
          .items.map(({ id, isDefault }) => ({ id, isDefault })),
      ).toEqual([
        { id: notDefault.id, isDefault: false },
        { id: live.id, isDefault: true },
      ]);

      await app.close();
    });
  }, 120_000);
});

describe('the runner routes', () => {
  it('hand out work, take a heartbeat, and answer a stale holder with 409', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-simulation-runner-user',
        orgExternalAuthId: 'external-simulation-runner-org',
      });
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });

      const app = await buildSimulationApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });

      const claimed = await app.inject({
        method: 'POST',
        url: '/internal/simulations/claim',
        headers: stamped(),
        payload: { runnerId: 'runner-a/boot-1', capacity: 2 },
      });
      expect(claimed.statusCode).toBe(200);
      const assignments = claimed.json<{
        assignments: Array<{ executionId: string; recordPrefix: string }>;
      }>().assignments;
      expect(assignments).toHaveLength(1);
      const [assignment] = assignments;
      if (!assignment) throw new Error('expected an assignment');

      const beat = await app.inject({
        method: 'POST',
        url: '/internal/simulations/heartbeat',
        headers: stamped(),
        payload: {
          runnerId: 'runner-a/boot-1',
          executionId: assignment.executionId,
          stage: 'preparing',
          enteredAt: '2026-09-21T10:00:04.000Z',
        },
      });
      expect(beat.statusCode).toBe(200);
      expect(beat.json<{ kind: string; leaseExpiresAt: string }>()).toEqual({
        kind: 'held',
        leaseExpiresAt: expect.any(String) as string,
      });

      // An execution nobody has heard of is a lost lease, not an error: the
      // runner reads that answer and stops its container.
      const stale = await app.inject({
        method: 'POST',
        url: '/internal/simulations/heartbeat',
        headers: stamped(),
        payload: {
          runnerId: 'runner-a/boot-1',
          executionId: '0193f8c2-0000-4000-8000-00000000dead',
          stage: 'running',
          enteredAt: '2026-09-21T10:00:40.000Z',
        },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ kind: string }>()).toEqual({ kind: 'lost' });

      const reported = await app.inject({
        method: 'POST',
        url: '/internal/simulations/report',
        headers: stamped(),
        payload: {
          runnerId: 'runner-a/boot-1',
          executionId: assignment.executionId,
          ending: 'finished',
          endingCause: 'agent exited 0',
          endedAt: '2026-09-21T10:24:38.000Z',
          stages: [{ stage: 'running', enteredAt: '2026-09-21T10:00:31.000Z' }],
          artifacts: [],
          ...reportedRecord,
        },
      });
      expect(reported.statusCode).toBe(200);
      expect(reported.json<{ kind: string }>()).toEqual({ kind: 'recorded' });

      await app.close();
    });
  }, 120_000);

  /**
   * Run truth confirms a request came from the runner by this address, so it
   * has to reach every execution the claim creates. This test fails if someone
   * drops it anywhere between the route and the row.
   */
  it('writes the address a claim carries to every execution it creates', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-simulation-address-user',
        orgExternalAuthId: 'external-simulation-address-org',
      });
      for (const createdAt of [
        new Date('2026-09-21T09:00:00.000Z'),
        new Date('2026-09-21T09:30:00.000Z'),
      ]) {
        await insertQueuedRun(runtime.db, {
          orgId: graph.organization.id,
          workspaceId: graph.workspace.id,
          createdBy: graph.user.id,
          createdAt,
        });
      }
      const app = await buildSimulationApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });

      const claimed = await app.inject({
        method: 'POST',
        url: '/internal/simulations/claim',
        headers: stamped(),
        payload: {
          runnerId: 'runner-a/boot-1',
          // Room to spare: a waiting image build takes its share first.
          capacity: 8,
          egressAddress: '203.0.113.7',
        },
      });
      expect(claimed.statusCode, claimed.body).toBe(200);

      const executions = await runtime.db
        .selectFrom('simulation_executions')
        .select('egress_address')
        .where('runner_id', '=', 'runner-a/boot-1')
        .execute();
      expect(executions).toEqual([
        { egress_address: '203.0.113.7' },
        { egress_address: '203.0.113.7' },
      ]);

      await app.close();
    });
  }, 120_000);

  /**
   * When storage fails, the runner's note names every file it could not
   * store, so the note is longest exactly when something went wrong. Capped
   * at 8,192 characters, a report like this was refused with a 400, the
   * runner gave up, and the sweep ran the agent again with the cause lost.
   */
  it('takes a report whose note and cause run far past 8,192 characters', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      const app = await buildSimulationApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });

      const claimed = await app.inject({
        method: 'POST',
        url: '/internal/simulations/claim',
        headers: stamped(),
        // Room for the seeded starter's build as well, which is handed out
        // ahead of runs.
        payload: { runnerId: 'runner-a/boot-1', capacity: 2 },
      });
      const [assignment] = claimed.json<{
        assignments: Array<{ executionId: string; recordPrefix: string }>;
      }>().assignments;
      if (!assignment) throw new Error('expected an assignment');

      // A note far longer than any the runner writes today: the API stores
      // whatever note it is sent, whole.
      const note = Array.from(
        { length: 200 },
        () => "Part of this attempt's record could not be kept.",
      ).join(' ');
      // The agent's own last words, as long as it cared to make them.
      const cause = `agent exited 1: ${'Error: the agent gave up\n    at work (task.js:1:1)\n'.repeat(250)}`;
      expect(note.length).toBeGreaterThan(8_192);
      expect(cause.length).toBeGreaterThan(8_192);

      const reported = await app.inject({
        method: 'POST',
        url: '/internal/simulations/report',
        headers: stamped(),
        payload: {
          runnerId: 'runner-a/boot-1',
          executionId: assignment.executionId,
          ending: 'agent_failed',
          endingCause: cause,
          endedAt: '2026-09-21T10:24:38.000Z',
          stages: [],
          artifacts: [],
          ...reportedRecord,
          parts: {
            ...reportedRecord.parts,
            network: { state: 'incomplete', note },
          },
        },
      });
      expect(reported.statusCode).toBe(200);
      expect(reported.json<{ kind: string }>()).toEqual({ kind: 'recorded' });

      // Stored whole: nothing about the record was shortened to fit.
      const execution = await runtime.db
        .selectFrom('simulation_executions')
        .select(['ending_cause', 'record_parts'])
        .where('id', '=', assignment.executionId)
        .executeTakeFirstOrThrow();
      expect(execution).toEqual({
        ending_cause: cause,
        record_parts: expect.objectContaining({
          network: { state: 'incomplete', note },
        }) as unknown,
      });

      await app.close();
    });
  }, 120_000);

  /**
   * These three routes hand out a customer's prompt text and a run token that
   * can spend at a provider. Anything able to reach them could read one and
   * overwrite how a run finished, so the check is on the plugin rather than on
   * a route: a fourth route is covered the moment it is registered.
   */
  it('will not answer a caller that cannot prove it is one of our runners', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await insertQueuedRun(runtime.db, {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
        createdBy: graph.user.id,
      });
      const app = await buildSimulationApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
          }),
      });

      const refusals = [
        // Nothing at all: what any other service in the network sends.
        {},
        // A stamp made with a secret this deployment does not share.
        {
          'x-argus-runner-stamp': mintSimulationRunnerStamp({
            secret: 'a-secret-belonging-to-nobody-here-0123456789',
            runnerId: 'runner-a/boot-1',
            issuedAt: new Date(),
          }),
        },
        // One of ours, captured and replayed an hour later.
        {
          'x-argus-runner-stamp': mintSimulationRunnerStamp({
            secret: RUNNER_SECRET,
            runnerId: 'runner-a/boot-1',
            issuedAt: new Date(Date.now() - 3_600_000),
          }),
        },
      ];

      for (const headers of refusals) {
        const claimed = await app.inject({
          method: 'POST',
          url: '/internal/simulations/claim',
          headers,
          payload: { runnerId: 'runner-a/boot-1', capacity: 2 },
        });
        expect(claimed.statusCode).toBe(401);
        // The envelope carries a code, a safe message and the request id, and
        // says nothing about which part of the stamp was wrong.
        expect(claimed.json<{ code: string; message: string }>()).toEqual({
          code: 'AUTHENTICATION_REQUIRED',
          message:
            'This request is not signed correctly. Send it again with a valid signature.',
          requestId: expect.any(String) as string,
        });
      }

      // Authentication runs before the body is read. On `preHandler` this
      // same request is answered 400 by the schema -- telling a caller that
      // proved nothing both that the route exists and what shape it wanted --
      // after a body the report route allows 16 MB of has been buffered and
      // parsed.
      const malformed = await app.inject({
        method: 'POST',
        url: '/internal/simulations/report',
        payload: { nothing: 'that the schema would accept' },
      });
      expect(malformed.statusCode).toBe(401);
      expect(malformed.json<{ code: string }>().code).toBe(
        'AUTHENTICATION_REQUIRED',
      );

      // The queued run is still queued: a refused claim hands out nothing and
      // starts no attempt.
      const executions = await runtime.db
        .selectFrom('simulation_executions')
        .select('id')
        .execute();
      expect(executions).toHaveLength(0);

      await app.close();
    });
  }, 120_000);
});
