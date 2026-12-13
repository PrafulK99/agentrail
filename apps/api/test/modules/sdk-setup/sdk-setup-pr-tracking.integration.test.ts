import type { SdkSetupPlanRead } from '@agentrail/contracts';
import { type DatabaseRuntime, sql } from '@agentrail/db';
import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGithubSourceReader } from '../../../src/adapters/integration-vendors/github.js';
import { createGithubSdkSetup } from '../../../src/adapters/integration-vendors/github-sdk-setup.js';
import { buildApp } from '../../../src/app.js';
import { createSdkSetupPullRequestWebhookFunction } from '../../../src/inngest/functions/sdk-setup/pr-webhook.js';
import { GITHUB_PR_STATE } from '../../../src/modules/integrations/index.js';
import { createSdkSetupPullRequestTracking } from '../../../src/modules/sdk-setup/index.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../../src/ports/external-auth-access-token.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createExternalAuthStub } from '../../support/external-auth.js';
import {
  addPlanRepository,
  addServerService,
  type Graph,
  insertAttempt,
  readAttempt,
  type SeededWorkspace,
  seedSiblingWorkspace,
  seedWorkspace,
} from './attempt-fixtures.js';
import {
  serveGithub,
  TEST_APP_KEY,
  type GithubServer,
} from './github-server.js';

/**
 * Where a setup pull request stands: GitHub's `github/pr.state` notices through
 * `sdk-setup-pr-webhook`, and the read of each pull request shown open when
 * the page loads and at a start, against PostgreSQL and GitHub over HTTP
 * on a local port. Every value is synthetic.
 */

const servers: GithubServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** Notices are older than this, so an attempt's pull request takes each. */
const OPENED_AT = new Date('2026-11-28T09:00:00.000Z');

function webhookOn(runtime: DatabaseRuntime) {
  const inngest = new Inngest({
    id: 'sdk-setup-pr-webhook-test',
    logger: pino({ enabled: false }),
  });
  const fn = createSdkSetupPullRequestWebhookFunction(
    inngest,
    createSdkSetupPullRequestTracking({
      database: runtime.db,
      github: undefined,
      report: () => undefined,
    }),
  );
  return (
    seeded: SeededWorkspace,
    notice: {
      repository: { id: number; fullName: string };
      number: number;
      state: 'open' | 'closed' | 'merged';
      updatedAt: string;
    },
  ) =>
    new InngestTestEngine({ function: fn }).execute({
      events: [
        {
          name: GITHUB_PR_STATE,
          data: {
            schemaVersion: 1,
            orgId: seeded.orgId,
            workspaceId: seeded.workspaceId,
            installationId: seeded.installationId,
            repository: notice.repository,
            pullRequest: {
              number: notice.number,
              url: `https://github.example.com/${notice.repository.fullName}/pull/${String(notice.number)}`,
              state: notice.state,
              updatedAt: notice.updatedAt,
            },
          },
        },
      ],
    });
}

describe("GitHub's pull request notices", () => {
  // Fails if someone matches a notice by branch or address instead of
  // GitHub's repository id and the number, so another repository's pull
  // request with the same number, or one on the same branch, changes too;
  // or lets a notice of a pull request no attempt tracks rename the
  // repository.
  it("change only the attempts tracking that repository's pull request", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const api = await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: 4001,
        fullName: 'example-org/api',
      });
      const web = await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: 4002,
        fullName: 'example-org/web',
      });
      // Both on the same branch name, both pull request #1.
      const tracked = await insertAttempt(runtime.db, seeded, api, {
        status: 'pr_opened',
        pullRequest: { number: 1, state: 'open' },
        createdAt: OPENED_AT,
      });
      const other = await insertAttempt(runtime.db, seeded, web, {
        status: 'pr_opened',
        pullRequest: { number: 1, state: 'open' },
        createdAt: OPENED_AT,
      });
      const notice = webhookOn(runtime);
      const nameOf = async () =>
        (
          await runtime.db
            .selectFrom('sdk_setup_plan_repositories')
            .select('full_name')
            .where('id', '=', api)
            .executeTakeFirstOrThrow()
        ).full_name;

      const untracked = await notice(seeded, {
        repository: { id: 4001, fullName: 'example-org/api-untracked' },
        number: 2,
        state: 'closed',
        updatedAt: '2026-11-29T10:00:00Z',
      });
      expect(untracked.result).toEqual({ updated: 0 });
      expect(await nameOf()).toBe('example-org/api');
      const { result } = await notice(seeded, {
        repository: { id: 4001, fullName: 'example-org/api-renamed' },
        number: 1,
        state: 'merged',
        updatedAt: '2026-11-29T10:00:00Z',
      });

      expect(result).toEqual({ updated: 1 });
      expect(await readAttempt(runtime.db, tracked)).toMatchObject({
        pr_state: 'merged',
        pr_url: 'https://github.example.com/example-org/api-renamed/pull/1',
      });
      expect(await readAttempt(runtime.db, other)).toMatchObject({
        pr_state: 'open',
      });
      expect(await nameOf()).toBe('example-org/api-renamed');
    });
  });

  // Fails if someone applies a notice over a newer one: deliveries out of
  // order would then reopen a merged pull request on the page.
  it('ignore a notice older than the one applied', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const seeded = await seedWorkspace(runtime.db);
      const api = await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: 4001,
        fullName: 'example-org/api',
      });
      const attempt = await insertAttempt(runtime.db, seeded, api, {
        status: 'pr_opened',
        pullRequest: { number: 1, state: 'open' },
        createdAt: OPENED_AT,
      });
      const notice = webhookOn(runtime);
      const repository = { id: 4001, fullName: 'example-org/api' };

      await notice(seeded, {
        repository,
        number: 1,
        state: 'merged',
        updatedAt: '2026-11-29T10:05:00Z',
      });
      await notice(seeded, {
        repository,
        number: 1,
        state: 'open',
        updatedAt: '2026-11-29T10:00:00Z',
      });

      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        pr_state: 'merged',
        pr_state_at: new Date('2026-11-29T10:05:00Z'),
      });
    });
  });
});

describe("GitHub's notices, applied with care", () => {
  /** API's PR #1, opened before every notice here. */
  async function trackedPullRequest(
    runtime: DatabaseRuntime,
    seeded?: SeededWorkspace,
  ) {
    const workspace = seeded ?? (await seedWorkspace(runtime.db));
    const api = await addPlanRepository(runtime.db, workspace, {
      githubRepositoryId: 4001,
      fullName: 'example-org/api',
    });
    const attemptId = await insertAttempt(runtime.db, workspace, api, {
      status: 'pr_opened',
      pullRequest: { number: 1, state: 'open' },
      createdAt: OPENED_AT,
    });
    return { seeded: workspace, attemptId };
  }
  const repository = { id: 4001, fullName: 'example-org/api' };

  // Fails if someone lets a close or reopen move a merged pull request back:
  // GitHub stamps a merge and its close in the same second, and a delivery
  // in that second must not undo the merge (W6-N5).
  it('keep a merged pull request merged when a close arrives in the same second', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, attemptId } = await trackedPullRequest(runtime);
      const notice = webhookOn(runtime);
      const at = '2026-11-29T10:00:00Z';

      await notice(seeded, {
        repository,
        number: 1,
        state: 'merged',
        updatedAt: at,
      });
      await notice(seeded, {
        repository,
        number: 1,
        state: 'closed',
        updatedAt: at,
      });

      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        pr_state: 'merged',
      });
    });
  });

  // Fails if someone writes a state already applied again: every poll of
  // the page would rewrite each open pull request's row (W6-N5).
  it('write nothing for a notice that changes nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, attemptId } = await trackedPullRequest(runtime);
      const before = await readAttempt(runtime.db, attemptId);
      const notice = webhookOn(runtime);

      const { result } = await notice(seeded, {
        repository,
        number: 1,
        state: 'open',
        updatedAt: OPENED_AT.toISOString(),
      });

      expect(result).toEqual({ updated: 0 });
      expect((await readAttempt(runtime.db, attemptId)).updated_at).toEqual(
        before.updated_at,
      );
    });
  });

  // Fails if someone drops the workspace from a notice's match: another
  // workspace of the same organization tracking the same GitHub repository
  // and number would change.
  it("change no other workspace's attempts", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const ours = await trackedPullRequest(runtime);
      const theirs = await trackedPullRequest(
        runtime,
        await seedSiblingWorkspace(runtime.db, ours.seeded),
      );
      const notice = webhookOn(runtime);

      await notice(ours.seeded, {
        repository,
        number: 1,
        state: 'merged',
        updatedAt: '2026-11-29T10:00:00Z',
      });

      expect(await readAttempt(runtime.db, ours.attemptId)).toMatchObject({
        pr_state: 'merged',
      });
      expect(await readAttempt(runtime.db, theirs.attemptId)).toMatchObject({
        pr_state: 'open',
      });
    });
  });
});

const NOW = new Date('2026-11-29T12:00:00.000Z');

function personOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'session-sdk-setup-tracking',
    tokenId: 'token-sdk-setup-tracking',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

/** The API, its setup calls made to the local GitHub. */
async function appOn(
  runtime: DatabaseRuntime,
  graph: Graph,
  server: GithubServer,
) {
  const settings = {
    clientId: 'github-client-id',
    privateKey: TEST_APP_KEY,
    requestTimeoutMs: 5_000,
    apiBaseUrl: server.baseUrl,
  };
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
    sdkSetup: { enabled: true, organizationIds: null },
  };
  const inngest = new Inngest({ id: 'argus-api-test' });
  vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] });
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient: inngest,
    inngestFunctions: [],
    sdkSetupGithub: {
      setup: createGithubSdkSetup(settings),
      sources: createGithubSourceReader(settings),
    },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(personOf(graph)),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  const headers = { authorization: 'Bearer test-access-token' };
  return {
    app,
    readPlan: () =>
      app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/sdk-setup/plan`,
        headers,
      }),
    start: (planRepositoryIds: readonly string[]) =>
      app.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/sdk-setup/attempts`,
        headers,
        payload: { planRepositoryIds, mode: 'cloud' },
      }),
  };
}

/**
 * The API repository with Agentrail's pull request #1 open on the page, and
 * merged on GitHub with no notice: the one GitHub never sent again.
 */
async function mergedWithoutNotice(
  runtime: DatabaseRuntime,
  options: {
    readonly merged?: boolean;
    readonly connection?: 'connected' | 'paused';
  } = {},
) {
  const server = await serveGithub();
  servers.push(server);
  server.addRepository({ id: 4001, fullName: 'example-org/api' });
  const repository = server.repositories.get(4001);
  const merged = options.merged ?? true;
  repository?.pulls.push({
    number: 1,
    head: 'agentrail/sdk-setup-abcdef12',
    base: 'main',
    state: merged ? 'closed' : 'open',
    merged,
    draft: false,
    title: 'Set up Agentrail journeys',
    body: '',
    updatedAt: '2026-11-29T10:00:00Z',
  });
  const seeded = await seedWorkspace(runtime.db, {
    connection: options.connection ?? 'connected',
  });
  const planRepositoryId = await addPlanRepository(runtime.db, seeded, {
    githubRepositoryId: 4001,
    fullName: 'example-org/api',
  });
  await addServerService(runtime.db, seeded, planRepositoryId);
  const attemptId = await insertAttempt(runtime.db, seeded, planRepositoryId, {
    status: 'pr_opened',
    pullRequest: { number: 1, state: 'open' },
    createdAt: OPENED_AT,
  });
  return { server, seeded, planRepositoryId, attemptId };
}

describe('pull requests shown as open (HLD Q9)', () => {
  // Fails if someone stops reading the page's open pull requests from
  // GitHub when it loads: a notice GitHub never sent again would leave a
  // merged pull request shown open for good.
  it('are read from GitHub when the page loads', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, attemptId } = await mergedWithoutNotice(runtime);
      const { app, readPlan } = await appOn(runtime, seeded.graph, server);

      const read = await readPlan();

      expect(read.statusCode, read.body).toBe(200);
      expect(
        read.json<SdkSetupPlanRead>().plan?.repositories[0]?.latestAttempt
          ?.pullRequest,
      ).toMatchObject({ number: 1, state: 'merged' });
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        pr_state: 'merged',
      });
      await app.close();
    });
  });

  // Fails if someone stops reading them at a start: the repository whose
  // pull request merged with no notice would be set up again.
  it('are read from GitHub at a start, which refuses a repository merged meanwhile', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, planRepositoryId } =
        await mergedWithoutNotice(runtime);
      const { app, start } = await appOn(runtime, seeded.graph, server);

      const started = await start([planRepositoryId]);

      expect(started.statusCode, started.body).toBe(409);
      expect(started.json()).toMatchObject({
        message: expect.stringContaining('was merged') as unknown,
      });
      await app.close();
    });
  });
});

/** How many times the page or a start asked GitHub for pull request #1. */
const readsOf = (server: GithubServer) =>
  server.received.filter(
    (request) =>
      request.method === 'GET' &&
      request.path === '/repos/example-org/api/pulls/1',
  ).length;

describe('which pull requests the page and a start read', () => {
  // Fails if someone reads a removed repository's pull requests on the page,
  // or reads GitHub at all for a paused connection (W6-N4).
  it.each([
    [
      'a removed repository',
      async (runtime: DatabaseRuntime, planRepositoryId: string) => {
        await runtime.db
          .updateTable('sdk_setup_plan_repositories')
          .set((eb) => ({
            deleted_at: new Date(),
            deleted_by: eb.ref('created_by'),
          }))
          .where('id', '=', planRepositoryId)
          .execute();
      },
      'connected' as const,
    ],
    ['a paused connection', () => Promise.resolve(), 'paused' as const],
  ])('reads nothing for %s', async (_, arrange, connection) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, planRepositoryId, attemptId } =
        await mergedWithoutNotice(runtime, { connection });
      await arrange(runtime, planRepositoryId);
      const { app, readPlan } = await appOn(runtime, seeded.graph, server);

      const read = await readPlan();

      expect(read.statusCode, read.body).toBe(200);
      expect(readsOf(server)).toBe(0);
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        pr_state: 'open',
      });
      await app.close();
    });
  });

  // Fails if someone narrows a start's reads to each repository's latest
  // attempt: an older attempt's pull request merged without a notice would
  // let the repository be set up again (W6-N9).
  it("reads every attempt's open pull request at a start", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, planRepositoryId } =
        await mergedWithoutNotice(runtime);
      server.repositories.get(4001)?.pulls.push({
        number: 2,
        head: 'agentrail/sdk-setup-abcdef12-2',
        base: 'main',
        state: 'open',
        merged: false,
        draft: false,
        title: 'Set up Agentrail journeys',
        body: '',
        updatedAt: '2026-11-29T10:00:00Z',
      });
      await insertAttempt(runtime.db, seeded, planRepositoryId, {
        status: 'pr_opened',
        attemptNumber: 2,
        pullRequest: { number: 2, state: 'open' },
        createdAt: OPENED_AT,
      });
      const { app, start } = await appOn(runtime, seeded.graph, server);

      const started = await start([planRepositoryId]);

      expect(started.statusCode, started.body).toBe(409);
      await app.close();
    });
  });

  // Fails if someone lets GitHub failing to answer, refusing, or asking to
  // wait fail the page: the read is a correction, and the notices' state
  // stands (W6-N9).
  it.each([
    [
      'GitHub down',
      (server: GithubServer) => {
        server.failWith = (request) =>
          request.path.endsWith('/pulls/1')
            ? { status: 503, message: 'Unavailable' }
            : undefined;
      },
    ],
    [
      'GitHub refusing',
      (server: GithubServer) => {
        server.failWith = (request) =>
          request.path.endsWith('/pulls/1')
            ? { status: 403, message: 'Resource not accessible by integration' }
            : undefined;
      },
    ],
    [
      'GitHub asking to wait',
      (server: GithubServer) => {
        server.limitNext = (request) => request.path.endsWith('/pulls/1');
      },
    ],
  ])('keep the page answering with %s', async (_, arrange) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, attemptId } = await mergedWithoutNotice(runtime);
      arrange(server);
      const { app, readPlan } = await appOn(runtime, seeded.graph, server);

      const read = await readPlan();

      expect(read.statusCode, read.body).toBe(200);
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        pr_state: 'open',
      });
      await app.close();
    });
  });
});

describe("the page's reads, at most once a minute (HLD Q9)", () => {
  // Fails if the claim first selects eligible rows and then stamps them
  // without rechecking eligibility: both readers select the unstamped row.
  it('claims an open pull request only once for two concurrent page reads', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const { server, seeded, attemptId } = await mergedWithoutNotice(
          runtime,
          { merged: false },
        );
        const { app, readPlan } = await appOn(runtime, seeded.graph, server);
        const reads: ReturnType<typeof readPlan>[] = [];
        try {
          await runtime.db.transaction().execute(async (trx) => {
            await trx
              .selectFrom('sdk_setup_attempts')
              .select('id')
              .where('id', '=', attemptId)
              .forUpdate()
              .executeTakeFirstOrThrow();
            reads.push(readPlan(), readPlan());
            // Both readers must reach their claim write before the lock is released.
            await vi.waitFor(
              async () => {
                const { rows } = await sql<{ waiting: number }>`
                select count(*)::int as waiting from pg_stat_activity
                where datname = current_database()
                  and wait_event_type = 'Lock'
                  and query like 'update "sdk_setup_attempts"%'
              `.execute(runtime.db);
                expect(rows).toEqual([{ waiting: 2 }]);
              },
              { interval: 25, timeout: 5_000 },
            );
          });
          const answers = await Promise.all(reads);
          expect(answers.map((answer) => answer.statusCode)).toEqual([
            200, 200,
          ]);
          expect(readsOf(server)).toBe(1);
        } finally {
          await Promise.allSettled(reads);
          await app.close();
        }
      },
      { maxConnections: 4 },
    );
  });

  // Fails if someone drops the claim, so every poll of the page reads each
  // open pull request from GitHub again, or never lets a claim lapse, so the
  // page never reads it again; or throttles a start, which must refuse a
  // pull request merged a moment ago.
  it('read each open pull request once a minute on the page, and always at a start', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, planRepositoryId, attemptId } =
        await mergedWithoutNotice(runtime, { merged: false });
      const { app, readPlan, start } = await appOn(
        runtime,
        seeded.graph,
        server,
      );

      await readPlan();
      await readPlan();
      expect(readsOf(server)).toBe(1);

      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ pr_checked_at: new Date(Date.now() - 2 * 60_000) })
        .where('id', '=', attemptId)
        .execute();
      await readPlan();
      expect(readsOf(server)).toBe(2);

      await start([planRepositoryId]);
      expect(readsOf(server)).toBe(3);
      await app.close();
    });
  });
});
