import { createHash } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  invitationBuilder,
  membershipBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-12-01T00:00:00.000Z');
type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

async function buildOverviewApp(runtime: DatabaseRuntime, graph: Graph) {
  const externalAuthOrgId = graph.organization.external_auth_id;
  if (externalAuthOrgId === null)
    throw new Error('Expected an active organization.');
  const externalAuthUserId = graph.user.external_auth_id;
  const common = {
    authority: { externalAuthUserId },
    externalAuthOrgId,
    tokenId: 'settings-overview-test-token',
    issuedAt: NOW,
    expiresAt: new Date('2026-12-01T01:00:00.000Z'),
  };
  const principals: Record<string, AuthenticatedPrincipal> = {
    human: {
      ...common,
      mode: 'direct_user',
      caller: { type: 'user', externalAuthUserId },
      externalAuthSessionId: 'settings-overview-test-session',
    },
    agent: {
      ...common,
      mode: 'claimed_agent',
      caller: { type: 'agent', ref: 'settings-overview-test-agent' },
      scopes: ['product:access'],
    },
    'connected-app': {
      ...common,
      mode: 'connected_app',
      caller: {
        type: 'app',
        ref: 'settings-overview-test-app',
        interface: 'mcp',
      },
      readOnly: false,
      externalAuthSessionId: 'settings-overview-test-consent',
    },
  };
  return buildApp({
    config: {
      appEnv: 'test',
      host: '0.0.0.0',
      port: 3001,
      corsAllowedOrigins: ['https://example.com'],
      database: {
        connectionString: 'postgresql://unused',
        maxConnections: 1,
        connectionTimeoutMs: 1_000,
        idleTimeoutMs: 1_000,
      },
    },
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: (token) => {
          const principal = principals[token];
          if (principal === undefined)
            throw new Error('Unexpected test credential.');
          return Promise.resolve(principal);
        },
      },
      agentCredentialValidator: {
        validateCredential: ({ registrationId }) =>
          Promise.resolve({
            registrationId,
            credentialStatus: 'valid',
            registrationStatus: 'verified',
            externalAuthOrgId,
          }),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
}

async function seedWorkspace(
  runtime: DatabaseRuntime,
  graph: Graph,
  workspaceId: string,
) {
  const scope = { org_id: graph.organization.id, workspace_id: workspaceId };
  const slugSuffix = workspaceId.replaceAll('-', '');
  const actor = graph.user.id;
  await runtime.db
    .insertInto('journey_sources')
    .values(
      ['receiving', 'awaiting', 'revoked'].map((label) => ({
        ...scope,
        kind: 'node' as const,
        label,
        secret_hint: 'test',
        secret_sha256: createHash('sha256')
          .update(`${workspaceId}-${label}`)
          .digest('hex'),
        created_by: actor,
        last_seen_at: label === 'receiving' ? NOW : null,
        revoked_at: label === 'revoked' ? NOW : null,
        revoked_by: label === 'revoked' ? actor : null,
      })),
    )
    .execute();
  await runtime.db
    .insertInto('plugins')
    .values({ ...scope, name: 'Ledgerline', platform: 'claude' })
    .execute();
  await runtime.db
    .insertInto('feedback_projects')
    .values([
      {
        ...scope,
        name: 'Live',
        slug: `live-${slugSuffix}`,
        created_by: actor,
      },
      {
        ...scope,
        name: 'Deleted',
        slug: `deleted-${slugSuffix}`,
        created_by: actor,
        deleted_at: NOW,
        deleted_by: actor,
      },
    ])
    .execute();
}

async function seedOrganization(runtime: DatabaseRuntime, graph: Graph) {
  const orgId = graph.organization.id;
  const actor = graph.user.id;
  const inactive = await userBuilder({}).insert(runtime.db);
  await runtime.db
    .insertInto('organization_memberships')
    .values({
      ...membershipBuilder({ orgId, userId: inactive.id }).build(),
      status: 'inactive',
      status_changed_by: actor,
    })
    .execute();

  const invite = (statusChangedAt: Date) =>
    invitationBuilder({ orgId, invitedBy: actor, statusChangedAt }).build();
  const now = new Date();
  await runtime.db
    .insertInto('organization_invitations')
    .values([
      invite(now),
      invite(new Date('2000-01-01T00:00:00.000Z')),
      { ...invite(now), status: 'revoked', status_changed_by: actor },
    ])
    .execute();

  await runtime.db
    .insertInto('connected_app_authorizations')
    .values([
      {
        org_id: orgId,
        user_id: actor,
        consent_ref: 'connected',
        client_ref: 'test-cli',
        interface: 'cli',
      },
      {
        org_id: orgId,
        user_id: actor,
        consent_ref: 'deleted',
        client_ref: 'test-mcp',
        interface: 'mcp',
        deleted_at: NOW,
        deleted_by: actor,
      },
    ])
    .execute();
}

function getOverview(
  app: Awaited<ReturnType<typeof buildOverviewApp>>,
  workspaceId: string,
  token = 'human',
) {
  return app.inject({
    method: 'GET',
    url: `/v1/workspaces/${workspaceId}/settings-overview`,
    headers: { authorization: `Bearer ${token}` },
  });
}

describe('Settings Overview', () => {
  // Fails if someone counts expired invitations or revoked sources, or drops
  // the organization or workspace scope from the counts.
  it('counts live setup records at their organization or workspace scope', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const foreign = await insertActiveOrganizationGraph(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      await seedOrganization(runtime, graph);
      await seedOrganization(runtime, foreign);
      await seedWorkspace(runtime, graph, graph.workspace.id);
      await seedWorkspace(runtime, graph, sibling.id);
      await seedWorkspace(runtime, foreign, foreign.workspace.id);

      const app = await buildOverviewApp(runtime, graph);
      try {
        const response = await getOverview(app, graph.workspace.id);
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toEqual({
          members: { active: 1, pending: 1 },
          agents: { connected: 1 },
          sources: { total: 2, receiving: 1, awaitingFirstEvent: 1 },
          plugins: { total: 1 },
          feedback: { projects: 1 },
        });
        expect((await getOverview(app, foreign.workspace.id)).statusCode).toBe(
          404,
        );
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone changes the Admin guard to a Member guard.
  it('denies a signed-in Member', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
      });
      const app = await buildOverviewApp(runtime, graph);
      try {
        expect((await getOverview(app, graph.workspace.id)).statusCode).toBe(
          403,
        );
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone removes the human-session guard.
  it('denies non-human credentials even when an Admin is the authority', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const app = await buildOverviewApp(runtime, graph);
      try {
        expect(
          (await getOverview(app, graph.workspace.id, 'agent')).statusCode,
        ).toBe(403);
        expect(
          (await getOverview(app, graph.workspace.id, 'connected-app'))
            .statusCode,
        ).toBe(401);
        expect(
          (await getOverview(app, graph.workspace.id, 'ar_live_test-key'))
            .statusCode,
        ).toBe(401);
      } finally {
        await app.close();
      }
    });
  });
});
