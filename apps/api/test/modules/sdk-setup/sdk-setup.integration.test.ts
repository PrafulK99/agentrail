import { randomUUID } from 'node:crypto';
import type {
  BrandVaultSnapshot,
  SdkSetupPlanRead,
  SdkSetupPlanView,
  SdkSetupRepositoryChoices,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../../src/app.js';
import type { SnapshotReader } from '../../../src/modules/brand-vaults/index.js';
import {
  createSdkSetupDiscovery,
  type SdkSetupDiscoverData,
  type SdkSetupSwitch,
} from '../../../src/modules/sdk-setup/index.js';
import * as repository from '../../../src/modules/sdk-setup/repository.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../../src/ports/external-auth-access-token.js';
import {
  GithubRateLimitedError,
  GithubTreeTooLargeError,
  IntegrationReadRejectedError,
} from '../../../src/ports/integration-vendor.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createExternalAuthStub } from '../../support/external-auth.js';
import {
  fakeGithub,
  type FakeGithub,
  githubRepository,
} from './fake-github.js';

/**
 * SDK setup's page and discovery against PostgreSQL, through Fastify, with
 * GitHub's port faked.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ON: SdkSetupSwitch = { enabled: true, organizationIds: null };
const HEAD = 'a'.repeat(40);
const NEXT_HEAD = 'b'.repeat(40);
const json = (value: unknown) => JSON.stringify(value);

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

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

function personOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'session-sdk-setup',
    tokenId: 'token-sdk-setup',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

/** A claimed agent acting for this graph's Admin: no human session. */
function agentOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: AGENT_REGISTRATION },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    scopes: ['product:access'],
    tokenId: 'agent-token-sdk-setup',
    issuedAt: new Date('2026-11-29T11:00:00.000Z'),
    expiresAt: new Date('2026-11-29T13:00:00.000Z'),
  };
}

const AGENT_REGISTRATION = 'agent-registration-sdk-setup';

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
  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { authorization: 'Bearer test-access-token' },
      ...(payload === undefined ? {} : { payload }),
    });
  return { app, send, call };
}

async function connect(
  runtime: DatabaseRuntime,
  graph: Graph,
  workspaceId: string,
  installationId: string,
): Promise<void> {
  await runtime.db
    .insertInto('integration_connections')
    .values({
      org_id: graph.organization.id,
      workspace_id: workspaceId,
      provider: 'github',
      external_id: installationId,
      external_name: 'example-org',
      created_by: graph.user.id,
      status: 'connected',
    })
    .execute();
}

/** `example-org/platform`: a Next.js dashboard with middleware, an API and a CLI. */
function platform(github: FakeGithub, id = 2001) {
  github.repositories.set(id, {
    repository: githubRepository(id, 'example-org/platform'),
    head: HEAD,
    files: {
      'apps/dashboard/package.json': json({
        name: 'dashboard',
        dependencies: { next: '16.0.0' },
      }),
      'apps/dashboard/middleware.ts': '',
      'apps/api/package.json': json({
        name: 'api',
        dependencies: { fastify: '5.0.0' },
      }),
      'packages/cli/package.json': json({
        bin: 'cli.js',
        dependencies: { commander: '14.0.0' },
      }),
      'crates/tool/Cargo.toml': '',
    },
  });
  return id;
}

function discoveryOf(
  runtime: DatabaseRuntime,
  github: FakeGithub,
  snapshots?: SnapshotReader,
) {
  return createSdkSetupDiscovery({
    database: runtime.db,
    github: github.setup,
    snapshots,
    setup: ON,
    now: () => NOW,
  });
}

let runs = 0;
/** A new Inngest run's id, as each run of the function has its own. */
function nextRunId(): string {
  runs += 1;
  return `01KB0000000000000000RUN${String(runs).padStart(3, '0')}`;
}

/** What `sdk-setup-discover-repo` does, step by step, without Inngest. */
async function discover(
  discovery: ReturnType<typeof discoveryOf>,
  data: SdkSetupDiscoverData,
  runId = nextRunId(),
) {
  const begun = await discovery.begin(data, runId);
  if (begun.kind !== 'begun') return { begun, read: null };
  const read = await discovery.read(data, begun.target, () => undefined);
  await discovery.record(data, read, runId);
  return { begun, read };
}

function sentDiscovery(send: ReturnType<typeof vi.fn>): SdkSetupDiscoverData {
  const [event] = send.mock.calls.at(-1) as [{ data: SdkSetupDiscoverData }];
  return event.data;
}

/** The one plan repository's discovery columns. */
function discoveryRow(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('sdk_setup_plan_repositories')
    .select(['status', 'discovery_failure', 'discovery_run_id'])
    .executeTakeFirstOrThrow();
}

async function scanAgain(
  call: Awaited<ReturnType<typeof appOf>>['call'],
  workspaceId: string,
  plan: SdkSetupPlanView,
) {
  const scan = await call(
    'POST',
    `/v1/workspaces/${workspaceId}/sdk-setup/plans/${plan.id}/repositories/${plan.repositories[0]?.id ?? ''}/scan`,
  );
  expect(scan.statusCode).toBe(202);
}

async function addPlatform(
  call: Awaited<ReturnType<typeof appOf>>['call'],
  workspaceId: string,
  githubRepositoryId = '2001',
): Promise<SdkSetupPlanView> {
  const added = await call(
    'POST',
    `/v1/workspaces/${workspaceId}/sdk-setup/plan/repositories`,
    { githubRepositoryId },
  );
  expect(added.statusCode, added.body).toBe(200);
  return added.json<SdkSetupPlanView>();
}

function vaultOf(workspaceId: string): SnapshotReader {
  const versionId = '01a1f000-0000-7000-8000-00000000cafe';
  const fact = (id: string, value: object) => ({
    id,
    status: 'accepted' as const,
    value,
  });
  const snapshot = {
    schemaVersion: 2,
    workspaceId,
    versionId,
    company: {
      key: 'example.com',
      facts: {},
      surfaces: [
        {
          kind: 'web_app',
          key: 'app.example.com',
          facts: {
            host: [
              fact('01a1f000-0000-7000-8000-00000000f001', {
                host: 'dashboard.example.com',
              }),
            ],
          },
        },
        {
          kind: 'api',
          key: 'api.example.com',
          facts: {
            base_url: [
              fact('01a1f000-0000-7000-8000-00000000f002', {
                url: 'https://api.example.com/v1',
                environment: 'live',
              }),
            ],
          },
        },
      ],
      capabilities: [],
      plans: [],
      access_paths: [],
      markers: [],
      claims: [],
      situations: [],
    },
    products: [],
    competitors: [],
  } as unknown as BrandVaultSnapshot;
  return {
    currentVersionId: () => Promise.resolve(versionId),
    readVaultSnapshot: () => Promise.resolve(snapshot),
  };
}

describe('tenant isolation', () => {
  // Fails if someone drops org_id or workspace_id from any setup query, so
  // an Admin of another workspace reads or changes this plan: every query
  // below is asked with a scope that differs by one id and must find,
  // count or change nothing.
  it("keeps a plan's repositories and services to its own workspace", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const added = await addPlatform(call, graph.workspace.id);
      await discover(discoveryOf(runtime, github), sentDiscovery(send));
      const own = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const rows = await repository.listServices(runtime.db, own, [
        added.repositories[0]?.id ?? '',
      ]);
      expect(rows.length).toBeGreaterThan(0);
      const planId = added.id;
      const { id: connectionId } = await runtime.db
        .selectFrom('integration_connections')
        .select('id')
        .executeTakeFirstOrThrow();
      const planRepositoryId = added.repositories[0]?.id ?? '';
      const serviceId = rows[0]?.id ?? '';
      // The row's own ask and run, so only the scope predicates refuse below.
      const { discovery_request_id: requestId } = await runtime.db
        .selectFrom('sdk_setup_plan_repositories')
        .select('discovery_request_id')
        .executeTakeFirstOrThrow();
      if (requestId === null) throw new Error('a ticked repository has no ask');

      await runtime.db
        .insertInto('journey_sources')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          kind: 'node',
          label: 'API',
          secret_sha256: 'f'.repeat(64),
          secret_hint: 'abcd',
          created_by: graph.user.id,
        })
        .execute();

      for (const scope of [
        { orgId: graph.organization.id, workspaceId: sibling.id },
        { orgId: other.organization.id, workspaceId: graph.workspace.id },
      ]) {
        const db = runtime.db;
        expect(
          await repository.findLiveGithubConnection(db, scope),
        ).toBeUndefined();
        expect(
          await repository.findPlanWithConnection(db, scope, planId),
        ).toBeUndefined();
        expect(
          await repository.listPlanRepositories(db, scope, planId),
        ).toEqual([]);
        expect(
          await repository.listServices(db, scope, [planRepositoryId]),
        ).toEqual([]);
        expect(await repository.listLiveSources(db, scope)).toEqual([]);
        expect(
          await repository.findRepositoryForDiscovery(
            db,
            scope,
            planRepositoryId,
          ),
        ).toBeUndefined();
        expect(
          await repository.hasLiveCloudAttempt(db, scope, planRepositoryId),
        ).toBe(false);
        await db.transaction().execute(async (trx) => {
          expect(
            await repository.lockPlanRepositoryByGithubId(trx, scope, {
              planId,
              githubRepositoryId: '2001',
            }),
          ).toBeUndefined();
          expect(
            await repository.lockLivePlanRepository(trx, scope, {
              planId,
              planRepositoryId,
            }),
          ).toBeUndefined();
          expect(
            await repository.lockLivePlanRepositoryById(
              trx,
              scope,
              planRepositoryId,
            ),
          ).toBeUndefined();
          expect(
            await repository.lockService(trx, scope, { planId, serviceId }),
          ).toBeUndefined();
          const at = {
            status_changed_at: NOW,
            status_changed_by: null,
            updated_at: NOW,
          };
          expect(
            await repository.requestDiscovery(trx, scope, {
              planRepositoryId,
              requestId,
              change: { status: 'pending', ...at },
            }),
          ).toBe(false);
          // Waiting under its own ask: only the scope predicates refuse.
          await repository.requestDiscovery(trx, own, {
            planRepositoryId,
            requestId,
            change: { status: 'pending', ...at },
          });
          const owned = { planRepositoryId, requestId, runId: 'run-own' };
          const failed = {
            ...owned,
            change: { status: 'failed' as const, ...at },
            failure: 'could_not_finish' as const,
          };
          expect(
            await repository.beginDiscovery(trx, scope, {
              ...owned,
              change: { status: 'running', ...at },
            }),
          ).toBe(false);
          expect(await repository.failDiscovery(trx, scope, failed)).toBe(
            false,
          );
          // Begun by its own run: still only the scope predicates refuse.
          expect(
            await repository.beginDiscovery(trx, own, {
              ...owned,
              change: { status: 'running', ...at },
            }),
          ).toBe(true);
          expect(await repository.failDiscovery(trx, scope, failed)).toBe(
            false,
          );
          expect(
            await repository.recordDiscovered(trx, scope, {
              ...owned,
              fullName: 'example-org/platform',
              defaultBranch: 'main',
              read: null,
              change: { status: 'discovered', ...at },
            }),
          ).toBe(false);
          expect(
            await repository.lockPlanOfConnection(trx, scope, connectionId),
          ).toBeUndefined();
          expect(
            await repository.countLivePlanRepositories(trx, scope, planId),
          ).toBe(0);
          expect(
            await repository.softDeletePlanRepository(trx, scope, {
              planRepositoryId,
              deletion: {
                deleted_at: NOW,
                deleted_by: graph.user.id,
                updated_at: NOW,
              },
            }),
          ).toBe(false);
          await repository.updateService(trx, scope, {
            serviceId,
            set: { service_name: 'taken', updated_at: NOW },
          });
          await repository.deleteServicesNotFound(trx, scope, {
            planRepositoryId,
            found: [],
          });
        });
      }
      const after = await repository.listServices(runtime.db, own, [
        planRepositoryId,
      ]);
      expect(after.map((one) => one.service_name)).toEqual(
        rows.map((one) => one.service_name),
      );

      // Through the routes, the sibling workspace's Admin finds no plan and
      // cannot remove its repository.
      const sideways = await call(
        'DELETE',
        `/v1/workspaces/${sibling.id}/sdk-setup/plans/${planId}/repositories/${planRepositoryId}`,
      );
      expect(sideways.statusCode).toBe(404);
      const read = await call(
        'GET',
        `/v1/workspaces/${sibling.id}/sdk-setup/plan`,
      );
      expect(read.json<SdkSetupPlanRead>()).toEqual({ plan: null });
    });
  });
});

describe('the switch and its organization allowlist', () => {
  // Fails if someone serves a setup route to an organization outside the
  // allowlist or with the switch off, or stops answering the availability
  // read there: it is how the web learns setup is off.
  it.each([
    ['off', { enabled: false, organizationIds: null }],
    [
      'on for another organization only',
      {
        enabled: true,
        organizationIds: new Set(['01a1f000-0000-7000-8000-00000000ffff']),
      },
    ],
  ] as const)(
    'answers unavailable with the switch %s',
    async (_case, sdkSetup) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        await connect(runtime, graph, graph.workspace.id, 'installation-a');
        const github = fakeGithub();
        platform(github);
        const { call } = await appOf(runtime, graph, github, sdkSetup);
        const base = `/v1/workspaces/${graph.workspace.id}/sdk-setup`;
        const availability = await call('GET', `${base}/availability`);
        expect(availability.statusCode).toBe(200);
        expect(availability.json()).toEqual({ available: false });
        for (const [method, url, payload] of [
          ['GET', `${base}/plan`],
          ['GET', `${base}/github`],
          ['GET', `${base}/repositories`],
          ['POST', `${base}/plan/repositories`, { githubRepositoryId: '2001' }],
        ] as const) {
          const answer = await call(method, url, payload);
          expect(answer.statusCode, url).toBe(404);
          expect(answer.json<{ code: string }>().code, url).toBe(
            'SDK_SETUP_UNAVAILABLE',
          );
        }
        expect(github.calls).toEqual([]);
      });
    },
  );
});

describe('choosing repositories', () => {
  // Fails if someone inserts a new row when an unticked repository is ticked
  // again, so two live attempts of one repository can exist, or loses its
  // services on the way.
  it('restores the same row when a repository is ticked again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const first = await addPlatform(call, graph.workspace.id);
      const row = first.repositories[0];
      if (row === undefined) throw new Error('no repository');
      const removed = await call(
        'DELETE',
        `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${first.id}/repositories/${row.id}`,
      );
      expect(removed.json<SdkSetupPlanView>().repositories).toEqual([]);
      const again = await addPlatform(call, graph.workspace.id);
      expect(again.id).toBe(first.id);
      expect(again.repositories.map((one) => one.id)).toEqual([row.id]);
      const rows = await runtime.db
        .selectFrom('sdk_setup_plan_repositories')
        .select('id')
        .execute();
      expect(rows).toHaveLength(1);
      expect(send).toHaveBeenCalledTimes(2);
    });
  });

  // Fails if someone lets a repository leave the plan while a Cloud attempt
  // of it is live, so a removed repository could still gain a pull request.
  it('refuses to untick a repository while a Cloud attempt of it is live', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const row = plan.repositories[0];
      if (row === undefined) throw new Error('no repository');
      await runtime.db
        .insertInto('sdk_setup_attempts')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          plan_repository_id: row.id,
          attempt_number: 1,
          mode: 'cloud',
          status: 'queued',
          plan_snapshot: json({}),
          model: 'claude-sonnet-5-5',
          time_budget_seconds: 900,
          created_by: graph.user.id,
        })
        .execute();
      const url = `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${plan.id}/repositories/${row.id}`;
      const refused = await call('DELETE', url);
      expect(refused.statusCode).toBe(409);
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({
          status: 'failed',
          failure: 'agent_ended',
          failure_sentence: 'The agent stopped.',
        })
        .execute();
      expect((await call('DELETE', url)).statusCode).toBe(200);
    });
  });
});

describe('discovery', () => {
  // Fails if someone blocks discovery on an installation that may only read
  // code, or asks GitHub for deployments it was not granted: the hosts then
  // come from the Brand Vault alone.
  it('finds a read-only installation’s services, with the Brand Vault’s hosts only', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      github.repositories.get(2001)!.deployments = [
        {
          id: 1,
          sha: HEAD,
          environment: 'Production – dashboard',
          state: 'success',
          environmentUrl: 'https://deployed.example.com',
        },
      ];
      const { call, send } = await appOf(runtime, graph, github);
      await addPlatform(call, graph.workspace.id);
      const { read } = await discover(
        discoveryOf(runtime, github, vaultOf(graph.workspace.id)),
        sentDiscovery(send),
      );
      expect(read?.kind).toBe('found');
      expect(github.calls).not.toContain('openForDeployments');
      expect(github.calls).not.toContain('openForEnvironments');
      const plan = (
        await call('GET', `/v1/workspaces/${graph.workspace.id}/sdk-setup/plan`)
      ).json<SdkSetupPlanRead>().plan;
      const repo = plan?.repositories[0];
      expect(repo?.discovery.status).toBe('discovered');
      expect(repo?.unsupportedManifests).toEqual(['crates/tool/Cargo.toml']);
      expect(
        repo?.services.map((one) => [
          one.appPath,
          one.kind,
          one.hosts,
          one.hostsFrom,
        ]),
      ).toEqual([
        ['apps/api', 'server', ['api.example.com'], 'brand_vault'],
        ['apps/dashboard', 'edge', ['dashboard.example.com'], 'brand_vault'],
        ['apps/dashboard', 'browser', ['dashboard.example.com'], 'brand_vault'],
        ['apps/dashboard', 'server', ['dashboard.example.com'], 'brand_vault'],
        ['packages/cli', 'cli', [], null],
      ]);

      // Granted Deployments read, a new commit's discovery reads the
      // production deployment, and lists no environments without Actions read.
      github.permissions = { contents: 'read', deployments: 'read' };
      github.repositories.get(2001)!.head = NEXT_HEAD;
      const plansRepo = repo?.id ?? '';
      await call(
        'POST',
        `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${plan?.id ?? ''}/repositories/${plansRepo}/scan`,
      );
      await discover(discoveryOf(runtime, github), sentDiscovery(send));
      expect(github.calls).toContain('openForDeployments');
      expect(github.calls).not.toContain('openForEnvironments');
      const dashboard = await runtime.db
        .selectFrom('sdk_setup_services')
        .select(['hosts', 'hosts_from'])
        .where('app_path', '=', 'apps/dashboard')
        .where('kind', '=', 'browser')
        .executeTakeFirstOrThrow();
      expect(dashboard).toEqual({
        hosts: ['deployed.example.com'],
        hosts_from: 'github_deployment',
      });
    });
  });

  // Fails if someone loses the Admin's review on a rediscovery (tick, name,
  // typed hosts), keeps a service no longer found, or rewrites services
  // when the default branch has not moved.
  it("keeps the Admin's edits on a new commit, and changes nothing at the same commit", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const discovery = discoveryOf(runtime, github);
      await discover(discovery, sentDiscovery(send));
      const base = `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${plan.id}`;
      const read = (
        await call('GET', `/v1/workspaces/${graph.workspace.id}/sdk-setup/plan`)
      ).json<SdkSetupPlanRead>().plan;
      const api = read?.repositories[0]?.services.find(
        (one) => one.appPath === 'apps/api',
      );
      const changed = await call('PATCH', `${base}/services/${api?.id ?? ''}`, {
        selected: false,
        serviceName: 'public-api',
        hosts: ['api.example.com'],
      });
      expect(changed.statusCode, changed.body).toBe(200);

      const files = github.repositories.get(2001)!.files;
      delete files['packages/cli/package.json'];
      github.repositories.get(2001)!.head = NEXT_HEAD;
      const repositoryId = read?.repositories[0]?.id ?? '';
      await call('POST', `${base}/repositories/${repositoryId}/scan`);
      await discover(discovery, sentDiscovery(send));
      const services = await runtime.db
        .selectFrom('sdk_setup_services')
        .select([
          'app_path',
          'kind',
          'selected',
          'service_name',
          'hosts',
          'hosts_from',
        ])
        .orderBy('app_path')
        .orderBy('kind')
        .execute();
      expect(services.map((one) => [one.app_path, one.kind])).toEqual([
        ['apps/api', 'server'],
        ['apps/dashboard', 'edge'],
        ['apps/dashboard', 'browser'],
        ['apps/dashboard', 'server'],
      ]);
      expect(services[0]).toMatchObject({
        selected: false,
        service_name: 'public-api',
        hosts: ['api.example.com'],
        hosts_from: 'admin',
      });

      // The same commit again: nothing is read past the head, and nothing changes.
      await call('POST', `${base}/repositories/${repositoryId}/scan`);
      github.calls.length = 0;
      const again = await discover(discovery, sentDiscovery(send));
      expect(again.read?.kind).toBe('unchanged');
      const row = await runtime.db
        .selectFrom('sdk_setup_plan_repositories')
        .select(['status', 'discovered_commit'])
        .executeTakeFirstOrThrow();
      expect(row).toEqual({
        status: 'discovered',
        discovered_commit: NEXT_HEAD,
      });
    });
  });

  // Fails if someone records one of these endings as another, invents a
  // cause, drops the services a failed discovery had, or catches a rate
  // limit instead of letting Inngest wait it out.
  it.each([
    [
      'a repository the installation no longer sees',
      (github: FakeGithub) => {
        github.repositories.get(2001)!.refuse = 'repository_gone';
      },
      'repository_gone',
    ],
    [
      'a permission the installation lacks',
      (github: FakeGithub) => {
        github.repositories.get(2001)!.refuse = 'permissions_missing';
      },
      'github_refused',
    ],
    [
      "an organization's policy refusing",
      (github: FakeGithub) => {
        github.repositories.get(2001)!.refuse = 'other';
      },
      'github_refused',
    ],
    [
      'an app removed from the account',
      (github: FakeGithub) => {
        github.gone = true;
      },
      'github_refused',
    ],
    [
      'a tree too large for one walk',
      (github: FakeGithub) => {
        github.repositories.get(2001)!.failWith = new GithubTreeTooLargeError(
          'a synthetic tree past the ceiling',
        );
      },
      'repository_too_large',
    ],
    [
      'a read GitHub refuses for good',
      (github: FakeGithub) => {
        github.repositories.get(2001)!.failWith =
          new IntegrationReadRejectedError('github', 'a synthetic 403', {
            status: 403,
          });
      },
      'github_refused',
    ],
    [
      'a default branch with no commit',
      (github: FakeGithub) => {
        github.repositories.get(2001)!.head = null;
      },
      'repository_empty',
    ],
    [
      'more services than one setup covers',
      (github: FakeGithub) => {
        const files = github.repositories.get(2001)!.files;
        for (let index = 0; index < 65; index += 1)
          files[`services/api-${String(index)}/package.json`] = json({
            dependencies: { fastify: '5.0.0' },
          });
      },
      'repository_too_large',
    ],
  ] as const)(
    'ends a discovery of %s with its reason, keeping its services',
    async (_case, breakIt, failure) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db);
        await connect(runtime, graph, graph.workspace.id, 'installation-a');
        const github = fakeGithub();
        platform(github);
        const { call, send } = await appOf(runtime, graph, github);
        const plan = await addPlatform(call, graph.workspace.id);
        const discovery = discoveryOf(runtime, github);
        await discover(discovery, sentDiscovery(send));
        github.repositories.get(2001)!.head = NEXT_HEAD;
        breakIt(github);
        await call(
          'POST',
          `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${plan.id}/repositories/${plan.repositories[0]?.id ?? ''}/scan`,
        );
        const { read } = await discover(discovery, sentDiscovery(send));
        expect(read).toEqual({ kind: 'failed', failure });
        const row = await runtime.db
          .selectFrom('sdk_setup_plan_repositories')
          .select(['status', 'discovery_failure', 'discovered_commit'])
          .executeTakeFirstOrThrow();
        expect(row).toEqual({
          status: 'failed',
          discovery_failure: failure,
          discovered_commit: HEAD,
        });
        const services = await runtime.db
          .selectFrom('sdk_setup_services')
          .select('id')
          .execute();
        expect(services).toHaveLength(5);
      });
    },
  );

  // Fails if someone lets a run that is no longer the repository's own
  // write over a Scan again's run: a failed run's ending (its failure
  // handler can run after the new run began) or an older run waking from
  // its retries would overwrite the new run's row, or its services, which
  // would then drop what it found.
  it("refuses an older run's ending and its record once a Scan again's run has begun", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const data = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      const first = nextRunId();
      const begun = await discovery.begin(data, first);
      if (begun.kind !== 'begun') throw new Error(begun.reason);
      // The first run read what it found, then waits out a retry.
      const stale = await discovery.read(data, begun.target, () => undefined);
      await scanAgain(call, graph.workspace.id, plan);
      const scanned = sentDiscovery(send);
      const row = () => discoveryRow(runtime);
      // Before the new run begins, the old run owns nothing either.
      expect(await discovery.giveUp(data, 'could_not_finish', first)).toBe(
        false,
      );
      const second = nextRunId();
      expect((await discovery.begin(scanned, second)).kind).toBe('begun');
      // Its failure handler, and its record on waking, are both refused.
      expect(await discovery.giveUp(data, 'could_not_finish', first)).toBe(
        false,
      );
      expect(await discovery.record(data, stale, first)).toBe(false);
      expect(await row()).toEqual({
        status: 'running',
        discovery_failure: null,
        discovery_run_id: second,
      });
      // Nothing the older run found was written.
      expect(
        await runtime.db
          .selectFrom('sdk_setup_services')
          .select('id')
          .execute(),
      ).toEqual([]);
      // The new run's own record stands, and clears its ownership.
      const fresh = await discovery.read(
        scanned,
        begun.target,
        () => undefined,
      );
      expect(await discovery.record(scanned, fresh, second)).toBe(true);
      expect(await row()).toEqual({
        status: 'discovered',
        discovery_failure: null,
        discovery_run_id: null,
      });
      // A later run's own failure is recorded as ours.
      await scanAgain(call, graph.workspace.id, plan);
      const later = sentDiscovery(send);
      const third = nextRunId();
      expect((await discovery.begin(later, third)).kind).toBe('begun');
      expect(await discovery.giveUp(later, 'could_not_finish', third)).toBe(
        true,
      );
      expect(await row()).toEqual({
        status: 'failed',
        discovery_failure: 'could_not_finish',
        discovery_run_id: null,
      });
    });
  });

  // Fails if someone begins a discovery from `pending` only: a `begin` step
  // whose commit landed but whose answer was lost (a deploy, a 502) is
  // retried under the same run id, finds the row `running`, skips, and the
  // repository stays `running` with no run left to end it.
  it('lets a retried begin of the same run take its own row again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      await addPlatform(call, graph.workspace.id);
      const data = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      const run = nextRunId();
      expect((await discovery.begin(data, run)).kind).toBe('begun');
      expect((await discovery.begin(data, run)).kind).toBe('begun');
      const begun = await discovery.begin(data, run);
      if (begun.kind !== 'begun') throw new Error(begun.reason);
      const read = await discovery.read(data, begun.target, () => undefined);
      expect(await discovery.record(data, read, run)).toBe(true);
      expect(await discoveryRow(runtime)).toMatchObject({
        status: 'discovered',
        discovery_run_id: null,
      });
    });
  });

  // Fails if someone lets a Scan again leave a running discovery to its
  // run: the Scan again's own run could not begin, the scan the Admin asked
  // for would not happen, and an older run that never finishes would leave
  // the repository `running`.
  it("hands a repository an older run had begun to the newer ask's run", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const first = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      // The first run begins and goes no further.
      expect((await discovery.begin(first, nextRunId())).kind).toBe('begun');
      await scanAgain(call, graph.workspace.id, plan);
      const newer = sentDiscovery(send);
      expect(newer.requestId).not.toBe(first.requestId);
      const run = nextRunId();
      const begun = await discovery.begin(newer, run);
      expect(begun.kind).toBe('begun');
      if (begun.kind !== 'begun') throw new Error(begun.reason);
      expect(await discoveryRow(runtime)).toMatchObject({
        status: 'running',
        discovery_run_id: run,
      });
      const read = await discovery.read(newer, begun.target, () => undefined);
      expect(await discovery.record(newer, read, run)).toBe(true);
    });
  });

  // Fails if someone resends a waiting tick without writing its new ask:
  // when the first event was lost, the resent event's run could not begin,
  // and the repository would wait `pending` for good.
  it("resends a waiting tick under a new ask, so only the resent event's run begins", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      await addPlatform(call, graph.workspace.id);
      const lost = sentDiscovery(send);
      await addPlatform(call, graph.workspace.id);
      const resent = sentDiscovery(send);
      expect(send).toHaveBeenCalledTimes(2);
      expect(resent.requestId).not.toBe(lost.requestId);
      const discovery = discoveryOf(runtime, github);
      expect(await discovery.begin(lost, nextRunId())).toEqual({
        kind: 'skipped',
        reason: 'superseded',
      });
      expect((await discovery.begin(resent, nextRunId())).kind).toBe('begun');
    });
  });

  // Fails if someone lets a run of an older ask begin a row a newer ask
  // holds, waiting or begun, or lets a second run of one ask take over the
  // run that began it: the older or second run would own the row, and the
  // run Inngest kept could neither record nor end it.
  it("refuses an older ask's delayed begin, and a second run of one ask", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const older = sentDiscovery(send);
      await scanAgain(call, graph.workspace.id, plan);
      const newer = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      const late = nextRunId();
      const skipped = { kind: 'skipped', reason: 'superseded' };
      // While the newer ask waits.
      expect(await discovery.begin(older, late)).toEqual(skipped);
      expect(await discoveryRow(runtime)).toMatchObject({
        status: 'pending',
        discovery_run_id: null,
      });
      // Once the newer ask's run holds it.
      const run = nextRunId();
      expect((await discovery.begin(newer, run)).kind).toBe('begun');
      expect(await discovery.begin(older, late)).toEqual(skipped);
      // A second run of the newer ask (an operator's rerun) takes nothing.
      expect(await discovery.begin(newer, nextRunId())).toEqual(skipped);
      expect(await discoveryRow(runtime)).toMatchObject({
        status: 'running',
        discovery_run_id: run,
      });
    });
  });

  // Fails if someone ends only a begun run: a run whose `begin` step ran out
  // of retries leaves the repository `pending` with nothing to end it but a
  // Scan again; or ends a wait a newer ask holds.
  it("ends a run that failed before it began, but never a newer ask's wait", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      const older = sentDiscovery(send);
      await scanAgain(call, graph.workspace.id, plan);
      const newer = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      expect(
        await discovery.giveUp(older, 'could_not_finish', nextRunId()),
      ).toBe(false);
      expect(await discoveryRow(runtime)).toMatchObject({ status: 'pending' });
      expect(
        await discovery.giveUp(newer, 'could_not_finish', nextRunId()),
      ).toBe(true);
      expect(await discoveryRow(runtime)).toMatchObject({
        status: 'failed',
        discovery_failure: 'could_not_finish',
        discovery_run_id: null,
      });
    });
  });

  it('lets a rate limit out for Inngest to wait, and ends a discovery given up on github_unavailable', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      github.repositories.get(2001)!.failWith = new GithubRateLimitedError(
        'GitHub asked to wait',
        60_000,
        { cause: new Error('a synthetic 429'), status: 429 },
      );
      const { call, send } = await appOf(runtime, graph, github);
      await addPlatform(call, graph.workspace.id);
      const data = sentDiscovery(send);
      const discovery = discoveryOf(runtime, github);
      const runId = nextRunId();
      const begun = await discovery.begin(data, runId);
      if (begun.kind !== 'begun') throw new Error(begun.reason);
      await expect(
        discovery.read(data, begun.target, () => undefined),
      ).rejects.toBeInstanceOf(GithubRateLimitedError);
      expect(await discovery.giveUp(data, 'github_unavailable', runId)).toBe(
        true,
      );
      const row = await runtime.db
        .selectFrom('sdk_setup_plan_repositories')
        .select(['status', 'discovery_failure'])
        .executeTakeFirstOrThrow();
      expect(row).toEqual({
        status: 'failed',
        discovery_failure: 'github_unavailable',
      });
    });
  });
});

describe('the setup page', () => {
  // Fails if someone answers the probe from anything but GitHub's own read,
  // stops telling a removed app from a working one, or drops a capability.
  it('answers what the installation lets setup do, read from GitHub now', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const github = fakeGithub();
      const { call } = await appOf(runtime, graph, github);
      const url = `/v1/workspaces/${graph.workspace.id}/sdk-setup/github`;
      expect((await call('GET', url)).json()).toEqual({
        state: 'not_connected',
      });
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      github.permissions = {
        contents: 'write',
        pull_requests: 'write',
        deployments: 'read',
      };
      expect((await call('GET', url)).json()).toEqual({
        state: 'connected',
        paused: false,
        settingsUrl:
          'https://github.example.com/organizations/example-org/settings/installations/1',
        capabilities: {
          readCode: true,
          openPullRequests: true,
          readDeployments: true,
        },
      });
      github.gone = true;
      expect((await call('GET', url)).json()).toEqual({ state: 'removed' });
    });
  });

  // Fails if someone lists an archived repository or a fork, orders them by
  // anything but the last push, loses the plan's ticks, suggests a
  // repository in a language no SDK covers or none, drops a suggestion's
  // reason, suggests past the 50 most recently pushed, or reads anything of
  // GitHub but the list to suggest one (a token and reads per repository on
  // every page load).
  it('lists repositories by last push, ticked as in the plan, the likely ones among the 50 newest suggested from the list alone', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      // 36 hours before the app's clock, then a minute older per index.
      const newest = NOW.getTime() - 36 * 3_600_000;
      const pushed = (minutes: number) =>
        new Date(newest - minutes * 60_000).toISOString();
      for (let index = 0; index < 52; index += 1)
        github.repositories.set(3000 + index, {
          repository: githubRepository(
            3000 + index,
            `example-org/repo-${String(index).padStart(2, '0')}`,
            {
              pushedAt: pushed(index),
              // All in TypeScript but repo-01, which has no language.
              language: index === 1 ? null : 'TypeScript',
            },
          ),
          head: HEAD,
          files: {},
        });
      github.repositories.set(3100, {
        repository: githubRepository(3100, 'example-org/crate', {
          pushedAt: pushed(-1),
          language: 'Rust',
        }),
        head: HEAD,
        files: {},
      });
      github.repositories.set(4000, {
        repository: githubRepository(4000, 'example-org/archived', {
          archived: true,
          pushedAt: pushed(-5),
          language: 'TypeScript',
        }),
        head: HEAD,
        files: {},
      });
      github.repositories.set(4001, {
        repository: githubRepository(4001, 'example-org/forked', {
          fork: true,
          pushedAt: pushed(-6),
          language: 'TypeScript',
        }),
        head: HEAD,
        files: {},
      });
      const { call } = await appOf(runtime, graph, github);
      await addPlatform(call, graph.workspace.id, '3001');
      github.calls.length = 0;
      github.opened.length = 0;
      const listed = (
        await call(
          'GET',
          `/v1/workspaces/${graph.workspace.id}/sdk-setup/repositories`,
        )
      ).json<SdkSetupRepositoryChoices>().repositories;

      expect(listed).toHaveLength(53);
      expect(listed.map((one) => one.fullName).slice(0, 3)).toEqual([
        'example-org/crate',
        'example-org/repo-00',
        'example-org/repo-01',
      ]);
      expect(listed.find((one) => one.inPlan)?.githubRepositoryId).toBe('3001');
      expect(listed[0]).toMatchObject({
        suggested: false,
        suggestedReason: null,
      });
      expect(listed[1]).toMatchObject({
        suggested: true,
        suggestedReason: 'TypeScript, pushed 1 day ago',
      });
      expect(listed[2]).toMatchObject({
        suggested: false,
        suggestedReason: null,
      });
      // The 51st most recently pushed, in TypeScript, is not suggested.
      expect(listed[50]).toMatchObject({
        fullName: 'example-org/repo-49',
        suggested: false,
        suggestedReason: null,
      });
      // The 50 newest less the Rust crate and repo-01.
      expect(listed.filter((one) => one.suggested)).toHaveLength(48);
      expect(listed[51]).toMatchObject({
        fullName: 'example-org/repo-50',
        suggested: false,
        suggestedReason: null,
      });
      // The list is the only read of GitHub.
      expect(github.calls).toEqual(['openInstallation', 'listRepositories']);
      expect(github.opened).toEqual([]);
    });
  });

  // Fails if someone lists a paused connection's repositories: a paused
  // connection reads nothing from GitHub.
  it('refuses the repository list while the connection is paused', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      await runtime.db
        .updateTable('integration_connections')
        .set({ status: 'paused' })
        .execute();
      const github = fakeGithub();
      platform(github);
      const { call } = await appOf(runtime, graph, github);
      const listed = await call(
        'GET',
        `/v1/workspaces/${graph.workspace.id}/sdk-setup/repositories`,
      );
      expect(listed.statusCode).toBe(409);
      expect(github.calls).toEqual([]);
    });
  });

  // Fails if someone lets a Member, or an agent acting for an Admin, read
  // or change the plan, or stops a Member from asking whether setup is on.
  it('lets any member ask whether setup is available, and only an Admin in their own session use it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const member = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });
      const github = fakeGithub();
      for (const principal of [personOf(member), agentOf(member)]) {
        const { call } = await appOf(runtime, member, github, ON, principal);
        const base = `/v1/workspaces/${member.workspace.id}/sdk-setup`;
        const availability = await call('GET', `${base}/availability`);
        if (principal.mode === 'direct_user') {
          expect(availability.statusCode).toBe(200);
          expect(availability.json()).toEqual({ available: true });
        }
        for (const url of [
          `${base}/plan`,
          `${base}/github`,
          `${base}/repositories`,
        ])
          expect((await call('GET', url)).statusCode, url).toBe(403);
      }
      const admin = await insertActiveOrganizationGraph(runtime.db);
      const { call } = await appOf(runtime, admin, github, ON, agentOf(admin));
      expect(
        (
          await call(
            'GET',
            `/v1/workspaces/${admin.workspace.id}/sdk-setup/plan`,
          )
        ).statusCode,
      ).toBe(403);
      expect(github.calls).toEqual([]);
    });
  });

  // Fails if someone links a service to a source of another kind, gives a
  // command-line tool a source, or links one from another workspace.
  it('refuses a journey source of the wrong kind, or any for a command-line tool', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      const { call, send } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      await discover(discoveryOf(runtime, github), sentDiscovery(send));
      const [browser] = await runtime.db
        .insertInto('journey_sources')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          kind: 'browser',
          label: 'Site',
          public_key: `ajp_${'k'.repeat(43)}`,
          secret_sha256: 'e'.repeat(64),
          secret_hint: 'abcd',
          created_by: graph.user.id,
        })
        .returning('id')
        .execute();
      const services = await runtime.db
        .selectFrom('sdk_setup_services')
        .select(['id', 'kind', 'app_path'])
        .execute();
      const idOf = (appPath: string, kind: string) =>
        services.find((one) => one.app_path === appPath && one.kind === kind)
          ?.id ?? '';
      const patch = (serviceId: string, journeySourceId: string) =>
        call(
          'PATCH',
          `/v1/workspaces/${graph.workspace.id}/sdk-setup/plans/${plan.id}/services/${serviceId}`,
          { journeySourceId },
        );
      expect(
        (await patch(idOf('apps/api', 'server'), browser?.id ?? '')).statusCode,
      ).toBe(400);
      expect(
        (await patch(idOf('packages/cli', 'cli'), browser?.id ?? ''))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await patch(
            idOf('apps/dashboard', 'browser'),
            '01a1f000-0000-7000-8000-00000000dead',
          )
        ).statusCode,
      ).toBe(404);
      const linked = await patch(
        idOf('apps/dashboard', 'browser'),
        browser?.id ?? '',
      );
      expect(linked.statusCode, linked.body).toBe(200);
    });
  });

  // Fails if someone lets a plan grow past the 100 repositories one
  // snapshot can name as siblings.
  it('refuses a repository past the plan’s hundredth', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      await connect(runtime, graph, graph.workspace.id, 'installation-a');
      const github = fakeGithub();
      platform(github);
      platform(github, 2002);
      const { call } = await appOf(runtime, graph, github);
      const plan = await addPlatform(call, graph.workspace.id);
      await runtime.db
        .insertInto('sdk_setup_plan_repositories')
        .values(
          Array.from({ length: 99 }, (_unused, index) => ({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            plan_id: plan.id,
            github_repository_id: String(5000 + index),
            full_name: `example-org/filler-${String(index)}`,
            default_branch: 'main',
            discovery_request_id: randomUUID(),
            created_by: graph.user.id,
          })),
        )
        .execute();
      const refused = await call(
        'POST',
        `/v1/workspaces/${graph.workspace.id}/sdk-setup/plan/repositories`,
        { githubRepositoryId: '2002' },
      );
      expect(refused.statusCode).toBe(409);
      // One already in the plan is no new repository.
      expect((await addPlatform(call, graph.workspace.id)).id).toBe(plan.id);
    });
  });
});
