import { randomUUID } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../../../src/app.js';
import { createSdkSetupDiscoverFunction } from '../../../../src/inngest/functions/sdk-setup/discover-repo.js';
import {
  createSdkSetupDiscovery,
  SDK_SETUP_DISCOVER,
  type SdkSetupDiscovery,
  type SdkSetupDiscoverData,
} from '../../../../src/modules/sdk-setup/index.js';
import * as repository from '../../../../src/modules/sdk-setup/repository.js';
import { createNoopTelemetry } from '../../../../src/observability/reporter.js';
import type { ApiConfig } from '../../../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';
import { withInngestDevServer } from '../../../support/inngest-dev-server.js';
import {
  fakeGithub,
  githubRepository,
} from '../../../modules/sdk-setup/fake-github.js';

/**
 * `sdk-setup-discover-repo` through a real Inngest Dev Server, because what
 * is under test is how Inngest schedules a second run for a plan repository
 * while the first is live: the in-memory test engine runs one function at a
 * time and applies no flow control. The first run to begin is held inside
 * its GitHub read until the second event has reached Inngest, then let go.
 */

const testConfig: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: ['http://localhost:3000'],
  inngest: { isDev: false },
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

const HEAD = 'a'.repeat(40);

/** A plan repository `pending` under the ask `asked`, its scope with it. */
async function waitingRepository(runtime: DatabaseRuntime, asked: string) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const connection = await runtime.db
    .insertInto('integration_connections')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      provider: 'github',
      external_id: 'installation-a',
      external_name: 'example-org',
      created_by: graph.user.id,
      status: 'connected',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const now = new Date();
  await repository.insertPlan(runtime.db, {
    ...scope,
    connectionId: connection.id,
    createdBy: graph.user.id,
    now,
  });
  const plan = await repository.findPlanOfConnection(
    runtime.db,
    scope,
    connection.id,
  );
  if (plan === undefined) throw new Error('the plan was not inserted');
  const planRepositoryId = await repository.insertPlanRepository(runtime.db, {
    ...scope,
    planId: plan.id,
    githubRepositoryId: '2001',
    fullName: 'example-org/platform',
    defaultBranch: 'main',
    requestId: asked,
    createdBy: graph.user.id,
    now,
  });
  if (planRepositoryId === undefined)
    throw new Error('the plan repository was not inserted');
  return { scope, planRepositoryId, userId: graph.user.id };
}

/**
 * The discovery service against the database, with the first `read` held
 * until `release`, and every `begin`'s answer kept.
 */
function heldDiscovery(runtime: DatabaseRuntime) {
  const github = fakeGithub();
  github.repositories.set(2001, {
    repository: githubRepository(2001, 'example-org/platform'),
    head: HEAD,
    files: {},
  });
  const real = createSdkSetupDiscovery({
    database: runtime.db,
    github: github.setup,
    snapshots: undefined,
    setup: { enabled: true, organizationIds: null },
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begins: string[] = [];
  const reads: string[] = [];
  const discovery: SdkSetupDiscovery = {
    begin: async (data, runId) => {
      const begun = await real.begin(data, runId);
      begins.push(begun.kind === 'begun' ? 'begun' : begun.reason);
      return begun;
    },
    read: async (data, target, report) => {
      reads.push(data.requestId);
      await held;
      return real.read(data, target, report);
    },
    record: (data, read, runId) => real.record(data, read, runId),
    giveUp: (data, failure, runId) => real.giveUp(data, failure, runId),
  };
  return { discovery, begins, reads, release: () => release() };
}

/** Runs `scenario` against the function served to a real Dev Server. */
async function throughInngest(
  runtime: DatabaseRuntime,
  discovery: SdkSetupDiscovery,
  scenario: (
    send: (data: SdkSetupDiscoverData) => Promise<void>,
  ) => Promise<void>,
) {
  await withInngestDevServer(
    async (hostPort) => {
      const client = new Inngest({
        id: 'argus-api',
        isDev: true,
        baseUrl: `http://127.0.0.1:${String(hostPort)}`,
      });
      const app = await buildApp({
        config: testConfig,
        database: { ...runtime, close: () => Promise.resolve() },
        logger: pino({ enabled: false }),
        telemetry: createNoopTelemetry(),
        inngestClient: client,
        inngestFunctions: [
          createSdkSetupDiscoverFunction(
            client,
            discovery,
            createNoopTelemetry(),
          ),
        ],
      });
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string')
        throw new Error('Expected the API to bind a TCP port');
      return { appPort: address.port, close: () => app.close() };
    },
    async (_attempt, devServer) => {
      await scenario(async (data) => {
        const response = await fetch(`${devServer.url}/e/test-key`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: SDK_SETUP_DISCOVER, data }),
        });
        expect(response.ok).toBe(true);
      });
    },
  );
}

function rowOf(runtime: DatabaseRuntime, planRepositoryId: string) {
  return runtime.db
    .selectFrom('sdk_setup_plan_repositories')
    .select(['status', 'discovery_request_id', 'discovery_run_id'])
    .where('id', '=', planRepositoryId)
    .executeTakeFirstOrThrow();
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5_000));

describe('a second run for a plan repository, through Inngest', () => {
  // Fails if someone lets a new event for a plan repository cancel the run
  // in progress (singleton's cancel mode): an older ask's event that
  // reaches Inngest after the newer one's cancels the newer run, the older
  // run finds the row under the newer ask and skips, and the repository
  // stays `running` with no run left to end it.
  it("finishes the newer ask's run when the older ask's event arrives after it", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const older = randomUUID();
      const newer = randomUUID();
      const { scope, planRepositoryId, userId } = await waitingRepository(
        runtime,
        older,
      );
      await repository.requestDiscovery(runtime.db, scope, {
        planRepositoryId,
        requestId: newer,
        change: {
          status: 'pending',
          status_changed_at: new Date(),
          status_changed_by: userId,
          updated_at: new Date(),
        },
      });
      const held = heldDiscovery(runtime);
      const event = (requestId: string): SdkSetupDiscoverData => ({
        schemaVersion: 1,
        ...scope,
        planRepositoryId,
        requestId,
      });
      await throughInngest(runtime, held.discovery, async (send) => {
        await send(event(newer));
        await expect
          .poll(() => held.reads, { timeout: 60_000, interval: 250 })
          .toEqual([newer]);
        await send(event(older));
        await settle();
        held.release();
        await expect
          .poll(() => rowOf(runtime, planRepositoryId), {
            timeout: 60_000,
            interval: 500,
          })
          .toEqual({
            status: 'discovered',
            discovery_request_id: newer,
            discovery_run_id: null,
          });
        await expect
          .poll(() => [...held.begins].sort(), {
            timeout: 30_000,
            interval: 250,
          })
          .toEqual(['begun', 'superseded']);
      });
    });
  }, 180_000);

  // Fails if someone lets a replay of the event a run is serving cancel
  // that run: the replay's run finds the row begun by another run and
  // skips, and the repository stays `running` under a cancelled run.
  it('finishes the run in progress when its event is replayed, and the replay takes nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked = randomUUID();
      const { scope, planRepositoryId } = await waitingRepository(
        runtime,
        asked,
      );
      const held = heldDiscovery(runtime);
      const event: SdkSetupDiscoverData = {
        schemaVersion: 1,
        ...scope,
        planRepositoryId,
        requestId: asked,
      };
      await throughInngest(runtime, held.discovery, async (send) => {
        await send(event);
        await expect
          .poll(() => held.reads, { timeout: 60_000, interval: 250 })
          .toEqual([asked]);
        await send(event);
        await settle();
        held.release();
        await expect
          .poll(() => rowOf(runtime, planRepositoryId), {
            timeout: 60_000,
            interval: 500,
          })
          .toEqual({
            status: 'discovered',
            discovery_request_id: asked,
            discovery_run_id: null,
          });
        await expect
          .poll(() => held.begins, { timeout: 30_000, interval: 250 })
          .toEqual(['begun', 'superseded']);
        expect(held.reads).toEqual([asked]);
      });
    });
  }, 180_000);
});
