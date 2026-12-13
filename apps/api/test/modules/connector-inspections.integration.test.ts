import {
  PLUGIN_MCP_SURFACE_HEADER,
  pluginDetailSchema,
  simulationInspectionAssignmentSchema,
  type SimulationInspectionReport,
} from '@agentrail/contracts';
import { mintSimulationRunnerStamp } from '@agentrail/simulation-tokens';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createConnectorInspectionRunnerService } from '../../src/modules/connector-inspections/index.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * A plugin's submission check at both of its boundaries: a member asks for
 * one and reads it, a runner claims it, is handed the decrypted test login,
 * and reports what it read, which the API scores and keeps; a client the
 * runner registered is kept encrypted and handed to the next check. Another
 * workspace never reads it. Every account and secret is made up.
 */

const NOW = new Date('2026-11-12T10:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const RUNNER = 'runner-a/boot-1';
const SERVER = 'https://mcp.ledgerline.test/mcp';
const ISSUER = 'https://auth.ledgerline.test';
const PASSWORD = 'a-made-up-password';
const CLIENT_SECRET = 'a-made-up-client-secret';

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
    publicUrl: 'https://api.agentrail.test',
  },
};

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-connector-inspections',
    tokenId: 'token-connector-inspections',
    issuedAt: new Date('2026-11-12T09:00:00.000Z'),
    expiresAt: new Date('2026-11-12T11:00:00.000Z'),
  };
}

const stamp = () => ({
  'x-argus-runner-stamp': mintSimulationRunnerStamp({
    secret: config.simulations?.runnerSecret ?? '',
    runnerId: RUNNER,
    issuedAt: new Date(),
  }),
});

describe('connector inspections', () => {
  it('runs a member’s check on a runner, scores it, and shows it to nobody else', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-inspection-user',
        orgExternalAuthId: 'external-inspection-org',
      });
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-inspection-other-user',
        orgExternalAuthId: 'external-inspection-other-org',
      });
      const surface = await runtime.db
        .insertInto('brand_entities')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          kind: 'mcp_server',
          key: SERVER,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const entity = (kind: 'website' | 'docs' | 'web_app', key: string) =>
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
      await entity('website', 'ledgerline.test/');
      const docs = await entity('docs', 'ledgerline.test/docs');
      const webApp = await entity('web_app', 'app.ledgerline.test');
      // Key pages: on the docs, one the check reads and a support address
      // that is no web page, which a runner is never handed; on the
      // signed-in web app, a section an explore mapped, which is never the
      // customer's support page.
      await runtime.db
        .insertInto('brand_facts')
        .values(
          [
            {
              entityId: docs.id,
              value: {
                url: 'https://ledgerline.test/privacy',
                purpose: 'Privacy policy',
              },
            },
            {
              entityId: docs.id,
              value: {
                url: 'mailto:support@ledgerline.test',
                purpose: 'Support',
              },
            },
            {
              entityId: webApp.id,
              value: {
                url: 'https://app.ledgerline.test/help',
                purpose: 'Help and support for your account',
              },
            },
          ].map(({ entityId, value }) => ({
            org_id: graph.organization.id,
            workspace_id: graph.workspace.id,
            entity_id: entityId,
            attribute: 'key_page' as const,
            value: JSON.stringify(value),
            status: 'live' as const,
            status_changed_at: NOW,
          })),
        )
        .execute();
      const plugin = await runtime.db
        .insertInto('plugins')
        .values({
          org_id: graph.organization.id,
          workspace_id: graph.workspace.id,
          name: 'Ledgerline',
          platform: 'chatgpt',
          mcp_surface_id: surface.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      let signedIn = graph;
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve(
              principal({
                externalAuthUserId: signedIn.user.external_auth_id,
                externalAuthOrgId: signedIn.organization.external_auth_id ?? '',
              }),
            ),
        },
        externalAuth: createExternalAuthStub(),
        now: () => NOW,
      };
      // Storing the test login asks for getting in and discovery after its
      // commit.
      const inngestClient = new Inngest({ id: 'argus-api-test' });
      vi.spyOn(inngestClient, 'send').mockResolvedValue({ ids: [] });
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        inngestClient,
        inngestFunctions: [],
        authTenant,
      });
      const base = `/v1/workspaces/${graph.workspace.id}/plugins/${plugin.id}/inspections`;

      // The test account is an Admin's to save.
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'admin' })
        .where('id', '=', graph.membership.id)
        .execute();
      const saved = await app.inject({
        method: 'PUT',
        url: `/v1/workspaces/${graph.workspace.id}/test-credentials/${surface.id}`,
        headers: AUTHORIZATION,
        payload: {
          kind: 'login',
          login: 'reviewer@ledgerline.test',
          secret: PASSWORD,
          signInUrl: SERVER,
        },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', graph.membership.id)
        .execute();

      // A member runs it; asking again while it waits is the same check.
      const requested = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
      });
      expect(requested.statusCode, requested.body).toBe(201);
      const { id } = requested.json<{ id: string }>();
      const again = await app.inject({
        method: 'POST',
        url: base,
        headers: AUTHORIZATION,
      });
      expect(again.statusCode).toBe(200);
      expect(again.json()).toMatchObject({ id, state: 'queued' });

      const claim = async () => {
        const claimed = await app.inject({
          method: 'POST',
          url: '/internal/simulations/claim',
          headers: stamp(),
          payload: { runnerId: RUNNER, capacity: 2, canInspect: true },
        });
        expect(claimed.statusCode, claimed.body).toBe(200);
        const [assignment] = claimed.json<{ inspections: unknown[] }>()
          .inspections;
        return simulationInspectionAssignmentSchema.parse(assignment);
      };
      const assignment = await claim();
      expect(assignment).toMatchObject({
        inspectionId: id,
        serverUrl: SERVER,
        credential: {
          kind: 'login',
          login: 'reviewer@ledgerline.test',
          password: PASSWORD,
        },
        clients: [],
        clientMetadataUrl:
          'https://api.agentrail.test/connector-inspections/client.json',
        pages: [
          'https://ledgerline.test/',
          'https://ledgerline.test/privacy',
          'https://mcp.ledgerline.test/.well-known/openai-apps-challenge',
        ],
      });

      const report: SimulationInspectionReport = {
        runnerId: RUNNER,
        inspectionId: id,
        outcome: 'inspected',
        challenge: { status: 401, headers: [] },
        metadata: [],
        registration: { kind: 'registered', status: 201 },
        registeredClient: {
          issuer: ISSUER,
          clientId: 'client-from-registration',
          clientSecret: CLIENT_SECRET,
        },
        mcp: [
          {
            method: 'initialize',
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'ledgerline', version: '1.0.0' },
            },
          },
          {
            method: 'tools/list',
            result: {
              tools: [
                {
                  name: 'list_invoices',
                  description: 'Lists invoices.',
                  inputSchema: { type: 'object' },
                  annotations: { readOnlyHint: true, destructiveHint: false },
                },
              ],
            },
          },
        ],
        pages: [
          { url: 'https://ledgerline.test/', status: 200, nonEmpty: true },
        ],
      };
      const reported = await app.inject({
        method: 'POST',
        url: '/internal/simulations/inspections/report',
        headers: stamp(),
        payload: report,
      });
      expect(reported.json()).toEqual({ kind: 'recorded' });

      const read = await app.inject({
        method: 'GET',
        url: `${base}/${id}`,
        headers: AUTHORIZATION,
      });
      expect(read.statusCode, read.body).toBe(200);
      const body = read.json<{
        state: string;
        results: { id: string; state: string }[];
      }>();
      expect(body.state).toBe('finished');
      expect(body.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'tool-catch-all', state: 'passed' }),
          expect.objectContaining({
            id: 'domain-verification',
            state: 'couldnt_check',
          }),
        ]),
      );
      const listed = await app.inject({
        method: 'GET',
        url: base,
        headers: AUTHORIZATION,
      });
      expect(listed.json<{ items: unknown[] }>().items).toHaveLength(1);

      // The registered client is kept encrypted, and the next check uses it.
      const kept = await runtime.db
        .selectFrom('connector_oauth_clients')
        .select(['client_id', 'client_secret'])
        .execute();
      expect(kept).toHaveLength(1);
      expect(kept[0]?.client_secret).not.toContain(CLIENT_SECRET);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: base,
            headers: AUTHORIZATION,
          })
        ).statusCode,
      ).toBe(201);
      expect((await claim()).clients).toEqual([
        {
          issuer: ISSUER,
          clientId: 'client-from-registration',
          clientSecret: CLIENT_SECRET,
        },
      ]);

      // Another organization reads it neither under its own workspace nor ours.
      signedIn = other;
      for (const url of [
        `/v1/workspaces/${other.workspace.id}/plugins/${plugin.id}/inspections/${id}`,
        `${base}/${id}`,
      ]) {
        const refused = await app.inject({
          method: 'GET',
          url,
          headers: AUTHORIZATION,
        });
        expect(refused.statusCode, url).toBe(404);
      }
      await app.close();
    });
  });

  it('ends a check whose login will not decrypt, and the sweep ends silent and unclaimed ones', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-inspection-sweep-user',
        orgExternalAuthId: 'external-inspection-sweep-org',
      });
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const surface = await runtime.db
        .insertInto('brand_entities')
        .values({ ...scope, kind: 'mcp_server', key: SERVER })
        .returning('id')
        .executeTakeFirstOrThrow();
      // A saved login whose secret no longer decrypts under the key.
      await runtime.db
        .insertInto('simulation_test_credentials')
        .values({
          ...scope,
          surface_entity_id: surface.id,
          kind: 'login',
          login: 'reviewer@ledgerline.test',
          secret: 'not-a-ciphertext',
          sign_in_url: SERVER,
          created_by: graph.user.id,
        })
        .execute();
      const plugin = (name: string) =>
        runtime.db
          .insertInto('plugins')
          .values({
            ...scope,
            name,
            platform: 'claude',
            mcp_surface_id: surface.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      const queue = async (pluginId: string, createdAt: Date) =>
        (
          await runtime.db
            .insertInto('connector_inspections')
            .values({
              ...scope,
              plugin_id: pluginId,
              requested_by: graph.user.id,
              platform: 'claude',
              server_url: SERVER,
              surface_id: surface.id,
              created_at: createdAt,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;
      const outcomeOf = async (id: string) =>
        runtime.db
          .selectFrom('connector_inspections')
          .select(['state', 'outcome'])
          .where('id', '=', id)
          .executeTakeFirstOrThrow();
      let clock = NOW;
      const failures: Error[] = [];
      const inspections = createConnectorInspectionRunnerService({
        database: runtime.db,
        leaseSeconds: 60,
        tokenKey: Buffer.alloc(32, 7),
        clientMetadataUrl: null,
        answerPage: undefined,
        reportFailure: (error) => failures.push(error),
        now: () => clock,
      });

      const undecryptable = await queue((await plugin('A')).id, NOW);
      expect(
        await inspections.claim({ runnerId: RUNNER, capacity: 1 }),
      ).toEqual([]);
      expect(await outcomeOf(undecryptable)).toEqual({
        state: 'could_not_run',
        outcome: 'credential_unavailable',
      });
      expect(failures.map((error) => error.name)).toEqual([
        'TokenDecryptError',
      ]);

      // A claimed check whose runner went quiet, and one nobody took.
      await runtime.db
        .deleteFrom('simulation_test_credentials')
        .where('surface_entity_id', '=', surface.id)
        .execute();
      const silent = await queue((await plugin('B')).id, NOW);
      expect(
        await inspections.claim({ runnerId: RUNNER, capacity: 1 }),
      ).toHaveLength(1);
      const unclaimed = await queue(
        (await plugin('C')).id,
        new Date(NOW.getTime() - 31 * 60_000),
      );
      clock = new Date(NOW.getTime() + 2 * 60_000);
      expect(await inspections.expireDeadLeases()).toEqual({
        silent: [silent],
        unclaimed: [unclaimed],
      });
      expect(await outcomeOf(silent)).toEqual({
        state: 'could_not_run',
        outcome: 'runner_silent',
      });
      expect(await outcomeOf(unclaimed)).toEqual({
        state: 'could_not_run',
        outcome: 'unclaimed',
      });
    });
  });

  it('keeps a report whose server listed text PostgreSQL cannot hold', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-inspection-text-user',
        orgExternalAuthId: 'external-inspection-text-org',
      });
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const plugin = await runtime.db
        .insertInto('plugins')
        .values({ ...scope, name: 'Ledgerline', platform: 'claude' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const { id } = await runtime.db
        .insertInto('connector_inspections')
        .values({
          ...scope,
          plugin_id: plugin.id,
          requested_by: graph.user.id,
          platform: 'claude',
          server_url: SERVER,
          state: 'running',
          runner_id: RUNNER,
          lease_expires_at: new Date(Date.now() + 60_000),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.reject(new Error('unused')),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });

      // A NUL and half an emoji, as JSON carries them: the runner's route
      // takes them as the server sent them.
      const report: SimulationInspectionReport = {
        runnerId: RUNNER,
        inspectionId: id,
        outcome: 'inspected',
        challenge: { status: 401, headers: [] },
        metadata: [],
        registration: { kind: 'registered', status: 201 },
        registeredClient: {
          issuer: ISSUER,
          clientId: 'client\u0000one',
          clientSecret: null,
        },
        mcp: [
          {
            method: 'initialize',
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'ledgerline', version: '1.0.0' },
            },
          },
          {
            method: 'tools/list',
            result: {
              tools: [
                {
                  name: 'list_invoices',
                  title: 'Invoices \ud83d',
                  description: 'Lists invoices.\u0000',
                  inputSchema: { type: 'object' },
                  annotations: { readOnlyHint: true, 'note\u0000': 'x' },
                },
              ],
            },
          },
        ],
        pages: [],
      };
      const reported = await app.inject({
        method: 'POST',
        url: '/internal/simulations/inspections/report',
        headers: stamp(),
        payload: report,
      });
      // Fails if someone writes the report as the server sent it: jsonb
      // refuses both, the check fails its report on every retry, and it
      // stays running, holding its plugin and its runner's slot.
      expect(reported.statusCode, reported.body).toBe(200);
      expect(reported.json()).toEqual({ kind: 'recorded' });
      const kept = await runtime.db
        .selectFrom('connector_inspections')
        .select(['state', 'tools'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      expect(kept).toMatchObject({
        state: 'finished',
        tools: [
          {
            name: 'list_invoices',
            title: 'Invoices \uFFFD',
            description: 'Lists invoices.\uFFFD',
            annotations: { readOnlyHint: true, 'note\uFFFD': 'x' },
          },
        ],
      });
      expect(
        await runtime.db
          .selectFrom('connector_oauth_clients')
          .select('client_id')
          .execute(),
      ).toEqual([{ client_id: 'client\uFFFDone' }]);
      await app.close();
    });
  });

  it('lets an Admin, and no one else, choose a Brand Vault MCP server for the plugin', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-inspection-surface-user',
        orgExternalAuthId: 'external-inspection-surface-org',
      });
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const entity = (kind: 'mcp_server' | 'website', key: string) =>
        runtime.db
          .insertInto('brand_entities')
          .values({ ...scope, kind, key })
          .returning('id')
          .executeTakeFirstOrThrow();
      const server = await entity('mcp_server', SERVER);
      const website = await entity('website', 'ledgerline.test/');
      const plugin = await runtime.db
        .insertInto('plugins')
        .values({ ...scope, name: 'Ledgerline', platform: 'chatgpt' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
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
      const choose = (surfaceId: string) =>
        app.inject({
          method: 'PUT',
          url: `/v1/workspaces/${graph.workspace.id}/plugins/${plugin.id}/mcp-surface`,
          headers: { ...AUTHORIZATION, [PLUGIN_MCP_SURFACE_HEADER]: 'true' },
          payload: { surfaceId },
        });

      expect((await choose(server.id)).statusCode).toBe(403);
      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'admin' })
        .where('id', '=', graph.membership.id)
        .execute();
      // Only one of the workspace's MCP servers can be the plugin's.
      expect((await choose(website.id)).statusCode).toBe(404);
      const chosen = await choose(server.id);
      expect(chosen.statusCode, chosen.body).toBe(200);
      expect(chosen.json()).toMatchObject({
        mcpSurface: {
          id: server.id,
          url: SERVER,
          linked: true,
          credential: null,
        },
      });
      // Fails if someone sends the server to a reader that did not ask for
      // it: a tab still running a build from before it parses the plugin
      // with a strict schema, and would refuse every read after the API
      // deploys.
      const unasked = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}/plugins/${plugin.id}`,
        headers: AUTHORIZATION,
      });
      expect(unasked.statusCode, unasked.body).toBe(200);
      expect(
        pluginDetailSchema
          .omit({ mcpSurface: true })
          .strict()
          .safeParse(unasked.json()).success,
      ).toBe(true);
      await app.close();
    });
  });

  it('refuses a check of a server at a private or local address before queuing it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-inspection-private-user',
        orgExternalAuthId: 'external-inspection-private-org',
      });
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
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
      for (const serverUrl of [
        'http://169.254.169.254/mcp',
        'http://localhost:8080/mcp',
        'http://[fd00::1]/mcp',
      ]) {
        const surface = await runtime.db
          .insertInto('brand_entities')
          .values({ ...scope, kind: 'mcp_server', key: serverUrl })
          .returning('id')
          .executeTakeFirstOrThrow();
        const plugin = await runtime.db
          .insertInto('plugins')
          .values({
            ...scope,
            name: serverUrl,
            platform: 'claude',
            mcp_surface_id: surface.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const asked = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${graph.workspace.id}/plugins/${plugin.id}/inspections`,
          headers: AUTHORIZATION,
        });
        expect([serverUrl, asked.statusCode]).toEqual([serverUrl, 400]);
        expect(asked.json()).toMatchObject({
          code: 'INSPECTION_ADDRESS_PRIVATE',
        });
      }
      expect(
        await runtime.db
          .selectFrom('connector_inspections')
          .select('id')
          .execute(),
      ).toEqual([]);
      await app.close();
    });
  });
});
