import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { ExternalAuthAdapterError } from '../../src/ports/external-auth-error.js';
import {
  connectedAppInterfaceOf,
  type AuthenticatedPrincipal,
} from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const ORG = 'org_access_test';
const ADMIN = 'user_access_admin';
const MEMBER = 'user_access_member';

const issued = {
  tokenId: 'token-access-test',
  issuedAt: new Date('2026-10-05T00:00:00.000Z'),
  expiresAt: new Date('2026-10-05T01:00:00.000Z'),
};

function person(externalAuthUserId: string): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority: { externalAuthUserId },
    externalAuthOrgId: ORG,
    externalAuthSessionId: `session_${externalAuthUserId}`,
    ...issued,
  };
}

function connectedApp(
  externalAuthUserId: string,
  consent: string,
): AuthenticatedPrincipal {
  return {
    mode: 'connected_app',
    readOnly: false,
    // Set from the request's user agent by the verifier stub below.
    caller: { type: 'app', ref: `client_${consent}`, interface: 'mcp' },
    authority: { externalAuthUserId },
    externalAuthOrgId: ORG,
    externalAuthSessionId: consent,
    ...issued,
  };
}

const PRINCIPALS: Record<string, AuthenticatedPrincipal> = {
  admin: person(ADMIN),
  member: person(MEMBER),
  'admin-app': connectedApp(ADMIN, 'consent_admin'),
  'member-cli': connectedApp(MEMBER, 'consent_member'),
  // An app WorkOS cannot name: its client ID is shown instead.
  'unnamed-app': connectedApp(MEMBER, 'consent_unnamed'),
  agent: {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: 'agent_registration_test' },
    authority: { externalAuthUserId: ADMIN },
    externalAuthOrgId: ORG,
    scopes: ['product:access'],
    ...issued,
  },
};

async function buildAccessApp(
  runtime: DatabaseRuntime,
  options: { mcp?: boolean; now?: () => Date } = {},
) {
  const config: ApiConfig = {
    appEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    corsAllowedOrigins: ['http://localhost:3000'],
    database: {
      connectionString: 'postgresql://unused',
      maxConnections: 1,
      connectionTimeoutMs: 1_000,
      idleTimeoutMs: 1_000,
    },
    simulations: {
      timeBudgetSeconds: 60,
      leaseSeconds: 60,
      maxAttempts: 1,
      runTokenSecret: 'r'.repeat(48),
      runnerSecret: 's'.repeat(48),
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://credential-gateway.test:3002',
      recordRoot: await mkdtemp(join(tmpdir(), 'argus-access-records-')),
      recordStorageProfile: 'local',
    },
  };
  return buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: (token, presentation) => {
          const found = PRINCIPALS[token];
          if (!found)
            return Promise.reject(new Error(`unexpected token ${token}`));
          return Promise.resolve(
            found.mode === 'connected_app'
              ? {
                  ...found,
                  caller: {
                    ...found.caller,
                    interface: connectedAppInterfaceOf(presentation?.userAgent),
                  },
                }
              : found,
          );
        },
      },
      // A claimed agent's registration is verified, as WorkOS would say.
      agentCredentialValidator: {
        validateCredential: ({ registrationId }) =>
          Promise.resolve({
            credentialStatus: 'valid',
            registrationId,
            externalAuthOrgId: ORG,
            registrationStatus: 'verified',
          }),
      },
      externalAuth: createExternalAuthStub({
        connectApplicationName: (clientId) =>
          clientId === 'client_consent_unnamed'
            ? Promise.reject(new ExternalAuthAdapterError('not_found'))
            : Promise.resolve(`App for ${clientId}`),
      }),
      ...(options.now ? { now: options.now } : {}),
      ...(options.mcp === false
        ? {}
        : {
            mcp: {
              resource: 'https://mcp.test/mcp',
              readOnlyResource: 'https://mcp.test/mcp/readonly',
              authorizationServer: 'https://example.authkit.test/',
              allowedOrigins: ['http://localhost:3000'],
              webAppUrl: 'https://app.example.com',
              cliEnvironment: 'dev' as const,
            },
          }),
    },
  });
}

/** The organization's Admin, and a Member of it. */
async function insertPeople(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: ADMIN,
    orgExternalAuthId: ORG,
  });
  const member = await userBuilder({
    externalAuthId: MEMBER,
    email: 'access-member@example.com',
  }).insert(runtime.db);
  await membershipBuilder({
    orgId: graph.organization.id,
    userId: member.id,
    role: 'member',
  }).insert(runtime.db);
  return { graph, member };
}

type App = Awaited<ReturnType<typeof buildAccessApp>>;

function mcpToolsList(app: App, token: string, userAgent?: string) {
  return app.inject({
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...(userAgent === undefined ? {} : { 'user-agent': userAgent }),
    },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
  });
}

function asPerson(
  app: App,
  token: string,
  method: 'GET' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

async function auditActions(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('audit_events')
    .select(['action', 'actor_type', 'authentication_mode', 'metadata'])
    .where('action', 'in', [
      'organization.agent_access_changed',
      'connected_app.first_used',
      'connected_app.disconnected',
    ])
    .orderBy('created_at')
    .execute();
}

describe('agent access', () => {
  // Off stops every agent wherever it resolves the organization —
  // the MCP server and the HTTP API alike — and never a person.
  it('turns agent access off for connected apps and claimed agents, never for people', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph } = await insertPeople(runtime);
      const app = await buildAccessApp(runtime);
      const orgId = graph.organization.id;
      const accessUrl = `/v1/organizations/${orgId}/agent-access`;
      const workspacesUrl = `/v1/organizations/${orgId}/workspaces`;

      expect(
        (await asPerson(app, 'member', 'PUT', accessUrl, { enabled: false }))
          .statusCode,
      ).toBe(403);
      const off = await asPerson(app, 'admin', 'PUT', accessUrl, {
        enabled: false,
      });
      expect(off.statusCode, off.body).toBe(200);
      expect(off.json()).toEqual({ enabled: false });

      const mcp = await mcpToolsList(app, 'admin-app');
      expect(mcp.statusCode).toBe(403);
      expect(mcp.json()).toMatchObject({ code: 'AGENT_ACCESS_DISABLED' });
      const agent = await asPerson(app, 'agent', 'GET', workspacesUrl);
      expect(agent.statusCode).toBe(403);
      expect(agent.json()).toMatchObject({ code: 'AGENT_ACCESS_DISABLED' });
      expect(
        (await asPerson(app, 'admin', 'GET', workspacesUrl)).statusCode,
      ).toBe(200);

      await asPerson(app, 'admin', 'PUT', accessUrl, { enabled: true });
      expect((await mcpToolsList(app, 'admin-app')).statusCode).toBe(200);
      expect(
        (await auditActions(runtime))
          .filter((row) => row.action === 'organization.agent_access_changed')
          .map((row) => [row.actor_type, row.metadata]),
      ).toEqual([
        ['user', { enabled: false }],
        ['user', { enabled: true }],
      ]);
      await app.close();
    });
  }, 120_000);

  // Each person sees their own connections, an Admin all of
  // them; disconnecting refuses the authorization itself, not just its row.
  it('lists connected apps by role, and a disconnected one is refused for good', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, member } = await insertPeople(runtime);
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'user_access_other',
        userEmail: 'access-other@example.com',
        orgExternalAuthId: 'org_access_other',
      });
      await runtime.db
        .insertInto('connected_app_authorizations')
        .values({
          org_id: other.organization.id,
          user_id: other.user.id,
          consent_ref: 'consent_other_org',
          client_ref: 'client_other_org',
          interface: 'mcp',
        })
        .execute();
      const app = await buildAccessApp(runtime);
      const orgId = graph.organization.id;
      const listUrl = `/v1/organizations/${orgId}/connected-apps`;

      expect((await mcpToolsList(app, 'admin-app')).statusCode).toBe(200);
      expect(
        (await mcpToolsList(app, 'member-cli', 'agentrail-cli/0.1.0-dev.1'))
          .statusCode,
      ).toBe(200);

      const mine = await asPerson(app, 'member', 'GET', listUrl);
      expect(mine.json()).toMatchObject({
        items: [
          {
            appName: 'App for client_consent_member',
            clientId: 'client_consent_member',
            interface: 'cli',
            user: { id: member.id },
          },
        ],
        nextCursor: null,
      });
      // On their own page, an Admin asks for their own connections only.
      const adminsOwn = await asPerson(
        app,
        'admin',
        'GET',
        `${listUrl}?mine=true`,
      );
      expect(
        adminsOwn
          .json<{ items: { user: { id: string } }[] }>()
          .items.map((item) => item.user.id),
      ).toEqual([graph.user.id]);
      const all = await asPerson(app, 'admin', 'GET', listUrl);
      const { items } = all.json<{
        items: { id: string; user: { id: string } }[];
      }>();
      expect(items.map((item) => item.user.id).sort()).toEqual(
        [graph.user.id, member.id].sort(),
      );
      const adminApp = items.find((item) => item.user.id === graph.user.id);
      const memberApp = items.find((item) => item.user.id === member.id);
      const otherOrgApp = await runtime.db
        .selectFrom('connected_app_authorizations')
        .select('id')
        .where('consent_ref', '=', 'consent_other_org')
        .executeTakeFirstOrThrow();

      for (const [token, id] of [
        ['member', adminApp?.id],
        ['admin', otherOrgApp.id],
      ] as const) {
        const refused = await asPerson(
          app,
          token,
          'DELETE',
          `${listUrl}/${String(id)}`,
        );
        expect(refused.statusCode, `${token} ${String(id)}`).toBe(404);
      }
      const disconnected = await asPerson(
        app,
        'member',
        'DELETE',
        `${listUrl}/${String(memberApp?.id)}`,
      );
      expect(disconnected.statusCode, disconnected.body).toBe(200);
      expect(
        (await mcpToolsList(app, 'member-cli', 'agentrail-cli/0.1.0-dev.1'))
          .statusCode,
      ).toBe(401);
      expect(
        (await asPerson(app, 'member', 'GET', listUrl)).json(),
      ).toMatchObject({ items: [] });

      expect(
        (await auditActions(runtime)).map((row) => [
          row.action,
          row.authentication_mode,
        ]),
      ).toEqual([
        ['connected_app.first_used', 'connected_app'],
        ['connected_app.first_used', 'connected_app'],
        ['connected_app.disconnected', 'direct_user'],
      ]);
      await app.close();
    });
  }, 120_000);

  // The web app's setup instructions name this deployment's own servers, so
  // a person never copies a URL that points somewhere else.
  it("tells people how to connect from the deployment's own settings", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await insertPeople(runtime);
      const configured = await buildAccessApp(runtime);
      const setup = await asPerson(
        configured,
        'member',
        'GET',
        '/v1/agent-setup',
      );
      expect(setup.statusCode, setup.body).toBe(200);
      expect(setup.json()).toEqual({
        mcpUrl: 'https://mcp.test/mcp',
        readOnlyMcpUrl: 'https://mcp.test/mcp/readonly',
        cliEnvironment: 'dev',
      });
      await configured.close();

      const without = await buildAccessApp(runtime, { mcp: false });
      expect(
        (await asPerson(without, 'member', 'GET', '/v1/agent-setup')).json(),
      ).toEqual({ mcpUrl: null, readOnlyMcpUrl: null, cliEnvironment: null });
      await without.close();
    });
  }, 120_000);

  // A name WorkOS cannot give must not refuse the app, only go unshown. The
  // last use is shown so a person can tell a live connection from a
  // forgotten one, and is written at most every five minutes, as every MCP
  // request passes here.
  it('records an app WorkOS cannot name, and its last use at most every five minutes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph } = await insertPeople(runtime);
      let clock = new Date('2026-10-05T00:10:00.000Z');
      const app = await buildAccessApp(runtime, { now: () => clock });
      const listUrl = `/v1/organizations/${graph.organization.id}/connected-apps`;
      const listed = async () =>
        (await asPerson(app, 'member', 'GET', listUrl)).json<{
          items: { appName: string | null; lastUsedAt: string }[];
        }>().items;

      const first = await mcpToolsList(app, 'unnamed-app');
      expect(first.statusCode, first.body).toBe(200);
      expect(await listed()).toMatchObject([
        {
          appName: null,
          clientId: 'client_consent_unnamed',
          lastUsedAt: '2026-10-05T00:10:00.000Z',
        },
      ]);

      for (const [at, lastUsedAt] of [
        ['2026-10-05T00:14:00.000Z', '2026-10-05T00:10:00.000Z'],
        ['2026-10-05T00:16:00.000Z', '2026-10-05T00:16:00.000Z'],
      ] as const) {
        clock = new Date(at);
        expect((await mcpToolsList(app, 'unnamed-app')).statusCode).toBe(200);
        expect((await listed())[0]?.lastUsedAt, at).toBe(lastUsedAt);
      }
      await app.close();
    });
  }, 120_000);
});
