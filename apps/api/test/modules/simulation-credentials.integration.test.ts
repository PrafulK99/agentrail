import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { readTestCredential } from '../../src/modules/simulation-credentials/index.js';

/**
 * A workspace's test credentials at the HTTP boundary (runtime LLD 8.1): an
 * Admin stores one, a member can't, the secret never comes back out, and a
 * deleted credential keeps no secret. The key is a shape from Stripe's public
 * documentation, labelled as such; the login is made up.
 */

const NOW = new Date('2026-10-05T10:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };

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
  simulations: {
    timeBudgetSeconds: 1800,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
    runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
};

/** A stored credential asks for getting in and discovery after its commit. */
function quietInngest(): Inngest {
  const client = new Inngest({ id: 'argus-api-test' });
  vi.spyOn(client, 'send').mockResolvedValue({ ids: [] });
  return client;
}

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-test-credentials',
    tokenId: 'token-test-credentials',
    issuedAt: new Date('2026-10-05T09:00:00.000Z'),
    expiresAt: new Date('2026-10-05T11:00:00.000Z'),
  };
}

describe('test credentials', () => {
  it('lets an Admin store and delete one, refuses a member, and never returns the secret', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-credentials-user',
        orgExternalAuthId: 'external-credentials-org',
      });
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-credentials-other-user',
        orgExternalAuthId: 'external-credentials-other-org',
      });
      const surface = (scope: typeof graph) =>
        runtime.db
          .insertInto('brand_entities')
          .values({
            org_id: scope.organization.id,
            workspace_id: scope.workspace.id,
            kind: 'api',
            key: 'https://api.ledgerline.test',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      const ours = await surface(graph);
      const theirs = await surface(other);
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve(
              principal({
                externalAuthUserId: graph.user.external_auth_id,
                externalAuthOrgId: graph.organization.external_auth_id ?? '',
              }),
            ),
        },
        externalAuth: createExternalAuthStub(),
        now: () => NOW,
      };
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        inngestClient: quietInngest(),
        inngestFunctions: [],
        authTenant,
      });
      const url = (surfaceId?: string) =>
        `/v1/workspaces/${graph.workspace.id}/test-credentials${surfaceId ? `/${surfaceId}` : ''}`;
      const asRole = (role: 'admin' | 'member') =>
        runtime.db
          .updateTable('organization_memberships')
          .set({ role })
          .where('id', '=', graph.membership.id)
          .execute();
      const key = 'sk_test_51HxLedgerlinePayouts00';

      await asRole('member');
      const refused = await app.inject({
        method: 'PUT',
        url: url(ours.id),
        headers: AUTHORIZATION,
        payload: { kind: 'api_key', secret: key },
      });
      expect(refused.statusCode, refused.body).toBe(403);

      await asRole('admin');
      const stored = await app.inject({
        method: 'PUT',
        url: url(ours.id),
        headers: AUTHORIZATION,
        payload: { kind: 'api_key', secret: key },
      });
      expect(stored.statusCode, stored.body).toBe(200);
      const listed = await app.inject({
        method: 'GET',
        url: url(),
        headers: AUTHORIZATION,
      });
      expect(listed.json()).toEqual({
        items: [
          {
            surfaceEntityId: ours.id,
            kind: 'api_key',
            login: null,
            signInUrl: null,
            agentrailAccount: false,
          },
        ],
        nextCursor: null,
      });
      // Neither answer carries the secret, and the row holds ciphertext the
      // claim decrypts back to it.
      expect(stored.body + listed.body).not.toContain(key);
      const row = await runtime.db
        .selectFrom('simulation_test_credentials')
        .select(['secret'])
        .executeTakeFirstOrThrow();
      expect(row.secret).not.toContain(key);
      expect(
        await readTestCredential(
          runtime.db,
          config.simulations!.testCredentialKey,
          {
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            surfaceEntityId: ours.id,
          },
        ),
      ).toEqual({ kind: 'api_key', key });

      // Another organization's surface is not this workspace's to name.
      const foreign = await app.inject({
        method: 'PUT',
        url: url(theirs.id),
        headers: AUTHORIZATION,
        payload: { kind: 'api_key', secret: key },
      });
      expect(foreign.statusCode, foreign.body).toBe(404);

      const deleted = await app.inject({
        method: 'DELETE',
        url: url(ours.id),
        headers: AUTHORIZATION,
      });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(
        await runtime.db
          .selectFrom('simulation_test_credentials')
          .select(['secret', 'login', 'sign_in_url', 'deleted_by'])
          .executeTakeFirstOrThrow(),
      ).toEqual({
        secret: null,
        login: null,
        sign_in_url: null,
        deleted_by: graph.user.id,
      });
      await app.close();
    });
  });

  it('refuses a credential kind the surface cannot sign in with', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-credential-kind-user',
        orgExternalAuthId: 'external-credential-kind-org',
      });
      const surface = (kind: 'api' | 'web_app' | 'mcp_server', key: string) =>
        runtime.db
          .insertInto('brand_entities')
          .values({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            kind,
            key,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      const api = await surface('api', 'https://api.ledgerline.test');
      const web = await surface('web_app', 'app.ledgerline.test/');
      const mcp = await surface(
        'mcp_server',
        'https://mcp.ledgerline.test/mcp',
      );
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        inngestClient: quietInngest(),
        inngestFunctions: [],
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({
                  externalAuthUserId: graph.user.external_auth_id,
                  externalAuthOrgId: graph.organization.external_auth_id ?? '',
                }),
              ),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });
      const put = (surfaceId: string, payload: Record<string, string>) =>
        app.inject({
          method: 'PUT',
          url: `/v1/workspaces/${graph.workspace.id}/test-credentials/${surfaceId}`,
          headers: AUTHORIZATION,
          payload,
        });
      const login = {
        kind: 'login',
        login: 'reviewer@ledgerline.test',
        secret: 'a-made-up-password',
        signInUrl: 'https://mcp.ledgerline.test/mcp',
      };
      const key = {
        kind: 'api_key',
        secret: 'sk_test_51HxLedgerlinePayouts00',
      };

      const loginOnApi = await put(api.id, login);
      expect(loginOnApi.statusCode, loginOnApi.body).toBe(400);
      expect(loginOnApi.json()).toMatchObject({
        code: 'TEST_CREDENTIAL_KIND_REFUSED',
      });
      expect((await put(web.id, key)).statusCode).toBe(400);
      // An MCP server takes either: its OAuth sign-in's test account, or a key.
      expect((await put(mcp.id, login)).statusCode).toBe(200);
      expect((await put(mcp.id, key)).statusCode).toBe(200);
      await app.close();
    });
  });

  // Mailer's Admin shares their own login on the web app our sign-up agent
  // made an account on, after getting in was refused once.
  it('lets a person take over our login, asks for getting in and discovery, and reads access', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-takeover-user',
        orgExternalAuthId: 'external-takeover-org',
      });
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const web = await runtime.db
        .insertInto('brand_entities')
        .values({ ...scope, kind: 'web_app', key: 'mailer.test' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const refusedAttempt = await runtime.db
        .insertInto('brand_attempts')
        .values({
          ...scope,
          kind: 'getting_in',
          surface: 'web_app',
          started_at: new Date('2026-10-05T09:00:00.000Z'),
          ended_at: new Date('2026-10-05T09:10:00.000Z'),
          result: 'stopped',
          stopped_by: 'Too many sign-ups from this network',
          report: {
            agent: {
              result: 'stopped',
              mode: null,
              stoppedReason: 'other',
              notMadeReason: null,
              stoppedBy: 'Too many sign-ups from this network',
              signedIn: null,
              signUpUrl: null,
              signInUrl: null,
              method: null,
              steps: [],
              leftBehind: [],
              waitUntil: null,
            },
          },
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('simulation_test_credentials')
        .values({
          ...scope,
          surface_entity_id: web.id,
          kind: 'login',
          secret: 'cipher',
          login: 'agentrail-test+ws@agentmail.to',
          sign_in_url: 'https://mailer.test/login',
          made_in_attempt_id: refusedAttempt.id,
          browser_state: 'state-cipher',
        })
        .execute();
      const client = new Inngest({ id: 'argus-api-test' });
      const send = vi.spyOn(client, 'send').mockResolvedValue({ ids: [] });
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        inngestClient: client,
        inngestFunctions: [],
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({
                  externalAuthUserId: graph.user.external_auth_id,
                  externalAuthOrgId: graph.organization.external_auth_id ?? '',
                }),
              ),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });
      const access = `/v1/workspaces/${graph.workspace.id}/access`;

      // Fails if someone lets a member read where getting in stands: only an
      // Admin can store the credential the ask offers.
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', graph.membership.id)
        .execute();
      expect(
        (
          await app.inject({
            method: 'GET',
            url: access,
            headers: AUTHORIZATION,
          })
        ).statusCode,
      ).toBe(403);
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'admin' })
        .where('id', '=', graph.membership.id)
        .execute();
      const read = await app.inject({
        method: 'GET',
        url: access,
        headers: AUTHORIZATION,
      });
      expect(read.json()).toMatchObject({
        state: 'refused',
        reason: 'other',
        surface: { id: web.id, kind: 'web_app', host: 'mailer.test' },
        waysIn: ['share_login'],
        showAsk: true,
      });

      // Fails if someone lets "I've sent the invite" start nothing, or start
      // getting in when nothing was refused.
      const invited = await app.inject({
        method: 'POST',
        url: `${access}/getting-in`,
        headers: AUTHORIZATION,
      });
      expect(invited.statusCode, invited.body).toBe(202);
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: 'brand-vault/getting-in.requested',
          data: expect.objectContaining({ reason: 'invite_sent' }) as unknown,
        }),
      );

      // Fails if someone leaves our attempt link or the old state on a row a
      // person took over, or sends nothing after a stored login.
      const stored = await app.inject({
        method: 'PUT',
        url: `/v1/workspaces/${graph.workspace.id}/test-credentials/${web.id}`,
        headers: AUTHORIZATION,
        payload: {
          kind: 'login',
          login: 'ops@mailer.test',
          secret: 'a-made-up-password',
          signInUrl: 'https://mailer.test/login',
        },
      });
      expect(stored.statusCode, stored.body).toBe(200);
      expect(stored.json()).toMatchObject({ agentrailAccount: false });
      expect(
        await runtime.db
          .selectFrom('simulation_test_credentials')
          .select(['created_by', 'made_in_attempt_id', 'browser_state'])
          .where('surface_entity_id', '=', web.id)
          .where('deleted_at', 'is', null)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        created_by: graph.user.id,
        made_in_attempt_id: null,
        browser_state: null,
      });
      expect(send.mock.calls.slice(-2).map(([event]) => event)).toEqual([
        expect.objectContaining({
          name: 'brand-vault/getting-in.requested',
          data: expect.objectContaining({
            reason: 'credential_stored',
            surfaceEntityId: web.id,
          }) as unknown,
        }),
        expect.objectContaining({
          name: 'brand-vault/attempts.requested',
          data: expect.objectContaining({ reason: 'login_stored' }) as unknown,
        }),
      ]);
      await app.close();
    });
  });

  /** The API with Inngest's send recorded, signed in as the graph's Admin. */
  async function gettingInApp(
    runtime: Parameters<
      Parameters<typeof withApiDatabaseTestFixture>[0]
    >[0]['runtime'],
    graph: Awaited<ReturnType<typeof insertActiveOrganizationGraph>>,
  ) {
    const client = new Inngest({ id: 'argus-api-test' });
    const send = vi.spyOn(client, 'send').mockResolvedValue({ ids: [] });
    const app = await buildApp({
      config,
      database: { ...runtime, close: () => Promise.resolve() },
      inngestClient: client,
      inngestFunctions: [],
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve(
              principal({
                externalAuthUserId: graph.user.external_auth_id,
                externalAuthOrgId: graph.organization.external_auth_id ?? '',
              }),
            ),
        },
        externalAuth: createExternalAuthStub(),
        now: () => NOW,
      },
    });
    return { app, send };
  }

  // Fails if someone drops the refused guard: every click would start a
  // getting in that nothing asked for.
  it('answers "I\'ve sent the invite" with 409 when nothing was refused', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-invite-user',
        orgExternalAuthId: 'external-invite-org',
      });
      const { app, send } = await gettingInApp(runtime, graph);
      const response = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/access/getting-in`,
        headers: AUTHORIZATION,
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(send).not.toHaveBeenCalled();
      await app.close();
    });
  });

  // Prod, 2026-11-22: getting in ended "The sandbox stopped without
  // reporting an end." and nothing tried again. Fails if someone keeps
  // "Try again" behind the refused guard.
  it('starts getting in again with "Try again" after a failure of ours', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-retry-user',
        orgExternalAuthId: 'external-retry-org',
      });
      await runtime.db
        .updateTable('workspaces')
        .set({ website_url: 'https://mailer.test' })
        .where('id', '=', graph.workspace.id)
        .execute();
      await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          kind: 'getting_in',
          surface: 'website',
          started_at: new Date('2026-10-05T09:00:00.000Z'),
          ended_at: new Date('2026-10-05T09:11:52.000Z'),
          failure_cause: 'The sandbox stopped without reporting an end.',
          record_prefix: 'attempts/x/',
          model: 'anthropic:claude-sonnet-5-5',
        })
        .execute();
      const { app, send } = await gettingInApp(runtime, graph);
      const read = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/access`,
        headers: AUTHORIZATION,
      });
      expect(read.json()).toMatchObject({ state: 'could_not_check' });
      const response = await app.inject({
        method: 'POST',
        url: `/v1/workspaces/${graph.workspace.id}/access/getting-in`,
        headers: AUTHORIZATION,
      });
      expect(response.statusCode, response.body).toBe(202);
      expect(send.mock.calls.map(([event]) => event)).toEqual([
        expect.objectContaining({
          name: 'brand-vault/getting-in.requested',
          data: expect.objectContaining({ reason: 'discovery' }) as unknown,
        }),
      ]);
      await app.close();
    });
  });
});
