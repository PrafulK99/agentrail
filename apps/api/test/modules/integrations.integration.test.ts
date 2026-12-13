import type { DatabaseRuntime } from '@agentrail/db';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';
import { buildApp } from '../../src/app.js';
import {
  createAuthEventService,
  OrganizationDeletionNotAnnouncedError,
  type AuthEventReceived,
} from '../../src/modules/auth-events/service.js';
import { createIntegrationSystemService } from '../../src/modules/integrations/index.js';
import {
  decryptToken,
  encryptToken,
} from '../../src/modules/integrations/token-cipher.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import {
  IntegrationRemoveUnavailableError,
  type IntegrationVendor,
  type VendorAccess,
  type VendorConnectOutcome,
} from '../../src/ports/integration-vendor.js';
import {
  createWorkspaceService,
  WorkspaceDeletionNotAnnouncedError,
} from '../../src/modules/workspaces/service.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { principalOf } from '../support/feedback-app.js';

// Connecting, listing and disconnecting through the API on a real database.
// The vendor is a stand-in
// behind the port: what is proven here is what Argus stores and answers.

const TOKEN_KEY = Buffer.alloc(32, 9);
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

/** A Slack that answers what the test says and records what it was asked. */
function standInSlack() {
  const calls: string[] = [];
  const vendor = {
    outcome: {
      kind: 'connected',
      externalId: 'T9TK3CUKW',
      externalName: 'Acme',
      paused: false,
      credentials: { accessToken: 'xoxb-acme-bot-token' },
    } as VendorConnectOutcome,
    removeFails: false,
    access: { state: 'live' } as VendorAccess,
  };
  const slack: IntegrationVendor = {
    provider: 'slack',
    connectLink: ({ state }) =>
      `https://slack.test/authorize?state=${encodeURIComponent(state)}`,
    completeConnect: () => {
      calls.push('completeConnect');
      return Promise.resolve(vendor.outcome);
    },
    remove: (connection) => {
      calls.push(`remove:${connection.credentials.accessToken ?? ''}`);
      return vendor.removeFails
        ? Promise.reject(
            new IntegrationRemoveUnavailableError(
              'slack',
              'Removing the Agentrail app from Slack failed: Slack answered 503',
              { status: 503 },
            ),
          )
        : Promise.resolve('removed');
    },
    checkAccess: (connection) => {
      calls.push(`check:${connection.credentials.accessToken ?? ''}`);
      return Promise.resolve(vendor.access);
    },
    verifyWebhook: () => ({ kind: 'ignored' }),
  };
  return { slack, vendor, calls };
}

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
  integrations: {
    tokenKey: TOKEN_KEY,
    webAppUrl: 'https://app.test',
    requestTimeoutMs: 1_000,
    slack: { clientId: 'id', clientSecret: 'secret', signingSecret: 'sign' },
  },
};

async function integrationsApp(runtime: DatabaseRuntime, signedIn: Graph) {
  const state = { principal: principalOf(signedIn) };
  const standIn = standInSlack();
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(state.principal),
    },
    externalAuth: createExternalAuthStub(),
  };
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant,
    integrationVendors: { slack: standIn.slack },
  });

  function connectLink(workspaceId: string, body?: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/integrations/slack/connect-link`,
      headers: AUTHORIZATION,
      ...(body === undefined ? {} : { payload: body }),
    });
  }

  /** The connect link's signed state: an Admin opened the link. */
  async function startConnect(
    workspaceId: string,
    body?: Record<string, unknown>,
  ) {
    const link = await connectLink(workspaceId, body);
    expect(link.statusCode, link.body).toBe(200);
    return new URL(link.json<{ url: string }>().url).searchParams.get('state');
  }

  /** Slack sent the Admin back with a code. */
  function finishConnect(workspaceId: string, signed: string | null) {
    return app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/integrations/slack/callback`,
      headers: AUTHORIZATION,
      payload: { state: signed, code: 'slack-code' },
    });
  }

  async function connect(workspaceId: string) {
    return finishConnect(workspaceId, await startConnect(workspaceId));
  }

  function list(workspaceId: string) {
    return app.inject({
      method: 'GET',
      url: `/v1/workspaces/${workspaceId}/integrations`,
      headers: AUTHORIZATION,
    });
  }

  function disconnect(workspaceId: string, connectionId: string) {
    return app.inject({
      method: 'DELETE',
      url: `/v1/workspaces/${workspaceId}/integrations/${connectionId}`,
      headers: AUTHORIZATION,
    });
  }

  return {
    app,
    state,
    standIn,
    connectLink,
    startConnect,
    finishConnect,
    connect,
    list,
    disconnect,
  };
}

/**
 * Slack's `conversations.list` answering with these public channels, in
 * place of slack.com: the messenger `buildApp` makes has Slack's own origin,
 * so no local server can stand in. Every other request goes out as it would.
 */
function slackListsChannels(
  channels: readonly { readonly id: string; readonly name: string }[],
) {
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url =
      input instanceof Request ? input.url : new URL(input.toString()).href;
    return url.startsWith('https://slack.com/api/conversations.list')
      ? Promise.resolve(
          Response.json({
            ok: true,
            channels,
            response_metadata: { next_cursor: '' },
          }),
        )
      : realFetch(input, init);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

function rows(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('integration_connections')
    .selectAll()
    .orderBy('created_at')
    .execute();
}

describe('integrations', () => {
  it('connects Slack, renews it on the same row, and stores the token encrypted', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-priya',
        orgExternalAuthId: 'external-integrations-acme',
      });
      const { startConnect, finishConnect, list } = await integrationsApp(
        runtime,
        acme,
      );
      const ws = acme.workspace.id;
      // Two Admins open the connect link before either finishes.
      const [firstState, secondState] = [
        await startConnect(ws),
        await startConnect(ws),
      ];

      const first = await finishConnect(ws, firstState);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({
        result: 'connected',
        connection: { accountName: 'Acme', status: 'connected' },
      });
      // Fails if someone renews by inserting a second row, or refuses the
      // account the workspace already holds.
      expect((await finishConnect(ws, secondState)).statusCode).toBe(200);
      const stored = await rows(runtime);
      expect(stored).toHaveLength(1);
      // Fails if someone stores the token as it is.
      expect(stored[0]?.access_token).not.toContain('xoxb-acme-bot-token');

      const page = await list(ws);
      expect(page.statusCode, page.body).toBe(200);
      // Fails if someone adds a token field to the response.
      expect(page.body).not.toContain('access_token');
      expect(page.body).not.toContain('xoxb');
      // Fails if someone sends audit facts to the page: who connected it and
      // when are for the audit log and the admin panel, not every member.
      expect(page.body).not.toContain(acme.user.email);
      expect(page.body).not.toContain('createdAt');
    });
  });

  // Fails if someone stops signing the page into the state or answering it
  // from the callback, on either answer (the browser lands on its default
  // page, and a GitHub non-owner's request is shown nowhere), answers one a
  // link never asked for, or lets the body name a page off the list.
  it('returns the callback to the page its connect link named, and refuses a page off the list', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-return-priya',
        orgExternalAuthId: 'external-integrations-return-acme',
      });
      const { connectLink, startConnect, finishConnect, standIn } =
        await integrationsApp(runtime, acme);
      const ws = acme.workspace.id;

      const offList = await connectLink(ws, { returnTo: '/integrations' });
      expect(offList.statusCode, offList.body).toBe(400);

      const plain = await startConnect(ws);
      const toSetup = await startConnect(ws, { returnTo: '/journeys/setup' });

      // An install someone without the right to approve it asked for.
      const connectedOutcome = standIn.vendor.outcome;
      standIn.vendor.outcome = { kind: 'awaiting_owner_approval' };
      const requested = await finishConnect(ws, plain);
      expect(requested.statusCode, requested.body).toBe(200);
      expect(requested.json()).toEqual({
        result: 'awaiting_owner_approval',
        provider: 'slack',
      });
      const requestedToSetup = await finishConnect(ws, toSetup);
      expect(requestedToSetup.statusCode, requestedToSetup.body).toBe(200);
      expect(requestedToSetup.json()).toEqual({
        result: 'awaiting_owner_approval',
        provider: 'slack',
        returnTo: '/journeys/setup',
      });
      standIn.vendor.outcome = connectedOutcome;

      const first = await finishConnect(ws, plain);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).not.toHaveProperty('returnTo');

      const second = await finishConnect(ws, toSetup);
      expect(second.statusCode, second.body).toBe(200);
      expect(second.json()).toMatchObject({
        result: 'connected',
        returnTo: '/journeys/setup',
      });
    });
  });

  it("refuses an account another organization holds, without naming it, and hides each organization's connections from the other", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-acme-admin',
        orgExternalAuthId: 'external-integrations-acme-org',
      });
      const globex = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-globex-admin',
        orgExternalAuthId: 'external-integrations-globex-org',
      });
      const harness = await integrationsApp(runtime, acme);
      const connected = await harness.connect(acme.workspace.id);
      const connectionId = connected.json<{ connection: { id: string } }>()
        .connection.id;

      harness.state.principal = principalOf(globex);
      const taken = await harness.connect(globex.workspace.id);
      // Fails if someone drops the one-organization check or the index.
      expect(taken.statusCode, taken.body).toBe(409);
      // Fails if someone names the other organization in the refusal.
      expect(taken.body).not.toContain(acme.organization.id);
      expect(taken.body).not.toContain(acme.organization.name);

      // Fails if someone drops the org_id filter from a read or a write.
      const theirs = await harness.list(globex.workspace.id);
      expect(theirs.body).not.toContain(connectionId);
      const across = await harness.disconnect(
        globex.workspace.id,
        connectionId,
      );
      expect(across.statusCode).toBe(404);
      // Nor can Globex name Acme's workspace in the path.
      expect((await harness.list(acme.workspace.id)).statusCode).toBe(404);
      expect((await rows(runtime))[0]?.status).toBe('connected');
    });
  });

  it('keeps one connection per vendor in a workspace, and one workspace per vendor account', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-per-workspace',
        orgExternalAuthId: 'external-integrations-per-workspace-org',
      });
      const identity = await workspaceBuilder({
        orgId: acme.organization.id,
        createdBy: acme.user.id,
        name: 'Acme Identity',
      }).insert(runtime.db);
      const harness = await integrationsApp(runtime, acme);
      const payments = acme.workspace.id;
      // A page opened before Acme Payments connected its Slack.
      const staleState = await harness.startConnect(payments);
      const connected = await harness.connect(payments);
      const connectionId = connected.json<{ connection: { id: string } }>()
        .connection.id;

      // Fails if someone drops the check before the redirect: the Admin
      // would approve at Slack only to be refused on the way back.
      const again = await harness.connectLink(payments);
      expect(again.statusCode, again.body).toBe(409);
      // Fails if someone drops the check under lock, or its index: the stale
      // page brings back another Slack workspace for the same workspace.
      harness.standIn.vendor.outcome = {
        kind: 'connected',
        externalId: 'T0OTHERSLACK',
        externalName: 'Acme Other',
        paused: false,
        credentials: { accessToken: 'xoxb-other-bot-token' },
      };
      const second = await harness.finishConnect(payments, staleState);
      expect(second.statusCode, second.body).toBe(409);
      expect(second.body).toContain('Disconnect it first');

      // Acme Identity is its own workspace, but it never connects Acme
      // Payments' Slack, even in the same organization.
      harness.standIn.vendor.outcome = {
        kind: 'connected',
        externalId: 'T9TK3CUKW',
        externalName: 'Acme',
        paused: false,
        credentials: { accessToken: 'xoxb-acme-bot-token' },
      };
      const shared = await harness.connect(identity.id);
      expect(shared.statusCode, shared.body).toBe(409);
      expect(shared.body).toContain('another Agentrail workspace');
      // It connects a Slack of its own.
      harness.standIn.vendor.outcome = {
        kind: 'connected',
        externalId: 'T0OTHERSLACK',
        externalName: 'Acme Other',
        paused: false,
        credentials: { accessToken: 'xoxb-other-bot-token' },
      };
      expect((await harness.connect(identity.id)).statusCode).toBe(200);
      const live = await runtime.db
        .selectFrom('integration_connections')
        .select(['workspace_id', 'external_id'])
        .where('status', '<>', 'disconnected')
        .orderBy('created_at')
        .execute();
      expect(live).toEqual([
        { workspace_id: payments, external_id: 'T9TK3CUKW' },
        { workspace_id: identity.id, external_id: 'T0OTHERSLACK' },
      ]);

      // Fails if someone drops the workspace_id filter: Acme Identity's page
      // and Disconnect never reach Acme Payments' connection, nor ask Slack
      // to remove its app.
      expect((await harness.list(identity.id)).body).not.toContain(
        connectionId,
      );
      expect(
        (await harness.disconnect(identity.id, connectionId)).statusCode,
      ).toBe(404);
      expect(
        harness.standIn.calls.filter((call) => call.startsWith('remove:')),
      ).toEqual([]);
    });
  });

  it("ends a deleted workspace's connections only, after its deletion commits, and reports one it could not announce", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-workspace-deleted',
        orgExternalAuthId: 'external-integrations-workspace-deleted-org',
      });
      const identity = await workspaceBuilder({
        orgId: acme.organization.id,
        createdBy: acme.user.id,
        name: 'Acme Identity',
      }).insert(runtime.db);
      const harness = await integrationsApp(runtime, acme);
      await harness.connect(identity.id);
      harness.standIn.vendor.outcome = {
        kind: 'connected',
        externalId: 'T0PAYMENTS',
        externalName: 'Acme Payments',
        paused: false,
        credentials: { accessToken: 'xoxb-payments-bot-token' },
      };
      await harness.connect(acme.workspace.id);

      const announced: { orgId: string; workspaceId: string }[] = [];
      const reported: Error[] = [];
      const workspaces = (failing: boolean) =>
        createWorkspaceService({
          database: runtime.db,
          rawPipeline: {
            queueConfigured: false,
            clickhouseConfigured: false,
            queueOnlyEnabled: false,
          },
          integrations: {
            publisher: {
              workspaceDeleted: (scope) => {
                if (failing)
                  return Promise.reject(new Error('Inngest is down'));
                announced.push(scope);
                return Promise.resolve();
              },
            },
            reportFailure: (error) => {
              reported.push(error);
            },
          },
        });
      const context = accessContextService.requireAdmin(
        await accessContextService.requireOrganization(
          runtime.db,
          principalOf(acme),
          acme.organization.id,
        ),
      );

      // Fails if someone drops the announcement after the deletion commits.
      await workspaces(false).delete(context, identity.id);
      expect(announced).toEqual([
        { orgId: acme.organization.id, workspaceId: identity.id },
      ]);
      expect(reported).toEqual([]);

      const system = createIntegrationSystemService({
        database: runtime.db,
        vendors: { slack: harness.standIn.slack },
        tokenKey: TOKEN_KEY,
      });
      const live = await system.liveConnectionsOf(
        { orgId: acme.organization.id, workspaceId: identity.id },
        undefined,
      );
      // Fails if someone lists the whole organization's connections for one
      // deleted workspace: Acme Payments' Slack would be removed too.
      expect(live).toEqual([
        {
          connectionId: expect.any(String) as string,
          workspaceId: identity.id,
        },
      ]);
      const ending = { orgId: acme.organization.id, ...live[0]! };
      await system.removeForDeletion(ending);
      await system.endForDeletion({ ...ending, reason: 'workspace_deleted' });
      const stored = await runtime.db
        .selectFrom('integration_connections')
        .select(['workspace_id', 'status', 'ended_by_reason', 'access_token'])
        .orderBy('created_at')
        .execute();
      expect(stored).toEqual([
        {
          workspace_id: identity.id,
          status: 'disconnected',
          ended_by_reason: 'workspace_deleted',
          access_token: null,
        },
        expect.objectContaining({
          workspace_id: acme.workspace.id,
          status: 'connected',
        }),
      ]);

      // Fails if someone lets a failed announcement undo the deletion.
      const third = await workspaceBuilder({
        orgId: acme.organization.id,
        createdBy: acme.user.id,
      }).insert(runtime.db);
      await workspaces(true).delete(context, third.id);
      expect(reported[0]).toBeInstanceOf(WorkspaceDeletionNotAnnouncedError);
    });
  });

  it('answers the page with every vendor unavailable when none is configured', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-none',
        orgExternalAuthId: 'external-integrations-none-org',
      });
      const app = await buildApp({
        config: {
          ...config,
          integrations: { tokenKey: TOKEN_KEY, requestTimeoutMs: 1_000 },
        },
        database: { ...runtime, close: () => Promise.resolve() },
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(principalOf(acme)),
          },
          externalAuth: createExternalAuthStub(),
        },
      });
      const page = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${acme.workspace.id}/integrations`,
        headers: AUTHORIZATION,
      });
      // Fails if someone registers the list only when a vendor is set: the
      // page would meet a missing route instead of "not available".
      expect(page.statusCode, page.body).toBe(200);
      expect(
        page.json<{ vendors: { available: boolean }[] }>().vendors,
      ).toEqual([
        expect.objectContaining({ provider: 'slack', available: false }),
        expect.objectContaining({ provider: 'linear', available: false }),
        expect.objectContaining({ provider: 'github', available: false }),
      ]);
    });
  });

  it('lists only live connections', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-ended-pages',
        orgExternalAuthId: 'external-integrations-ended-pages-org',
      });
      const harness = await integrationsApp(runtime, acme);
      await harness.connect(acme.workspace.id);
      // Three ended GitHub installations, connected one minute apart.
      const ended = await runtime.db
        .insertInto('integration_connections')
        .values(
          [1, 2, 3].map((minute) => ({
            org_id: acme.organization.id,
            workspace_id: acme.workspace.id,
            provider: 'github' as const,
            external_id: `9000${String(minute)}`,
            external_name: `old-${String(minute)}`,
            status: 'disconnected' as const,
            ended_by_reason: 'removed_at_vendor' as const,
            created_by: acme.user.id,
            created_at: new Date(`2026-10-19T10:0${String(minute)}:00.000Z`),
          })),
        )
        .returning('external_name')
        .execute();
      expect(ended).toHaveLength(3);

      const page = await harness.list(acme.workspace.id);
      // Fails if someone lists ended rows with the live ones again.
      expect(page.body).not.toContain('old-');
      expect(page.body).toContain('"accountName":"Acme"');
    });
  });

  it('lets a Member read the page but not connect or disconnect', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-owner',
        orgExternalAuthId: 'external-integrations-member-org',
      });
      const harness = await integrationsApp(runtime, acme);
      const connected = await harness.connect(acme.workspace.id);
      const connectionId = connected.json<{ connection: { id: string } }>()
        .connection.id;

      const sam = await userBuilder({
        externalAuthId: 'external-integrations-sam',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: acme.organization.id,
        userId: sam.id,
        role: 'member',
      }).insert(runtime.db);
      harness.state.principal = principalOf(acme, sam.external_auth_id);

      expect((await harness.list(acme.workspace.id)).statusCode).toBe(200);
      // Fails if someone drops requireAdmin from a write.
      expect((await harness.connectLink(acme.workspace.id)).statusCode).toBe(
        403,
      );
      expect(
        (await harness.disconnect(acme.workspace.id, connectionId)).statusCode,
      ).toBe(403);
      const alertChannel = `/v1/workspaces/${acme.workspace.id}/integrations/slack/alert-channel`;
      expect(
        (
          await harness.app.inject({
            method: 'PUT',
            url: alertChannel,
            headers: AUTHORIZATION,
            payload: { channelId: 'C0ALERTS' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await harness.app.inject({
            method: 'DELETE',
            url: alertChannel,
            headers: AUTHORIZATION,
          })
        ).statusCode,
      ).toBe(403);
    });
  });

  it("lets an Admin pick the journey alerts channel from Slack's list, read it back, and clear it", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-alert-channel',
        orgExternalAuthId: 'external-integrations-alert-channel-org',
      });
      const harness = await integrationsApp(runtime, acme);
      expect((await harness.connect(acme.workspace.id)).statusCode).toBe(200);
      slackListsChannels([
        { id: 'C0GENERAL', name: 'general' },
        { id: 'C0ALERTS', name: 'agent-alerts' },
      ]);
      const channels = `/v1/workspaces/${acme.workspace.id}/integrations/slack/channels`;
      const alertChannel = `/v1/workspaces/${acme.workspace.id}/integrations/slack/alert-channel`;
      const listed = () =>
        harness.app.inject({
          method: 'GET',
          url: channels,
          headers: AUTHORIZATION,
        });

      const before = await listed();
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json()).toEqual({
        channels: [
          { id: 'C0GENERAL', name: 'general' },
          { id: 'C0ALERTS', name: 'agent-alerts' },
        ],
        selected: null,
      });

      const saved = await harness.app.inject({
        method: 'PUT',
        url: alertChannel,
        headers: AUTHORIZATION,
        payload: { channelId: 'C0ALERTS' },
      });
      expect(saved.statusCode, saved.body).toBe(200);
      // Fails if someone stores the picked channel without the name Slack
      // lists it under, or not at all: the page would show no channel picked
      // and journey alerts would never reach Slack.
      expect((await listed()).json<{ selected: unknown }>().selected).toEqual({
        id: 'C0ALERTS',
        name: 'agent-alerts',
      });

      const cleared = await harness.app.inject({
        method: 'DELETE',
        url: alertChannel,
        headers: AUTHORIZATION,
      });
      expect(cleared.json()).toEqual({ channel: null });
      // Fails if someone makes clearing leave the stored channel in place:
      // alerts would keep going to a channel the Admin turned off.
      expect(
        (await listed()).json<{ selected: unknown }>().selected,
      ).toBeNull();
    });
  });

  it("refuses a journey alerts channel Slack's list does not hold, and keeps the one picked", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-unlisted-channel',
        orgExternalAuthId: 'external-integrations-unlisted-channel-org',
      });
      const harness = await integrationsApp(runtime, acme);
      expect((await harness.connect(acme.workspace.id)).statusCode).toBe(200);
      slackListsChannels([{ id: 'C0ALERTS', name: 'agent-alerts' }]);
      const alertChannel = `/v1/workspaces/${acme.workspace.id}/integrations/slack/alert-channel`;
      const pick = (channelId: string) =>
        harness.app.inject({
          method: 'PUT',
          url: alertChannel,
          headers: AUTHORIZATION,
          payload: { channelId },
        });
      expect((await pick('C0ALERTS')).statusCode).toBe(200);

      // A private channel, or one archived since the page listed it.
      const refused = await pick('C0PRIVATE');
      // Fails if someone saves whatever id the request names: alerts would
      // go to a channel the bot cannot post in, under a name nobody chose.
      expect(refused.statusCode, refused.body).toBe(404);
      const [slack] = await rows(runtime);
      expect(slack).toMatchObject({
        alert_channel_id: 'C0ALERTS',
        alert_channel_name: 'agent-alerts',
      });
    });
  });

  it('keeps the row connected when the vendor cannot be reached, and clears its token once it can', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-disconnect',
        orgExternalAuthId: 'external-integrations-disconnect-org',
      });
      const harness = await integrationsApp(runtime, acme);
      const connected = await harness.connect(acme.workspace.id);
      const connectionId = connected.json<{ connection: { id: string } }>()
        .connection.id;

      harness.standIn.vendor.removeFails = true;
      const failed = await harness.disconnect(acme.workspace.id, connectionId);
      // Fails if someone ends the row before the vendor call.
      expect(failed.statusCode, failed.body).toBe(503);
      expect((await rows(runtime))[0]?.status).toBe('connected');

      harness.standIn.vendor.removeFails = false;
      const ended = await harness.disconnect(acme.workspace.id, connectionId);
      expect(ended.statusCode, ended.body).toBe(200);
      expect(ended.json()).toMatchObject({ status: 'disconnected' });
      // The vendor was asked with the decrypted token.
      expect(harness.standIn.calls).toContain('remove:xoxb-acme-bot-token');
      const [row] = await rows(runtime);
      // Fails if someone leaves a credential on an ended row.
      expect(row?.access_token).toBeNull();
      expect(row?.ended_by_reason).toBe('admin');
    });
  });

  it("keeps another Admin's reconnect made while a disconnect removes the app", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-reconnect-race',
        orgExternalAuthId: 'external-integrations-reconnect-race-org',
      });
      const harness = await integrationsApp(runtime, acme);
      // Another Admin's page was open before: their link was started then.
      const otherAdminState = await harness.startConnect(acme.workspace.id);
      const connected = await harness.connect(acme.workspace.id);
      const connectionId = connected.json<{ connection: { id: string } }>()
        .connection.id;
      // While Slack removes the old authorization, that Admin finishes
      // connecting the same Slack again and the row gets a fresh token.
      harness.standIn.slack.remove = async () => {
        harness.standIn.vendor.outcome = {
          kind: 'connected',
          externalId: 'T9TK3CUKW',
          externalName: 'Acme',
          paused: false,
          credentials: { accessToken: 'xoxb-fresh-bot-token' },
        };
        expect(
          (await harness.finishConnect(acme.workspace.id, otherAdminState))
            .statusCode,
        ).toBe(200);
        return 'removed';
      };
      const response = await harness.disconnect(
        acme.workspace.id,
        connectionId,
      );
      // Fails if someone ends the row without checking it still holds the
      // tokens that were removed.
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ status: 'connected' });
      const [row] = await rows(runtime);
      expect(decryptToken(row!.access_token!, TOKEN_KEY, row!.id)).toBe(
        'xoxb-fresh-bot-token',
      );
    });
  });

  it('ends the row when a resume lands while the vendor removes the app', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-resume-race',
        orgExternalAuthId: 'external-integrations-resume-race-org',
      });
      const github = await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: acme.organization.id,
          workspace_id: acme.workspace.id,
          provider: 'github',
          external_id: '51234567',
          external_name: 'acme-inc',
          status: 'paused',
          created_by: acme.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // GitHub's "unsuspend" is applied while the installation is deleted.
      const githubVendor: IntegrationVendor = {
        provider: 'github',
        connectLink: () => 'https://github.test/install',
        completeConnect: () => Promise.resolve({ kind: 'code_refused' }),
        remove: async () => {
          await runtime.db
            .updateTable('integration_connections')
            .set({ status: 'connected' })
            .where('id', '=', github.id)
            .execute();
          return 'removed';
        },
        checkAccess: () => Promise.resolve({ state: 'live' }),
        verifyWebhook: () => ({ kind: 'ignored' }),
      };
      const state = { principal: principalOf(acme) };
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(state.principal),
          },
          externalAuth: createExternalAuthStub(),
        },
        integrationVendors: { github: githubVendor },
      });
      const response = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${acme.workspace.id}/integrations/${github.id}`,
        headers: AUTHORIZATION,
      });
      // Fails if someone ends the row only from the status read before the
      // vendor call: the app is gone, so the row must end.
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ status: 'disconnected' });
    });
  });

  it("applies the vendor's answer, not the notice: a late notice changes nothing, a removal ends the row once, a suspension pauses and resumes", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-vendor',
        orgExternalAuthId: 'external-integrations-vendor-org',
      });
      const harness = await integrationsApp(runtime, acme);
      await harness.connect(acme.workspace.id);
      const github = await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: acme.organization.id,
          workspace_id: acme.workspace.id,
          provider: 'github',
          external_id: '51234567',
          external_name: 'acme-inc',
          status_changed_by: acme.user.id,
          created_by: acme.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const githubAccess: { current: VendorAccess } = {
        current: { state: 'paused' },
      };
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {
          slack: harness.standIn.slack,
          github: {
            ...harness.standIn.slack,
            provider: 'github',
            checkAccess: () => Promise.resolve(githubAccess.current),
          },
        },
      });
      const status = async (id: string) =>
        (
          await runtime.db
            .selectFrom('integration_connections')
            .select('status')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).status;
      const notice = async (provider: 'slack' | 'github', externalId: string) =>
        system.applyCheck(await system.checkAtVendor({ provider, externalId }));

      // Fails if someone applies what a notice says: Slack's late retry of
      // an earlier removal, after the account was connected again, finds the
      // access working and leaves the fresh connection alone.
      harness.standIn.vendor.access = { state: 'live' };
      expect(await notice('slack', 'T9TK3CUKW')).toEqual({ kind: 'skipped' });
      // The vendor was asked with the decrypted token.
      expect(harness.standIn.calls).toContain('check:xoxb-acme-bot-token');

      harness.standIn.vendor.access = { state: 'gone' };
      expect(await notice('slack', 'T9TK3CUKW')).toEqual({ kind: 'applied' });
      // Fails if someone ends a row twice.
      expect(await notice('slack', 'T9TK3CUKW')).toEqual({ kind: 'skipped' });
      expect(await notice('slack', 'T0UNKNOWN')).toEqual({ kind: 'skipped' });
      const [slack] = await rows(runtime);
      expect(slack).toMatchObject({
        status: 'disconnected',
        ended_by_reason: 'removed_at_vendor',
        status_changed_by: null,
        access_token: null,
      });

      expect(await notice('github', '51234567')).toEqual({ kind: 'applied' });
      expect(await status(github.id)).toBe('paused');
      githubAccess.current = { state: 'live' };
      expect(await notice('github', '51234567')).toEqual({ kind: 'applied' });
      expect(await status(github.id)).toBe('connected');
      // Fails if someone resumes a row that is not paused.
      expect(await notice('github', '51234567')).toEqual({ kind: 'skipped' });
    });
  });

  it("leaves a connection renewed during a check alone when the check's answer is stale", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-stale-check',
        orgExternalAuthId: 'external-integrations-stale-check-org',
      });
      const harness = await integrationsApp(runtime, acme);
      const otherAdminState = await harness.startConnect(acme.workspace.id);
      await harness.connect(acme.workspace.id);
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {
          slack: {
            ...harness.standIn.slack,
            // The old token is revoked; while Slack answers, an Admin whose
            // link was already open reconnects and the row gets a fresh one.
            checkAccess: async () => {
              harness.standIn.vendor.outcome = {
                kind: 'connected',
                externalId: 'T9TK3CUKW',
                externalName: 'Acme',
                paused: false,
                credentials: { accessToken: 'xoxb-fresh-bot-token' },
              };
              expect(
                (
                  await harness.finishConnect(
                    acme.workspace.id,
                    otherAdminState,
                  )
                ).statusCode,
              ).toBe(200);
              return { state: 'gone' };
            },
          },
        },
      });
      // Fails if someone applies a check's answer without checking the row
      // still holds the tokens it checked.
      expect(
        await system.applyCheck(
          await system.checkAtVendor({
            provider: 'slack',
            externalId: 'T9TK3CUKW',
          }),
        ),
      ).toEqual({ kind: 'skipped' });
      const [row] = await rows(runtime);
      expect(row?.status).toBe('connected');
      expect(decryptToken(row!.access_token!, TOKEN_KEY, row!.id)).toBe(
        'xoxb-fresh-bot-token',
      );
    });
  });

  it('stores the new token pair a check had to obtain', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-renewed',
        orgExternalAuthId: 'external-integrations-renewed-org',
      });
      const linear = await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: acme.organization.id,
          workspace_id: acme.workspace.id,
          provider: 'linear',
          external_id: 'lin-org-41c2',
          external_name: 'Acme',
          access_token: 'placeholder',
          refresh_token: 'placeholder',
          access_token_expires_at: new Date('2020-01-01T00:00:00.000Z'),
          status_changed_by: acme.user.id,
          created_by: acme.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('integration_connections')
        .set({
          access_token: encryptToken('old-access', TOKEN_KEY, linear.id),
          refresh_token: encryptToken('old-refresh', TOKEN_KEY, linear.id),
        })
        .where('id', '=', linear.id)
        .execute();
      const renewedAt = new Date('2030-01-01T00:00:00.000Z');
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {
          linear: {
            ...standInSlack().slack,
            provider: 'linear',
            checkAccess: () =>
              Promise.resolve({
                state: 'live',
                renewed: {
                  accessToken: 'new-access',
                  refreshToken: 'new-refresh',
                  accessTokenExpiresAt: renewedAt,
                },
              }),
          },
        },
      });
      // Fails if someone treats a renewal as no change: it leaves no audit.
      expect(
        await system.applyCheck(
          await system.checkAtVendor({
            provider: 'linear',
            externalId: 'lin-org-41c2',
          }),
        ),
      ).toEqual({ kind: 'applied' });
      const audits = await runtime.db
        .selectFrom('audit_events')
        .select('action')
        .where('resource_id', '=', linear.id)
        .execute();
      expect(audits).toEqual([{ action: 'integration_vendor_change' }]);
      const row = await runtime.db
        .selectFrom('integration_connections')
        .select(['access_token', 'refresh_token', 'access_token_expires_at'])
        .where('id', '=', linear.id)
        .executeTakeFirstOrThrow();
      // Fails if someone drops the renewed pair: Linear has already replaced
      // the old refresh token, so the connection could never refresh again.
      expect(decryptToken(row.refresh_token!, TOKEN_KEY, linear.id)).toBe(
        'new-refresh',
      );
      expect(decryptToken(row.access_token!, TOKEN_KEY, linear.id)).toBe(
        'new-access',
      );
      expect(row.access_token_expires_at).toEqual(renewedAt);
    });
  });

  it("ends a deleted organization's connections after its deletion commits, and reports a deletion it could not announce", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-deleted',
        orgExternalAuthId: 'external-integrations-deleted-org',
      });
      const harness = await integrationsApp(runtime, acme);
      await harness.connect(acme.workspace.id);

      const announced: string[] = [];
      const reported: Error[] = [];
      const beta = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-deleted-beta',
        orgExternalAuthId: 'external-integrations-deleted-beta-org',
      });
      const deletion = (
        externalEventId: string,
        organization: Graph['organization'] = acme.organization,
      ): AuthEventReceived => ({
        name: 'argus/auth.event.received',
        id: `auth:${externalEventId}`,
        data: {
          schemaVersion: 1,
          externalEventId,
          eventType: 'organization_deleted',
          source: 'webhook',
          eventCreatedAt: '2026-10-19T10:00:00.000Z',
          resourceUpdatedAt: '2026-10-19T10:00:00.000Z',
          resourceType: 'organization',
          externalResourceId: organization.external_auth_id!,
          projection: {
            externalId: organization.id,
            name: organization.name,
          },
        },
      });
      const service = (failing: boolean) =>
        createAuthEventService({
          database: runtime.db,
          externalAuth: createExternalAuthStub(),
          publisher: {
            publish: () => Promise.resolve({ acceptedEventId: 'not-used' }),
          },
          integrations: {
            publisher: {
              organizationDeleted: (orgId) => {
                if (failing)
                  return Promise.reject(new Error('Inngest is down'));
                announced.push(orgId);
                return Promise.resolve();
              },
            },
            reportFailure: (error) => {
              reported.push(error);
            },
          },
          now: () => new Date('2026-10-19T10:01:00.000Z'),
        });

      // Fails if someone drops the announcement, or reports a deletion that
      // was announced.
      await expect(
        service(false).projectEvent(deletion('event-integrations-deleted')),
      ).resolves.toEqual({ result: 'applied' });
      expect(announced).toEqual([acme.organization.id]);
      expect(reported).toEqual([]);
      // A repeat is a duplicate receipt and announces nothing again.
      await service(false).projectEvent(deletion('event-integrations-deleted'));
      expect(announced).toHaveLength(1);

      // Fails if someone lets a failed announcement undo or hide the deletion.
      await expect(
        service(true).projectEvent(
          deletion('event-integrations-deleted-beta', beta.organization),
        ),
      ).resolves.toEqual({ result: 'applied' });
      expect(reported[0]).toBeInstanceOf(OrganizationDeletionNotAnnouncedError);
      expect(
        (
          await runtime.db
            .selectFrom('organizations')
            .select('status')
            .where('id', '=', beta.organization.id)
            .executeTakeFirstOrThrow()
        ).status,
      ).toBe('disabled');

      const system = createIntegrationSystemService({
        database: runtime.db,
        vendors: { slack: harness.standIn.slack },
        tokenKey: TOKEN_KEY,
      });
      const live = await system.liveConnectionsOf(
        { orgId: acme.organization.id },
        undefined,
      );
      expect(live).toEqual([
        {
          connectionId: expect.any(String) as string,
          workspaceId: acme.workspace.id,
        },
      ]);
      const ending = { orgId: acme.organization.id, ...live[0]! };
      await system.removeForDeletion(ending);
      await system.endForDeletion({ ...ending, reason: 'org_deleted' });
      // The app was removed at the vendor with the decrypted token.
      expect(harness.standIn.calls).toContain('remove:xoxb-acme-bot-token');
      const [row] = await rows(runtime);
      expect(row).toMatchObject({
        status: 'disconnected',
        ended_by_reason: 'org_deleted',
        access_token: null,
      });
    });
  });
});
