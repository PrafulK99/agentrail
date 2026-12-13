import type { SdkSetupPlanView } from '@agentrail/contracts';
import { type DatabaseRuntime, sql } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../../src/app.js';
import type { SdkSetupSwitch } from '../../../src/modules/sdk-setup/index.js';
import * as attempts from '../../../src/modules/sdk-setup/attempt-repository.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createExternalAuthStub } from '../../support/external-auth.js';
import {
  addPlanRepository,
  addServerService,
  type Graph,
  insertAttempt,
  readAttempt,
  type SeededWorkspace,
  seedWorkspace,
} from './attempt-fixtures.js';
import {
  fakeGithub,
  type FakeGithub,
  READ_ONLY,
  WRITE,
} from './fake-github.js';

/**
 * Starting Cloud attempts, through Fastify, against PostgreSQL, with
 * GitHub's port faked.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ON: SdkSetupSwitch = { enabled: true, organizationIds: null };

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
};

function personOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'session-sdk-setup-start',
    tokenId: 'token-sdk-setup-start',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

async function appOf(
  runtime: DatabaseRuntime,
  graph: Graph,
  github: FakeGithub,
  sdkSetup: SdkSetupSwitch = ON,
) {
  const inngest = new Inngest({ id: 'argus-api-test' });
  const send = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
  const app = await buildApp({
    config: { ...config, sdkSetup },
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient: inngest,
    inngestFunctions: [],
    sdkSetupGithub: github,
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(personOf(graph)),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  const start = (planRepositoryIds: readonly string[]) =>
    app.inject({
      method: 'POST',
      url: `/v1/workspaces/${graph.workspace.id}/sdk-setup/attempts`,
      headers: { authorization: 'Bearer test-access-token' },
      payload: { planRepositoryIds, mode: 'cloud' },
    });
  return { app, send, start };
}

/** A workspace whose plan holds `count` discovered repositories, each one Fastify server. */
async function planWith(
  runtime: DatabaseRuntime,
  count: number,
  github: FakeGithub = fakeGithub(),
) {
  github.permissions = { ...WRITE };
  const seeded = await seedWorkspace(runtime.db);
  const repositories: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const id = await addPlanRepository(runtime.db, seeded, {
      githubRepositoryId: 7000 + index,
      fullName: `example-org/service-${String(index)}`,
    });
    await addServerService(runtime.db, seeded, id);
    repositories.push(id);
  }
  return { seeded, repositories, github };
}

/** Cloud attempts the organization already started today, ended, on a repository of their own. */
async function startedToday(
  runtime: DatabaseRuntime,
  seeded: SeededWorkspace,
  count: number,
  createdAt = NOW,
) {
  const repository = await addPlanRepository(runtime.db, seeded, {
    githubRepositoryId: 7999,
    fullName: 'example-org/earlier',
  });
  for (let number = 1; number <= count; number += 1)
    await insertAttempt(runtime.db, seeded, repository, {
      status: 'failed',
      attemptNumber: number,
      createdAt,
    });
}

const workAvailable = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.filter(
    ([event]) =>
      (event as { name?: string }).name === 'sdk-setup/work.available',
  ).length;

describe('a Cloud start', () => {
  // Fails if someone stops freezing a snapshot per repository, numbers an
  // attempt wrongly, leaves the page without it, or never wakes the setup
  // pool after the commit (HLD §4.4, §11).
  it('starts each chosen repository queued with its frozen snapshot, and wakes the setup pool', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repositories, github } = await planWith(runtime, 2);
      const [first = '', second = ''] = repositories;
      await insertAttempt(runtime.db, seeded, second, {
        status: 'failed',
        createdAt: new Date('2026-11-28T09:00:00.000Z'),
      });
      const { start, send } = await appOf(runtime, seeded.graph, github);

      const started = await start([first, second]);

      expect(started.statusCode, started.body).toBe(202);
      const view = started.json<SdkSetupPlanView>();
      expect(view.cloudAttemptsLeftToday).toBe(18);
      const rows = await runtime.db
        .selectFrom('sdk_setup_attempts')
        .selectAll()
        .where('status', '=', 'queued')
        .orderBy('plan_repository_id')
        .execute();
      expect(
        rows.map((row) => ({
          repository: row.plan_repository_id,
          number: row.attempt_number,
          mode: row.mode,
          model: row.model,
          budget: row.time_budget_seconds,
          snapshot: (row.plan_snapshot as { planRepositoryId: string })
            .planRepositoryId,
        })),
      ).toEqual(
        [
          { repository: first, number: 1 },
          { repository: second, number: 2 },
        ]
          .sort((a, b) => a.repository.localeCompare(b.repository))
          .map((one) => ({
            ...one,
            mode: 'cloud',
            model: 'claude-sonnet-5-5',
            budget: 900,
            snapshot: one.repository,
          })),
      );
      expect(
        view.repositories.map((repository) => repository.latestAttempt?.status),
      ).toEqual(['queued', 'queued']);
      expect(workAvailable(send)).toBe(1);
      // Who started each attempt is an audit fact, one row per attempt.
      const audited = await runtime.db
        .selectFrom('audit_events')
        .select(['org_id', 'resource_id'])
        .where('action', '=', 'sdk_setup.attempt_started')
        .orderBy('resource_id')
        .execute();
      expect(audited).toEqual(
        rows
          .map((row) => ({ org_id: seeded.orgId, resource_id: row.id }))
          .sort((a, b) => a.resource_id.localeCompare(b.resource_id)),
      );
    });
  });

  // Fails if someone lets a start through that setup is not available to,
  // on a read-only installation (or answers it with GitHub's 403 instead of
  // the Local Runner's code), for a repository that is live, merged, not
  // discovered, has nothing to set up, or is not in the workspace's plan
  // (HLD §4.4, §7, §13, §14).
  it.each([
    ['setup is off for the organization', 404, 'SDK_SETUP_UNAVAILABLE'],
    ['the installation may only read', 409, 'SDK_SETUP_WRITE_ACCESS_MISSING'],
    ['the repository has a live attempt', 409, 'CONFLICT'],
    ['a pull request of the repository was merged', 409, 'CONFLICT'],
    ['the repository is not discovered', 409, 'CONFLICT'],
    ["the repository's last discovery found it gone", 409, 'CONFLICT'],
    ['no selected service gets a pull request', 409, 'CONFLICT'],
    ['the plan is too large for one run', 409, 'CONFLICT'],
    ["the repository is another workspace's", 404, 'NOT_FOUND'],
  ] as const)(
    'refuses a start when %s, starting nothing',
    async (when, status, code) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { seeded, repositories, github } = await planWith(runtime, 1);
        let [repository = ''] = repositories;
        let setup = ON;
        switch (when) {
          case 'setup is off for the organization':
            setup = {
              enabled: true,
              organizationIds: new Set([
                '01a1f000-0000-7000-8000-00000000dead',
              ]),
            };
            break;
          case 'the installation may only read':
            github.permissions = { ...READ_ONLY };
            break;
          case 'the repository has a live attempt':
            await insertAttempt(runtime.db, seeded, repository, {
              status: 'running',
            });
            break;
          case 'a pull request of the repository was merged': {
            // Through an earlier plan's row for the same GitHub repository.
            const earlier = await runtime.db
              .insertInto('sdk_setup_plans')
              .values({
                org_id: seeded.orgId,
                workspace_id: seeded.workspaceId,
                connection_id: (
                  await runtime.db
                    .insertInto('integration_connections')
                    .values({
                      org_id: seeded.orgId,
                      workspace_id: seeded.workspaceId,
                      provider: 'github',
                      external_id: 'installation-earlier',
                      external_name: 'example-org',
                      created_by: seeded.userId,
                      status: 'disconnected',
                      ended_by_reason: 'removed_at_vendor',
                    })
                    .returning('id')
                    .executeTakeFirstOrThrow()
                ).id,
                created_by: seeded.userId,
              })
              .returning('id')
              .executeTakeFirstOrThrow();
            const old = await addPlanRepository(
              runtime.db,
              { ...seeded, planId: earlier.id },
              { githubRepositoryId: 7000, fullName: 'example-org/service-0' },
            );
            await insertAttempt(
              runtime.db,
              { ...seeded, planId: earlier.id },
              old,
              {
                status: 'pr_opened',
                pullRequest: { number: 12, state: 'merged' },
              },
            );
            break;
          }
          case "the repository's last discovery found it gone":
            // Its services from an earlier scan are kept (HLD §5).
            await runtime.db
              .updateTable('sdk_setup_plan_repositories')
              .set({ status: 'failed', discovery_failure: 'repository_gone' })
              .where('id', '=', repository)
              .execute();
            break;
          case 'the repository is not discovered':
            await runtime.db
              .updateTable('sdk_setup_plan_repositories')
              // A waiting discovery carries its ask (migration 651).
              .set({
                status: 'pending',
                discovered_commit: null,
                discovery_request_id: '01a1f000-0000-7000-8000-0000000000e1',
              })
              .where('id', '=', repository)
              .execute();
            break;
          case 'no selected service gets a pull request':
            await runtime.db
              .updateTable('sdk_setup_services')
              .set({ selected: false })
              .where('plan_repository_id', '=', repository)
              .execute();
            break;
          case 'the plan is too large for one run':
            // 16 sites and 17 APIs on one registrable domain: 272 trace
            // header contracts, past what one snapshot holds.
            await runtime.db
              .insertInto('sdk_setup_services')
              .values(
                [
                  ...Array.from({ length: 16 }, (_, index) => ({
                    kind: 'browser' as const,
                    framework: 'Next.js',
                    folder: `apps/site-${String(index)}`,
                    host: `site-${String(index)}.example.com`,
                  })),
                  ...Array.from({ length: 17 }, (_, index) => ({
                    kind: 'server' as const,
                    framework: 'Fastify',
                    folder: `services/api-${String(index)}`,
                    host: `api-${String(index)}.example.com`,
                  })),
                ].map((one) => ({
                  org_id: seeded.orgId,
                  workspace_id: seeded.workspaceId,
                  plan_repository_id: repository,
                  app_path: one.folder,
                  kind: one.kind,
                  runtime: 'javascript' as const,
                  framework: one.framework,
                  manifest_path: `${one.folder}/package.json`,
                  service_name: one.folder.replace('/', '-'),
                  hosts: [one.host],
                  hosts_from: 'admin' as const,
                })),
              )
              .execute();
            break;
          case "the repository is another workspace's": {
            const other = await planWith(runtime, 1);
            [repository = ''] = other.repositories;
            break;
          }
        }
        const before = await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select(sql<number>`count(*)::int`.as('n'))
          .executeTakeFirstOrThrow();
        const { start, send } = await appOf(
          runtime,
          seeded.graph,
          github,
          setup,
        );

        const refused = await start([repository]);

        expect(refused.statusCode, refused.body).toBe(status);
        expect(refused.json()).toMatchObject({ code });
        const after = await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select(sql<number>`count(*)::int`.as('n'))
          .executeTakeFirstOrThrow();
        expect(after.n).toBe(before.n);
        expect(workAvailable(send)).toBe(0);
      });
    },
  );

  // Fails if someone leaves an unreported local attempt live, so the
  // repository's one-live-attempt index refuses every Cloud start of it
  // (HLD §4.4).
  it('supersedes an unreported local attempt of the repository', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repositories, github } = await planWith(runtime, 1);
      const [repository = ''] = repositories;
      const local = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { start } = await appOf(runtime, seeded.graph, github);

      const started = await start([repository]);

      expect(started.statusCode, started.body).toBe(202);
      expect(await readAttempt(runtime.db, local)).toMatchObject({
        status: 'superseded',
        status_changed_by: seeded.userId,
      });
      expect(
        started.json<SdkSetupPlanView>().repositories[0]?.latestAttempt,
      ).toMatchObject({ attemptNumber: 2, mode: 'cloud', status: 'queued' });
    });
  });
});

describe("the day's cap", () => {
  // Fails if someone starts part of a start that would pass 20 Cloud
  // attempts in the organization's UTC day, counts yesterday's, or refuses
  // one that fits (product doc Q8, Q9; HLD §11).
  it('refuses a start that would pass 20 attempts today, starting none of it, and counts only today', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repositories, github } = await planWith(runtime, 2);
      await startedToday(runtime, seeded, 19);
      await insertAttempt(
        runtime.db,
        seeded,
        await addPlanRepository(runtime.db, seeded, {
          githubRepositoryId: 7998,
          fullName: 'example-org/yesterday',
        }),
        {
          status: 'failed',
          createdAt: new Date('2026-11-28T23:59:59.000Z'),
        },
      );
      const { start } = await appOf(runtime, seeded.graph, github);

      const refused = await start(repositories);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({
        code: 'SDK_SETUP_DAILY_LIMIT_REACHED',
      });
      expect(
        await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select('id')
          .where('status', '=', 'queued')
          .execute(),
      ).toEqual([]);

      const fits = await start([repositories[0] ?? '']);
      expect(fits.statusCode, fits.body).toBe(202);
      expect(fits.json<SdkSetupPlanView>().cloudAttemptsLeftToday).toBe(0);
    });
  });

  // Fails if someone drops the organization's start lock: two starts
  // count the same 18 and both insert, so the organization starts 22
  // today (database design §2.6).
  it('cannot be passed by two starts at once', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const { seeded, repositories, github } = await planWith(runtime, 4);
        const [r1 = '', r2 = '', r3 = '', r4 = ''] = repositories;
        await startedToday(runtime, seeded, 18);
        const { start } = await appOf(runtime, seeded.graph, github);

        // An uncommitted live attempt of r1: the first start, which counts
        // under its lock, waits on it at its own insert.
        let rollBack = () => undefined as void;
        const rolledBack = new Promise<void>((resolve) => {
          rollBack = resolve;
        });
        let inserted = () => undefined as void;
        const insertedOnce = new Promise<void>((resolve) => {
          inserted = resolve;
        });
        const blocker = runtime.db
          .transaction()
          .execute(async (trx) => {
            await insertAttempt(trx, seeded, r1, { status: 'queued' });
            inserted();
            await rolledBack;
            throw new BlockerRolledBack();
          })
          .catch((error: unknown) => {
            // The blocker's insert is undone on purpose.
            if (!(error instanceof BlockerRolledBack)) throw error;
          });
        await insertedOnce;
        const first = start([r1, r2]);
        await until(async () => (await lockWaiters(runtime)) >= 1);
        const second = start([r3, r4]);
        await Promise.race([
          second,
          until(async () => (await lockWaiters(runtime)) >= 2),
        ]);
        rollBack();
        await blocker;
        const answers = await Promise.all([first, second]);

        expect(answers.map((one) => one.statusCode).sort()).toEqual([202, 409]);
        const today = await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select(sql<number>`count(*)::int`.as('n'))
          .where('org_id', '=', seeded.orgId)
          .where('mode', '=', 'cloud')
          .executeTakeFirstOrThrow();
        expect(today.n).toBe(20);
      },
      { maxConnections: 4 },
    );
  });
});

class BlockerRolledBack extends Error {}

async function lockWaiters(runtime: DatabaseRuntime): Promise<number> {
  const result = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'
  `.execute(runtime.db);
  return result.rows[0]?.n ?? 0;
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await condition()) return;

    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the condition never held');
}

describe('tenant isolation', () => {
  // Fails if someone drops org_id or workspace_id from a tenant-scoped
  // attempt query, so an Admin of another workspace reads, starts, numbers
  // or ends this workspace's attempts: each is asked with a scope that
  // differs by one id and must find, count or change nothing.
  it("keeps a workspace's attempts to itself", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repositories } = await planWith(runtime, 1);
      const [repository = ''] = repositories;
      const running = await insertAttempt(runtime.db, seeded, repository, {
        status: 'running',
        runnerId: 'runner-a',
      });
      const merged = await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: 7100,
        fullName: 'example-org/merged',
      });
      await insertAttempt(runtime.db, seeded, merged, {
        status: 'pr_opened',
        pullRequest: { number: 3, state: 'merged' },
      });
      const local = await insertAttempt(
        runtime.db,
        seeded,
        await addPlanRepository(runtime.db, seeded, {
          githubRepositoryId: 7101,
          fullName: 'example-org/local',
        }),
        { status: 'queued', mode: 'local' },
      );
      const sibling = await workspaceBuilder({
        orgId: seeded.orgId,
        createdBy: seeded.userId,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      const at = NOW;
      const change = {
        status: 'superseded' as const,
        status_changed_at: at,
        status_changed_by: null,
        updated_at: at,
      };

      for (const scope of [
        { orgId: seeded.orgId, workspaceId: sibling.id },
        { orgId: other.organization.id, workspaceId: seeded.workspaceId },
      ]) {
        const db = runtime.db;
        expect(
          await attempts.lockStartedRepositories(db, scope, {
            planId: seeded.planId,
            ids: [repository],
          }),
        ).toEqual([]);
        expect(
          await attempts.listMergedRepositories(db, scope, ['7100']),
        ).toEqual(new Set());
        expect(
          await attempts.listLiveAttempts(db, scope, [repository]),
        ).toEqual([]);
        expect(
          await attempts.supersedeLocalAttempts(db, scope, {
            attemptIds: [local],
            change,
          }),
        ).toBe(0);
        expect(
          await attempts.findLastAttemptNumbers(db, scope, [repository]),
        ).toEqual([]);
        expect(
          await attempts.listLatestAttempts(db, scope, [repository]),
        ).toEqual([]);
        expect(await attempts.countRunningInWorkspace(db, scope)).toBe(0);
        expect(
          await attempts.extendLease(db, scope, {
            attemptId: running,
            runnerId: 'runner-a',
            leaseExpiresAt: at,
            now: at,
          }),
        ).toBe(false);
        expect(
          await attempts.failAttempt(db, scope, {
            attemptId: running,
            from: ['running'],
            failure: 'agent_ended',
            sentence: 'It ended.',
            now: at,
          }),
        ).toBe(false);
        expect(
          await attempts.markAttemptPublishing(db, scope, {
            attemptId: running,
            runnerId: 'runner-a',
            baseCommit: 'e'.repeat(40),
            report: { services: [] },
            now: at,
          }),
        ).toBe(false);
      }
      const own = await attempts.findWorkspaceHashKey(runtime.db, seeded);
      expect(
        await attempts.findWorkspaceHashKey(runtime.db, {
          orgId: seeded.orgId,
          workspaceId: sibling.id,
        }),
      ).not.toBe(own);
      await expect(
        attempts.findWorkspaceHashKey(runtime.db, {
          orgId: other.organization.id,
          workspaceId: seeded.workspaceId,
        }),
      ).rejects.toThrow();
      expect(
        await attempts.countCloudAttemptsSince(
          runtime.db,
          other.organization.id,
          new Date('2026-01-01T00:00:00.000Z'),
        ),
      ).toBe(0);
      expect((await readAttempt(runtime.db, running)).status).toBe('running');
      expect((await readAttempt(runtime.db, local)).status).toBe('queued');
    });
  });
});
