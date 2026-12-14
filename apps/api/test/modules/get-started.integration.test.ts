import { createHash } from 'node:crypto';

import type { GetStartedChecklist } from '@agentrail/contracts';
import type { Database, DatabaseRuntime } from '@agentrail/db';
import { CompiledQuery, Kysely, PostgresDialect } from 'kysely';
import { describe, expect, it } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';
import { buildApp } from '../../src/app.js';
import { createGetStartedService } from '../../src/modules/get-started/index.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { setupDone } from '../support/feedback-app.js';
import { readinessConfig } from '../support/readiness.js';

const NOW = new Date('2026-11-17T12:00:00.000Z');
const AGENT_REGISTRATION = 'agent-registration-get-started';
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

function personOf(
  graph: Graph,
  externalAuthUserId: string,
): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority: { externalAuthUserId },
    externalAuthOrgId: graph.organization.external_auth_id!,
    externalAuthSessionId: 'session-get-started',
    tokenId: 'token-get-started',
    issuedAt: new Date('2026-11-17T11:00:00.000Z'),
    expiresAt: new Date('2026-11-17T13:00:00.000Z'),
  };
}

/** A claimed agent acting for this graph's Admin. */
function agentOf(graph: Graph): AuthenticatedPrincipal {
  return {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: AGENT_REGISTRATION },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id!,
    scopes: ['product:access'],
    tokenId: 'agent-token-get-started',
    issuedAt: new Date('2026-11-17T11:00:00.000Z'),
    expiresAt: new Date('2026-11-17T13:00:00.000Z'),
  };
}

function graphOf(runtime: DatabaseRuntime, name: string) {
  return insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: `external-get-started-${name}`,
    orgExternalAuthId: `external-get-started-${name}-org`,
  });
}

/**
 * The API, signed in as whoever `state` holds. With simulations configured
 * it has the Brand Vault's snapshot reader, which a read needs once Setup
 * has started.
 */
function appOf(
  runtime: DatabaseRuntime,
  graph: Graph,
  state: { principal: AuthenticatedPrincipal },
  appConfig: ApiConfig,
) {
  return buildApp({
    config: appConfig,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(state.principal),
      },
      agentCredentialValidator: {
        validateCredential: () =>
          Promise.resolve({
            credentialStatus: 'valid' as const,
            registrationId: AGENT_REGISTRATION,
            externalAuthOrgId: graph.organization.external_auth_id!,
            registrationStatus: 'verified' as const,
          }),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
}

/** The API's configuration with simulations and readiness on. */
async function withSnapshots(): Promise<ApiConfig> {
  return {
    ...config,
    simulations: {
      timeBudgetSeconds: 60,
      leaseSeconds: 60,
      maxAttempts: 1,
      runTokenSecret: 'r'.repeat(48),
      runnerSecret: 's'.repeat(48),
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://credential-gateway.test:3002',
      recordRoot: '/tmp/argus-get-started-records',
      recordStorageProfile: 'local',
    },
    // The snapshot reader reads Brand Vault versions from readiness's store.
    readiness: await readinessConfig(),
  };
}

/** The service with no Brand Vault version and no research yet. */
function serviceOf(runtime: DatabaseRuntime) {
  return createGetStartedService({
    database: runtime.db,
    snapshots: {
      currentVersionId: () => Promise.resolve(undefined),
      readVaultSnapshot: () =>
        Promise.reject(new Error('No version has been published.')),
    },
  });
}

/**
 * The test database through one real connection, counting each time a query
 * or transaction takes a connection from the pool: every statement runs on
 * the one connection held, so a transaction stays one.
 */
async function countingCheckouts<T>(
  runtime: DatabaseRuntime,
  use: (database: Kysely<Database>, checkouts: () => number) => Promise<T>,
): Promise<T> {
  return runtime.db.connection().execute(async (held) => {
    let checkouts = 0;
    const client = {
      query: async (text: string, parameters: readonly unknown[]) => {
        const result = await held.executeQuery(
          CompiledQuery.raw(text, [...parameters]),
        );
        return {
          command: 'SELECT',
          rowCount: result.rows.length,
          rows: result.rows,
        };
      },
      release: () => undefined,
    };
    const database = new Kysely<Database>({
      dialect: new PostgresDialect({
        pool: {
          connect: () => {
            checkouts += 1;
            return Promise.resolve(client);
          },
          end: () => Promise.resolve(),
        } as unknown as ConstructorParameters<
          typeof PostgresDialect
        >[0]['pool'],
      }),
    });
    return use(database, () => checkouts);
  });
}

function insertSource(
  runtime: DatabaseRuntime,
  graph: Graph,
  input: {
    workspaceId: string;
    label: string;
    lastSeenAt?: Date;
    revokedAt?: Date;
  },
) {
  return runtime.db
    .insertInto('journey_sources')
    .values({
      org_id: graph.organization.id,
      workspace_id: input.workspaceId,
      kind: 'edge',
      label: input.label,
      secret_sha256: createHash('sha256').update(input.label).digest('hex'),
      secret_hint: 'abcd',
      created_by: graph.user.id,
      last_seen_at: input.lastSeenAt ?? null,
      revoked_at: input.revokedAt ?? null,
      revoked_by: input.revokedAt ? graph.user.id : null,
    })
    .execute();
}

/** Each step's state, as this person reads it. */
async function statesOf(
  service: ReturnType<typeof serviceOf>,
  context: Parameters<ReturnType<typeof serviceOf>['read']>[0],
  workspaceId: string,
) {
  const read = await service.read(context, workspaceId);
  expect(read.kind).toBe('checklist');
  return Object.fromEntries(
    (read as { checklist: GetStartedChecklist }).checklist.steps.map((step) => [
      step.id,
      step.state,
    ]),
  );
}

async function insertProject(
  runtime: DatabaseRuntime,
  graph: Graph,
  input: { slug: string; status?: 'accepting' | 'paused' },
) {
  const { id } = await runtime.db
    .insertInto('feedback_projects')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      slug: input.slug,
      name: 'Acme',
      created_by: graph.user.id,
      status: input.status ?? 'accepting',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return id;
}

function insertPlacement(
  runtime: DatabaseRuntime,
  graph: Graph,
  input: { projectId: string; label: string; deletedAt?: Date },
) {
  return runtime.db
    .insertInto('feedback_placements')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      project_id: input.projectId,
      label: input.label,
      created_by: graph.user.id,
      deleted_at: input.deletedAt ?? null,
      deleted_by: input.deletedAt ? graph.user.id : null,
    })
    .execute();
}

function insertReport(
  runtime: DatabaseRuntime,
  graph: Graph,
  input: { projectId: string; isTest: boolean },
) {
  const observation = 'Checking that the feedback setup works.';
  return runtime.db
    .insertInto('feedback_reports')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      project_id: input.projectId,
      observation,
      observation_sha256: createHash('sha256').update(observation).digest(),
      route: 'endpoint',
      provenance: 'unverified',
      is_test: input.isTest,
    })
    .execute();
}

describe('the Get started checklist', () => {
  it('lets any member, and an agent acting for one, read it, and answers 404 while Setup has not started', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'access');
      const member = await userBuilder({
        externalAuthId: 'external-get-started-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const state = { principal: personOf(graph, member.external_auth_id) };
      const app = await appOf(runtime, graph, state, config);
      const read = () =>
        app.inject({
          method: 'GET',
          url: `/v1/workspaces/${graph.workspace.id}/get-started`,
          headers: { authorization: 'Bearer test-access-token' },
        });

      // The guard lets both through; Setup not started is the answer.
      for (const principal of [
        personOf(graph, member.external_auth_id),
        agentOf(graph),
      ]) {
        state.principal = principal;
        const response = await read();
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json<{ message: string }>().message).toBe(
          'Setup has not been started for this workspace.',
        );
      }
      await app.close();
    });
  });

  it("answers from this workspace's live sources only", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'sources');
      const other = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      await setupDone(runtime, graph.workspace.id);
      const context = await accessContextService.requireOrganization(
        runtime.db,
        personOf(graph, graph.user.external_auth_id),
      );
      const service = serviceOf(runtime);
      const everyRequest = async () => {
        const read = await service.read(context, graph.workspace.id);
        expect(read.kind).toBe('checklist');
        return (
          read as { checklist: GetStartedChecklist }
        ).checklist.steps.find((step) => step.id === 'every_request')?.state;
      };

      // Another workspace's edge that has sent is not this one's.
      await insertSource(runtime, graph, {
        workspaceId: other.id,
        label: 'other www edge',
        lastSeenAt: NOW,
      });
      expect(await everyRequest()).toBe('to_do');
      // A revoked edge no longer counts, whatever it sent.
      await insertSource(runtime, graph, {
        workspaceId: graph.workspace.id,
        label: 'old www edge',
        lastSeenAt: NOW,
        revokedAt: NOW,
      });
      expect(await everyRequest()).toBe('to_do');
      await insertSource(runtime, graph, {
        workspaceId: graph.workspace.id,
        label: 'www edge',
      });
      expect(await everyRequest()).toBe('waiting');
    });
  });

  it("reads a person's own connected agent, never another's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'own-agent');
      const member = await userBuilder({
        externalAuthId: 'external-get-started-own-agent-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      await setupDone(runtime, graph.workspace.id);
      // The Admin has connected an agent; the Member has not.
      await runtime.db
        .insertInto('connected_app_authorizations')
        .values({
          org_id: graph.organization.id,
          user_id: graph.user.id,
          client_ref: 'client-get-started',
          consent_ref: 'consent-get-started',
          interface: 'mcp',
        })
        .execute();
      const service = serviceOf(runtime);
      const contextOf = (externalAuthUserId: string) =>
        accessContextService.requireOrganization(
          runtime.db,
          personOf(graph, externalAuthUserId),
        );

      const admin = await contextOf(graph.user.external_auth_id);
      expect(
        (await statesOf(service, admin, graph.workspace.id)).own_agent,
      ).toBe('done');
      const memberContext = await contextOf(member.external_auth_id);
      expect(
        (await statesOf(service, memberContext, graph.workspace.id)).own_agent,
      ).toBe('to_do');
    });
  });

  it('sets up feedback on one accepting project with a live placement or a real report, and counts a test report only as a test', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'feedback');
      await setupDone(runtime, graph.workspace.id);
      const context = await accessContextService.requireOrganization(
        runtime.db,
        personOf(graph, graph.user.external_auth_id),
      );
      const service = serviceOf(runtime);
      const feedback = async () => {
        const states = await statesOf(service, context, graph.workspace.id);
        return [states.feedback_setup, states.test_report];
      };

      // A paused project's placement and an accepting project with nothing:
      // no one project is both, so the invitations are not out yet.
      const paused = await insertProject(runtime, graph, {
        slug: 'acme-paused',
        status: 'paused',
      });
      await insertPlacement(runtime, graph, {
        projectId: paused,
        label: 'docs',
      });
      const accepting = await insertProject(runtime, graph, {
        slug: 'acme-live',
      });
      expect(await feedback()).toEqual(['waiting', 'to_do']);
      // A test report proves the address, not that an invitation is out.
      await insertReport(runtime, graph, {
        projectId: accepting,
        isTest: true,
      });
      expect(await feedback()).toEqual(['waiting', 'done']);
      // A deleted placement is no invitation.
      await insertPlacement(runtime, graph, {
        projectId: accepting,
        label: 'old-docs',
        deletedAt: NOW,
      });
      expect(await feedback()).toEqual(['waiting', 'done']);
      await insertPlacement(runtime, graph, {
        projectId: accepting,
        label: 'docs',
      });
      expect(await feedback()).toEqual(['done', 'done']);
    });
  });

  it('counts a deleted readiness scan, and a GitHub connection only while it is live', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'scans');
      await setupDone(runtime, graph.workspace.id);
      const context = await accessContextService.requireOrganization(
        runtime.db,
        personOf(graph, graph.user.external_auth_id),
      );
      // The workspace scanned once, then deleted the scan.
      await runtime.db
        .insertInto('agent_readiness_scans')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          state: 'ended',
          trigger: 'scan_now',
          requested_by: graph.user.id,
          claimed_at: NOW,
          worker_id: 'worker-get-started',
          budget_seconds: 60,
          ending: 'failed',
          ending_cause: 'The site did not answer.',
          ended_at: NOW,
          deleted_at: NOW,
          deleted_by: graph.user.id,
        })
        .execute();
      // GitHub was connected, then removed at GitHub.
      await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          provider: 'github',
          external_id: 'installation-get-started',
          external_name: 'acme',
          created_by: graph.user.id,
          status: 'disconnected',
          ended_by_reason: 'removed_at_vendor',
        })
        .execute();

      const states = await statesOf(
        serviceOf(runtime),
        context,
        graph.workspace.id,
      );
      expect(states.readiness_scan).toBe('done');
      expect(states.github).toBe('to_do');
    });
  });

  // Fails if someone reads one of the checklist's records outside its
  // read-only transaction again: each such read takes its own connection
  // from the pool, which Sentry flagged as an N+1 on this route (ARGUS-K).
  it('reads the checklist on one connection after the workspace check', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'one-connection');
      await setupDone(runtime, graph.workspace.id);
      const context = await accessContextService.requireOrganization(
        runtime.db,
        personOf(graph, graph.user.external_auth_id),
      );
      await countingCheckouts(runtime, async (database, checkouts) => {
        const service = createGetStartedService({
          database,
          snapshots: {
            currentVersionId: () => Promise.resolve(undefined),
            readVaultSnapshot: () =>
              Promise.reject(new Error('No version has been published.')),
          },
        });

        const read = await service.read(context, graph.workspace.id);

        expect(read.kind).toBe('checklist');
        // One for the workspace check, one for the checklist's transaction.
        expect(checkouts()).toBe(2);
      });
    });
  });

  it('lets a Member close it for everyone, once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await graphOf(runtime, 'close');
      const member = await userBuilder({
        externalAuthId: 'external-get-started-close-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      await setupDone(runtime, graph.workspace.id);
      const state = { principal: personOf(graph, member.external_auth_id) };
      const app = await appOf(runtime, graph, state, await withSnapshots());
      const url = `/v1/workspaces/${graph.workspace.id}/get-started`;
      const headers = { authorization: 'Bearer test-access-token' };

      // A Member closes it; a second close changes nothing.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const closed = await app.inject({
          method: 'POST',
          url: `${url}/close`,
          headers,
        });
        expect(closed.statusCode, closed.body).toBe(200);
        expect(closed.json<GetStartedChecklist>().closed).toBe(true);
      }
      const audits = await runtime.db
        .selectFrom('audit_events')
        .select(['actor_user_id', 'resource_type'])
        .where('org_id', '=', graph.organization.id)
        .where('action', '=', 'get_started.closed')
        .execute();
      expect(audits).toEqual([
        { actor_user_id: member.id, resource_type: 'onboarding' },
      ]);

      // It is closed for the Admin too.
      state.principal = personOf(graph, graph.user.external_auth_id);
      const read = await app.inject({ method: 'GET', url, headers });
      expect(read.statusCode, read.body).toBe(200);
      expect(read.json<GetStartedChecklist>().closed).toBe(true);
      await app.close();
    });
  });
});
