import type {
  SdkSetupLocalPlan,
  SdkSetupLocalReportResponse,
  SdkSetupPlanView,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../../src/app.js';
import type { SdkSetupSwitch } from '../../../src/modules/sdk-setup/index.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../../src/ports/external-auth-access-token.js';
import * as attempts from '../../../src/modules/sdk-setup/attempt-repository.js';
import * as plans from '../../../src/modules/sdk-setup/repository.js';
import { IntegrationReadUnavailableError } from '../../../src/ports/integration-vendor.js';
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
  githubRepository,
  READ_ONLY,
} from './fake-github.js';

/**
 * The Local Runner's start, plan read and report, through Fastify, against
 * PostgreSQL, with GitHub's port faked.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ON: SdkSetupSwitch = { enabled: true, organizationIds: null };
const GITHUB_ID = 7100;
const FULL_NAME = 'example-org/api';
const COLLECTOR_ORIGIN = 'https://collector.example.com';

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  publicUrl: COLLECTOR_ORIGIN,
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
    externalAuthSessionId: 'session-sdk-setup-local',
    tokenId: 'token-sdk-setup-local',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

/** An Admin's agent, signed in with no human session (it has no session id). */
function agentOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: AGENT_REGISTRATION },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    scopes: ['product:access'],
    tokenId: 'agent-token-sdk-setup-local',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

const AGENT_REGISTRATION = 'agent-registration-sdk-setup-local';

async function appOf(
  runtime: DatabaseRuntime,
  graph: Graph,
  github: FakeGithub,
  sdkSetup: SdkSetupSwitch = ON,
  principal: AuthenticatedPrincipal = personOf(graph),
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
        verifyAccessToken: () => Promise.resolve(principal),
      },
      agentCredentialValidator: {
        validateCredential: () =>
          Promise.resolve({
            credentialStatus: 'valid' as const,
            registrationId: AGENT_REGISTRATION,
            externalAuthOrgId: graph.organization.external_auth_id ?? '',
            registrationStatus: 'verified' as const,
          }),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  const headers = { authorization: 'Bearer test-access-token' };
  const base = (seeded: Pick<SeededWorkspace, 'workspaceId' | 'planId'>) =>
    `/v1/workspaces/${seeded.workspaceId}/sdk-setup`;
  const repositoryPath = (
    seeded: Pick<SeededWorkspace, 'workspaceId' | 'planId'>,
    repositoryId: string,
  ) => `${base(seeded)}/plans/${seeded.planId}/repositories/${repositoryId}`;
  return {
    send,
    startLocal: (seeded: SeededWorkspace, ids: readonly string[]) =>
      app.inject({
        method: 'POST',
        url: `${base(seeded)}/attempts`,
        headers,
        payload: { planRepositoryIds: ids, mode: 'local' },
      }),
    localPlan: (
      seeded: Pick<SeededWorkspace, 'workspaceId' | 'planId'>,
      repositoryId: string,
    ) =>
      app.inject({
        method: 'GET',
        url: `${repositoryPath(seeded, repositoryId)}/local-plan`,
        headers,
      }),
    report: (
      seeded: Pick<SeededWorkspace, 'workspaceId' | 'planId'>,
      repositoryId: string,
      attemptId: string,
      payload: object,
    ) =>
      app.inject({
        method: 'POST',
        url: `${repositoryPath(seeded, repositoryId)}/attempts/${attemptId}/local-report`,
        headers,
        payload,
      }),
  };
}

/** A workspace whose plan holds one discovered Fastify server, on a read-only installation. */
async function planOf(
  runtime: DatabaseRuntime,
  options: { readonly graph?: Graph } = {},
) {
  const github = fakeGithub();
  github.permissions = { ...READ_ONLY };
  github.repositories.set(GITHUB_ID, {
    repository: githubRepository(GITHUB_ID, FULL_NAME),
    head: 'a'.repeat(40),
    files: {},
  });
  const seeded = await seedWorkspace(runtime.db, options);
  const repository = await addPlanRepository(runtime.db, seeded, {
    githubRepositoryId: GITHUB_ID,
    fullName: FULL_NAME,
  });
  await addServerService(runtime.db, seeded, repository);
  return { seeded, repository, github };
}

const REPORT = JSON.stringify({
  services: [
    {
      appPath: '.',
      kind: 'server',
      outcome: 'set_up',
      summary: 'Added agentrail-node to the Fastify server.',
    },
  ],
  checks: [{ command: 'pnpm test', result: 'passed' }],
});

describe('a local start', () => {
  // Fails if someone sends a local start through Cloud's GitHub probe, its
  // organization cap or the setup pool's wake, or stores it as a Cloud
  // attempt with a model (HLD §4.5, product doc Q8).
  it('queues a local attempt on a read-only installation, outside the cap, waking nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const { startLocal, send } = await appOf(runtime, seeded.graph, github);

      const started = await startLocal(seeded, [repository]);

      expect(started.statusCode, started.body).toBe(202);
      expect(
        started.json<SdkSetupPlanView>().repositories[0]?.latestAttempt,
      ).toMatchObject({ mode: 'local', status: 'queued', attemptNumber: 1 });
      const row = await runtime.db
        .selectFrom('sdk_setup_attempts')
        .select(['mode', 'model', 'time_budget_seconds'])
        .executeTakeFirstOrThrow();
      expect(row).toEqual({
        mode: 'local',
        model: null,
        time_budget_seconds: null,
      });
      expect(github.calls).not.toContain('installationAccess');
      expect(send).not.toHaveBeenCalled();
    });
  });

  // Fails if someone refuses a second local start while the first is
  // unreported, or leaves two live attempts (HLD §7).
  it("supersedes the repository's queued local attempt", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const earlier = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { startLocal } = await appOf(runtime, seeded.graph, github);

      const started = await startLocal(seeded, [repository]);

      expect(started.statusCode, started.body).toBe(202);
      expect((await readAttempt(runtime.db, earlier)).status).toBe(
        'superseded',
      );
      expect(
        started.json<SdkSetupPlanView>().repositories[0]?.latestAttempt,
      ).toMatchObject({ mode: 'local', status: 'queued', attemptNumber: 2 });
    });
  });
});

describe('a local start refused', () => {
  // Fails if someone skips or throttles PR refresh on the local start path.
  it('refuses a recently checked pull request that merged before a local start', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'pr_opened',
        createdAt: new Date('2026-11-29T11:00:00.000Z'),
        pullRequest: { number: 12, state: 'open' },
      });
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ pr_checked_at: new Date() })
        .where('id', '=', attempt)
        .execute();
      const fake = github.repositories.get(GITHUB_ID);
      if (fake === undefined) throw new Error('The repository is not faked');
      fake.pullRequests = {
        12: {
          number: 12,
          url: `https://github.example.com/${FULL_NAME}/pull/12`,
          state: 'merged',
          updatedAt: '2026-11-29T11:59:59.000Z',
          headRef: 'setup-agentrail',
          headSha: 'c'.repeat(40),
        },
      };
      const { startLocal } = await appOf(runtime, seeded.graph, github);

      const started = await startLocal(seeded, [repository]);

      expect(started.statusCode, started.body).toBe(409);
      expect((await readAttempt(runtime.db, attempt)).pr_state).toBe('merged');
      expect(github.calls).toContain('readPullRequest');
      expect(github.calls).not.toContain('installationAccess');
    });
  });

  // Fails if someone lets a local start through on a repository the GitHub
  // app no longer sees, whose plan is stale, as the Cloud start refuses it.
  it('refuses a repository the app can no longer see', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      await runtime.db
        .updateTable('sdk_setup_plan_repositories')
        .set({ status: 'failed', discovery_failure: 'repository_gone' })
        .where('id', '=', repository)
        .execute();
      const { startLocal } = await appOf(runtime, seeded.graph, github);

      const started = await startLocal(seeded, [repository]);

      expect(started.statusCode, started.body).toBe(409);
      expect(
        await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select('id')
          .execute(),
      ).toEqual([]);
    });
  });
});

describe('the local plan', () => {
  // Fails if someone drops the CLI's instruction fields or reads the
  // collector origin from simulation configuration.
  it('answers the local instruction pack with the configured collector and report path', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { localPlan } = await appOf(runtime, seeded.graph, github);

      const read = await localPlan(seeded, repository);

      expect(read.statusCode, read.body).toBe(200);
      const plan = read.json<SdkSetupLocalPlan>();
      expect(plan.instructionPackVersion).toMatch(/^\S+$/u);
      expect(plan.instructions).toContain(COLLECTOR_ORIGIN);
      expect(plan.reportPath).toBe('.agentrail/setup-report.json');
    });
  });

  // Fails if someone answers a plan of another workspace, as when the plan's
  // read loses its org_id or workspace_id predicate.
  it('answers the queued local attempt, and another workspace as a plan that does not exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const other = await insertActiveOrganizationGraph(runtime.db);
      const own = await appOf(runtime, seeded.graph, github);
      const outsider = await appOf(runtime, other, github);

      const read = await own.localPlan(seeded, repository);
      const across = await outsider.localPlan(
        { workspaceId: other.workspace.id, planId: seeded.planId },
        repository,
      );

      expect(read.statusCode, read.body).toBe(200);
      const plan = read.json<SdkSetupLocalPlan>();
      expect(plan).toMatchObject({ attemptId: attempt, attemptNumber: 1 });
      expect(plan.snapshot.fullName).toBe(FULL_NAME);
      expect(across.statusCode, across.body).toBe(404);
    });
  });

  // Fails if someone lets an organization outside the allowlist read a plan.
  it('is unavailable outside the allowlist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { localPlan } = await appOf(runtime, seeded.graph, github, {
        enabled: true,
        organizationIds: new Set(['01a1012c-353a-7308-b0b7-7a0cb7671c4a']),
      });

      const read = await localPlan(seeded, repository);

      expect(read.statusCode).toBe(404);
      expect(read.json()).toMatchObject({ code: 'SDK_SETUP_UNAVAILABLE' });
    });
  });

  // Fails if someone lets a Member read a plan (product doc Q7).
  it('is refused to a Member', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const member = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });
      const { seeded, repository, github } = await planOf(runtime, {
        graph: member,
      });
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { localPlan, report } = await appOf(runtime, member, github);

      const read = await localPlan(seeded, repository);
      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
      });

      expect(read.statusCode).toBe(403);
      expect(reported.statusCode).toBe(403);
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });
});

describe('a local report', () => {
  // Fails if someone stores the report before scanning its whole text, so a
  // secret under a key the schema drops, or the hash key, is kept or let by
  // (HLD §8: no column holds ajs_ or the hash key).
  it.each([
    [
      'an escaped source secret in a value',
      () => REPORT.replace('passed', String.raw`\u0061js_${'k'.repeat(43)}`),
    ],
    [
      'the hash key with one escaped character',
      (hashKey: string) => {
        const middle = Math.floor(hashKey.length / 2);
        const escaped = hashKey
          .charCodeAt(middle)
          .toString(16)
          .padStart(4, '0');
        return REPORT.replace(
          'passed',
          `${hashKey.slice(0, middle)}\\u${escaped}${hashKey.slice(middle + 1)}`,
        );
      },
    ],
    [
      'an escaped run token',
      () => REPORT.replace('passed', String.raw`sk-\u0061rgus-example`),
    ],
    [
      'an escaped masked-secret marker',
      () => REPORT.replace('passed', String.raw`\u005bargus-secret:1]`),
    ],
    [
      'a source secret on a new line in a summary',
      () =>
        REPORT.replace('server.', String.raw`server.\najs_${'k'.repeat(43)}`),
    ],
    [
      'an escaped source secret in an unknown nested key',
      () =>
        `${REPORT.slice(0, -1)}, "extra": [{"\\u0061js_${'k'.repeat(43)}": true}]}`,
    ],
    [
      "a source's secret under an unknown key",
      () =>
        JSON.stringify({
          ...(JSON.parse(REPORT) as object),
          note: `ajs_${'k'.repeat(43)}`,
        }),
    ],
    ['the hash key', (hashKey: string) => REPORT.replace('passed', hashKey)],
  ])('is refused when it holds %s', async (_case, reportOf) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { hash_key: hashKey } = await runtime.db
        .selectFrom('workspaces')
        .select('hash_key')
        .where('id', '=', seeded.workspaceId)
        .executeTakeFirstOrThrow();
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: reportOf(hashKey),
      });

      expect(reported.statusCode).toBe(400);
      expect(reported.body).not.toContain(hashKey);
      const row = await readAttempt(runtime.db, attempt);
      expect({ status: row.status, report: row.report }).toEqual({
        status: 'queued',
        report: null,
      });
    });
  });

  // Fails if someone accepts a link to a pull request of another repository,
  // or stores the link without reading it on GitHub (HLD §4.5).
  it('refuses a pull request of another repository, and keeps one of its own as GitHub has it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const fake = github.repositories.get(GITHUB_ID);
      if (fake === undefined) throw new Error('The repository is not faked');
      fake.pullRequests = {
        12: {
          number: 12,
          url: `https://github.example.com/${FULL_NAME}/pull/12`,
          state: 'open',
          updatedAt: '2026-11-29T11:30:00.000Z',
          headRef: 'setup-agentrail',
          headSha: 'c'.repeat(40),
        },
      };
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const { report } = await appOf(runtime, seeded.graph, github);

      const elsewhere = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: 'https://github.example.com/example-org/web/pull/12',
      });
      const stillQueued = (await readAttempt(runtime.db, attempt)).status;
      const own = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: `https://github.example.com/Example-Org/API/pull/12`,
      });

      expect(elsewhere.statusCode, elsewhere.body).toBe(400);
      expect(stillQueued).toBe('queued');
      expect(own.statusCode, own.body).toBe(200);
      expect(own.json<SdkSetupLocalReportResponse>().attempt).toMatchObject({
        status: 'reported',
        pullRequest: {
          number: 12,
          url: `https://github.example.com/${FULL_NAME}/pull/12`,
          state: 'open',
        },
      });
      const row = await readAttempt(runtime.db, attempt);
      expect(row.pr_state_at).toEqual(new Date('2026-11-29T11:30:00.000Z'));
      expect(row.report).toMatchObject({
        services: [{ appPath: '.', outcome: 'set_up' }],
      });
    });
  });

  // Fails if someone lets a report land on a run a newer start replaced, or
  // lets an Admin of another workspace report on this plan.
  it('is refused for a superseded run and for another workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const replaced = await insertAttempt(runtime.db, seeded, repository, {
        status: 'superseded',
        mode: 'local',
      });
      const waiting = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
        attemptNumber: 2,
      });
      const other = await insertActiveOrganizationGraph(runtime.db);
      const own = await appOf(runtime, seeded.graph, github);
      const outsider = await appOf(runtime, other, github);

      const late = await own.report(seeded, repository, replaced, {
        report: REPORT,
      });
      const across = await outsider.report(
        { workspaceId: other.workspace.id, planId: seeded.planId },
        repository,
        waiting,
        { report: REPORT },
      );

      expect(late.statusCode, late.body).toBe(409);
      expect(across.statusCode, across.body).toBe(404);
      expect((await readAttempt(runtime.db, waiting)).status).toBe('queued');
    });
  });
});

describe('Local Runner tenant isolation', () => {
  // Fails if someone drops org_id or workspace_id from a query the Local
  // Runner reads or writes through, so an Admin of a sibling workspace or
  // another organization reads or reports this workspace's local run: each
  // is asked with a scope that differs by one id.
  it("keeps a workspace's plan, repositories and local runs to itself", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const sibling = await workspaceBuilder({
        orgId: seeded.orgId,
        createdBy: seeded.userId,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);

      for (const scope of [
        { orgId: seeded.orgId, workspaceId: sibling.id },
        { orgId: other.organization.id, workspaceId: seeded.workspaceId },
      ]) {
        const db = runtime.db;
        expect(
          await plans.findPlanWithConnection(db, scope, seeded.planId),
        ).toBeUndefined();
        expect(
          await plans.findLivePlanRepository(db, scope, {
            planId: seeded.planId,
            planRepositoryId: repository,
          }),
        ).toBeUndefined();
        expect(
          await plans.listLivePlanRepositoriesNamed(db, scope, {
            planId: seeded.planId,
            fullName: FULL_NAME,
          }),
        ).toEqual([]);
        expect(
          await attempts.findQueuedLocalAttempt(db, scope, repository),
        ).toBeUndefined();
        expect(
          await attempts.findAttemptOfRepository(db, scope, {
            planRepositoryId: repository,
            attemptId: attempt,
          }),
        ).toBeUndefined();
        expect(
          await attempts.recordLocalReport(db, scope, {
            planRepositoryId: repository,
            attemptId: attempt,
            change: {
              status: 'reported',
              status_changed_at: NOW,
              status_changed_by: null,
              updated_at: NOW,
            },
            report: { services: [] },
            pullRequest: null,
          }),
        ).toBeUndefined();
      }
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone resolves the plan of a sibling workspace in the same
  // organization, as when a read keeps org_id and loses workspace_id.
  it('answers a sibling workspace as a plan that does not exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const sibling = await workspaceBuilder({
        orgId: seeded.orgId,
        createdBy: seeded.userId,
      }).insert(runtime.db);
      const { localPlan, report } = await appOf(runtime, seeded.graph, github);
      const there = { workspaceId: sibling.id, planId: seeded.planId };

      const read = await localPlan(there, repository);
      const reported = await report(there, repository, attempt, {
        report: REPORT,
      });

      expect(read.statusCode, read.body).toBe(404);
      expect(reported.statusCode, reported.body).toBe(404);
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });
});

describe('the Local Runner routes for an agent', () => {
  // Fails if someone puts the human-session guard on the Local Runner's
  // routes, which `agentrail setup apply` and raw-API agents call with no
  // session, while the setup page's start keeps it.
  it("serve an Admin's agent with no human session, which still cannot start a run", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        mode: 'local',
      });
      const agent = await appOf(
        runtime,
        seeded.graph,
        github,
        ON,
        agentOf(seeded.graph),
      );

      const read = await agent.localPlan(seeded, repository);
      const reported = await agent.report(seeded, repository, attempt, {
        report: REPORT,
      });
      const started = await agent.startLocal(seeded, [repository]);

      expect(read.statusCode, read.body).toBe(200);
      expect(reported.statusCode, reported.body).toBe(200);
      expect(started.statusCode, started.body).toBe(403);
    });
  });
});

describe('the local plan, refused', () => {
  // Fails if someone answers a repository with no queued local run, such as
  // by returning its latest attempt of any kind.
  it('answers 409 when no local run is waiting', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
      });
      const { localPlan } = await appOf(runtime, seeded.graph, github);

      const read = await localPlan(seeded, repository);

      expect(read.statusCode, read.body).toBe(409);
    });
  });
});

describe('a local report, refused or checked', () => {
  /** A queued local run, with a pull request #12 GitHub knows. */
  async function waiting(runtime: DatabaseRuntime) {
    const planned = await planOf(runtime);
    const fake = planned.github.repositories.get(GITHUB_ID);
    if (fake === undefined) throw new Error('The repository is not faked');
    fake.pullRequests = {
      12: {
        number: 12,
        url: `https://github.example.com/${FULL_NAME}/pull/12`,
        state: 'open',
        updatedAt: '2026-11-29T11:30:00.000Z',
        headRef: 'setup-agentrail',
        headSha: 'c'.repeat(40),
      },
    };
    const attempt = await insertAttempt(
      runtime.db,
      planned.seeded,
      planned.repository,
      { status: 'queued', mode: 'local' },
    );
    return { ...planned, fake, attempt };
  }

  const LINK = `https://github.example.com/${FULL_NAME}/pull/12`;

  // Fails if someone lets a second report replace the first.
  it('answers 409 for a run reported already', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'reported',
        mode: 'local',
      });
      const { report } = await appOf(runtime, seeded.graph, github);

      const again = await report(seeded, repository, attempt, {
        report: REPORT,
      });

      expect(again.statusCode, again.body).toBe(409);
      expect((await readAttempt(runtime.db, attempt)).report).toEqual({
        services: [],
      });
    });
  });

  // Fails if someone lets a local report end a Cloud attempt.
  it("answers 404 for a Cloud attempt's id", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github } = await planOf(runtime);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
      });
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
      });

      expect(reported.statusCode, reported.body).toBe(404);
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone scans the report's text but not the link, which is
  // free text too until it is checked.
  it('refuses a secret in the pull request link', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github, attempt } = await waiting(runtime);
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: `${LINK}?token=ajs_${'k'.repeat(43)}`,
      });

      expect(reported.statusCode, reported.body).toBe(400);
      expect(github.calls).not.toContain('openForReading');
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone checks the link against the name the plan recorded
  // rather than the one GitHub gives now, refusing a good link after a
  // rename (HLD §4.5).
  it('accepts a pull request of the repository under its new name', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github, fake, attempt } =
        await waiting(runtime);
      github.repositories.set(GITHUB_ID, {
        ...fake,
        repository: githubRepository(GITHUB_ID, 'example-org/api-v2'),
      });
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: 'https://github.example.com/example-org/api-v2/pull/12',
      });

      expect(reported.statusCode, reported.body).toBe(200);
      expect(
        reported.json<SdkSetupLocalReportResponse>().attempt.pullRequest,
      ).toMatchObject({ number: 12 });
    });
  });

  // Fails if someone compares only the path, so a page on another host, or
  // one carrying a user name, passes for the repository's.
  it.each([
    ['another host', `https://github.com/${FULL_NAME}/pull/12`],
    ['a user name', `https://someone@github.example.com/${FULL_NAME}/pull/12`],
  ])('refuses a link on %s', async (_case, link) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github, attempt } = await waiting(runtime);
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: link,
      });

      expect(reported.statusCode, reported.body).toBe(400);
      expect(github.calls).not.toContain('readPullRequest');
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone keeps a link GitHub has no pull request for.
  it('answers 400 for a pull request the repository does not have', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github, attempt } = await waiting(runtime);
      const { report } = await appOf(runtime, seeded.graph, github);

      const reported = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: `https://github.example.com/${FULL_NAME}/pull/13`,
      });

      expect(reported.statusCode, reported.body).toBe(400);
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone answers GitHub's refusal or outage as Agentrail's own
  // failure, or keeps the report while the link could not be checked.
  it.each([
    ['a repository the app no longer sees', 409, 'refuse'],
    ['a refusal for another reason', 502, 'other'],
    ['an outage', 503, 'outage'],
  ] as const)(
    'maps %s to %i and keeps nothing',
    async (_case, status, kind) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { seeded, repository, github, fake, attempt } =
          await waiting(runtime);
        if (kind === 'refuse') fake.refuse = 'repository_gone';
        else if (kind === 'other') fake.refuse = 'other';
        else
          fake.failWith = new IntegrationReadUnavailableError(
            'github',
            'GitHub answered 503',
            { status: 503 },
          );
        const { report } = await appOf(runtime, seeded.graph, github);

        const reported = await report(seeded, repository, attempt, {
          report: REPORT,
          pullRequestUrl: LINK,
        });

        expect(reported.statusCode, reported.body).toBe(status);
        expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
      });
    },
  );

  // Fails if someone reads GitHub through a paused connection to check a
  // link, which a paused connection never does.
  it('refuses a link on a paused connection without reading GitHub', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { seeded, repository, github, attempt } = await waiting(runtime);
      await runtime.db
        .updateTable('integration_connections')
        .set({ status: 'paused' })
        .where('id', '=', seeded.connectionId)
        .execute();
      const { report } = await appOf(runtime, seeded.graph, github);

      const linked = await report(seeded, repository, attempt, {
        report: REPORT,
        pullRequestUrl: LINK,
      });
      const calls = [...github.calls];
      const plain = await report(seeded, repository, attempt, {
        report: REPORT,
      });

      expect(linked.statusCode, linked.body).toBe(409);
      expect(calls).toEqual([]);
      expect(plain.statusCode, plain.body).toBe(200);
    });
  });
});
