import { InngestTestEngine } from '@inngest/test';
import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createIntegrationConnectionEndFunction } from '../../src/inngest/functions/integrations/connection-end.js';
import { createIntegrationOrganizationDeletedFunction } from '../../src/inngest/functions/integrations/organization-deleted.js';
import { createIntegrationVendorChangeFunction } from '../../src/inngest/functions/integrations/vendor-change.js';
import {
  CONNECTION_END_REQUESTED,
  createIntegrationSystemService,
  DELETION_PAGE_SIZE,
  GITHUB_PR_STATE,
  githubPrStateDataSchema,
  ORGANIZATION_DELETED,
  VENDOR_CHANGE_RECEIVED,
} from '../../src/modules/integrations/index.js';
import {
  PR_CHANGED,
  prChangedDataSchema,
} from '../../src/modules/pr-checks/events.js';
import {
  decryptToken,
  encryptToken,
} from '../../src/modules/integrations/token-cipher.js';
import { createNoopTelemetry } from '../../src/observability/reporter.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import {
  IntegrationRemoveRejectedError,
  type IntegrationVendor,
  type VerifiedWebhook,
} from '../../src/ports/integration-vendor.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

// The receivers' hand-off and the deletion jobs, with a stand-in vendor behind the port. Each
// adapter's own signature checks wait for captured vendor deliveries.

const TOKEN_KEY = Buffer.alloc(32, 9);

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
  },
};

const inngest = () =>
  new Inngest({ id: 'integrations-test', logger: pino({ enabled: false }) });

/** A Slack whose "signature" is a header the test sets. */
function standInSlack(): IntegrationVendor {
  return {
    provider: 'slack',
    connectLink: () => 'https://slack.test',
    completeConnect: () => Promise.resolve({ kind: 'code_refused' }),
    remove: () => Promise.resolve('removed'),
    checkAccess: () => Promise.resolve({ state: 'gone' }),
    verifyWebhook: ({ headers }): VerifiedWebhook =>
      headers['x-test-signature'] === 'good'
        ? { kind: 'notice', deliveryId: 'Ev08MFMKH6', externalId: 'T9TK3CUKW' }
        : { kind: 'invalid' },
  };
}

async function webhookApp(
  runtime: DatabaseRuntime,
  send: (payload: unknown) => Promise<{ ids: string[] }>,
) {
  const client = inngest();
  vi.spyOn(client, 'send').mockImplementation(send);
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient: client,
    inngestFunctions: [],
    integrationVendors: { slack: standInSlack() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.reject(new Error('not called')),
      },
      externalAuth: createExternalAuthStub(),
    },
  });
  const post = (signature: string) =>
    app.inject({
      method: 'POST',
      url: '/webhooks/slack',
      headers: {
        'content-type': 'application/json',
        'x-test-signature': signature,
      },
      payload: JSON.stringify({ type: 'event_callback' }),
    });
  return { post };
}

describe('integration webhooks and deletion jobs', () => {
  it('publishes a verified change under its delivery id before answering, and nothing for a bad signature', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sent: unknown[] = [];
      const { post } = await webhookApp(runtime, (payload) => {
        sent.push(payload);
        return Promise.resolve({ ids: ['evt-1'] });
      });

      // Fails if someone publishes before checking the signature.
      const forged = await post('bad');
      expect(forged.statusCode).toBe(400);
      expect(sent).toEqual([]);

      // Fails if someone moves the raw-body parser out of the plugin, or
      // drops the delivery id from the event id.
      const genuine = await post('good');
      expect(genuine.statusCode, genuine.body).toBe(200);
      expect(sent).toEqual([
        expect.objectContaining({
          name: VENDOR_CHANGE_RECEIVED,
          id: 'slack:Ev08MFMKH6',
        }),
      ]);
      expect(sent[0]).toMatchObject({ data: { externalId: 'T9TK3CUKW' } });
    });
  });

  it('answers 503 when Inngest does not accept the change, so the vendor sends it again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { post } = await webhookApp(runtime, () =>
        Promise.reject(new Error('Inngest is down')),
      );
      // Fails if someone answers 200 before the hand-off is accepted.
      expect((await post('good')).statusCode).toBe(503);
    });
  });

  it("keeps the vendor's answer between asking and writing, so a retried write never asks again", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-check-kept',
        orgExternalAuthId: 'external-integrations-check-kept-org',
      });
      const linear = await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: acme.organization.id,
          workspace_id: acme.workspace.id,
          provider: 'linear',
          external_id: 'lin-org-41c2',
          external_name: 'Acme',
          access_token: 'old-access',
          refresh_token: 'old-refresh',
          access_token_expires_at: new Date('2020-01-01T00:00:00.000Z'),
          status_changed_by: acme.user.id,
          created_by: acme.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const asked: string[] = [];
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {
          linear: {
            ...standInSlack(),
            provider: 'linear',
            checkAccess: () => {
              // Asking again would spend the replaced refresh token.
              asked.push('check');
              return Promise.resolve({ state: 'gone' });
            },
          },
        },
      });
      // The first attempt's check step already ran: Linear refreshed, and
      // the job kept its answer, the new pair encrypted for the row.
      const kept = {
        kind: 'checked',
        provider: 'linear',
        orgId: acme.organization.id,
        workspaceId: acme.workspace.id,
        connectionId: linear.id,
        checkedTokens: {
          accessToken: 'old-access',
          refreshToken: 'old-refresh',
        },
        state: 'live',
        renewed: {
          accessToken: encryptToken('new-access', TOKEN_KEY, linear.id),
          refreshToken: encryptToken('new-refresh', TOKEN_KEY, linear.id),
          accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
        },
      } as const;
      const run = await new InngestTestEngine({
        function: createIntegrationVendorChangeFunction(inngest(), system),
      }).execute({
        events: [
          {
            name: VENDOR_CHANGE_RECEIVED,
            data: { provider: 'linear', externalId: 'lin-org-41c2' },
          },
        ],
        steps: [{ id: 'check', handler: () => kept }],
      });
      // Fails if someone moves the vendor call back into the write's step: a
      // retried write would ask Linear again and end a working connection.
      expect(run.error).toBeUndefined();
      expect(asked).toEqual([]);
      expect(run.result).toEqual({ kind: 'applied' });
      const row = await runtime.db
        .selectFrom('integration_connections')
        .select(['status', 'refresh_token', 'access_token_expires_at'])
        .where('id', '=', linear.id)
        .executeTakeFirstOrThrow();
      expect(row.status).toBe('connected');
      expect(decryptToken(row.refresh_token!, TOKEN_KEY, linear.id)).toBe(
        'new-refresh',
      );
      expect(row.access_token_expires_at).toEqual(
        new Date('2030-01-01T00:00:00.000Z'),
      );
    });
  });

  it("sends a deleted organization's work a page at a time, past the first page", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-paged-deletion',
        orgExternalAuthId: 'external-integrations-paged-deletion-org',
      });
      const count = DELETION_PAGE_SIZE + 1;
      // One live GitHub per workspace, so one workspace per connection.
      const workspaces = await runtime.db
        .insertInto('workspaces')
        .values(
          Array.from({ length: count }, () =>
            workspaceBuilder({
              orgId: acme.organization.id,
              createdBy: acme.user.id,
            }).build(),
          ),
        )
        .returning('id')
        .execute();
      await runtime.db
        .insertInto('integration_connections')
        .values(
          workspaces.map((workspace, index) => ({
            org_id: acme.organization.id,
            workspace_id: workspace.id,
            provider: 'github' as const,
            external_id: String(70_000 + index),
            external_name: `acme-${String(index)}`,
            status_changed_by: acme.user.id,
            created_by: acme.user.id,
          })),
        )
        .execute();
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {},
      });
      const run = await new InngestTestEngine({
        function: createIntegrationOrganizationDeletedFunction(
          inngest(),
          system,
        ),
      }).execute({
        events: [
          { name: ORGANIZATION_DELETED, data: { orgId: acme.organization.id } },
        ],
        steps: [
          { id: 'end-each-1', handler: () => ({ ids: [] }) },
          { id: 'end-each-2', handler: () => ({ ids: [] }) },
        ],
      });
      // Fails if someone reads only the first page, or every row at once.
      expect(run.error).toBeUndefined();
      expect(run.result).toEqual({ connections: count });
      expect(run.ctx.step.sendEvent).toHaveBeenCalledTimes(2);
    });
  });

  it("ends each of a deleted organization's connections in its own job, even the one whose vendor refused to remove the app", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const acme = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-integrations-fanout',
        orgExternalAuthId: 'external-integrations-fanout-org',
      });
      // Slack refuses the uninstall for good; GitHub removes it.
      const github = (
        await runtime.db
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
          .executeTakeFirstOrThrow()
      ).id;
      const slackRow = await runtime.db
        .insertInto('integration_connections')
        .values({
          org_id: acme.organization.id,
          workspace_id: acme.workspace.id,
          provider: 'slack',
          external_id: 'T9TK3CUKW',
          external_name: 'Acme',
          access_token: 'placeholder',
          status_changed_by: acme.user.id,
          created_by: acme.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('integration_connections')
        .set({
          access_token: encryptToken('xoxb', TOKEN_KEY, slackRow.id),
        })
        .where('id', '=', slackRow.id)
        .execute();
      const system = createIntegrationSystemService({
        database: runtime.db,
        tokenKey: TOKEN_KEY,
        vendors: {
          slack: {
            ...standInSlack(),
            remove: () =>
              Promise.reject(
                new IntegrationRemoveRejectedError(
                  'slack',
                  'Removing the Agentrail app from Slack failed: Slack answered 200 invalid_auth',
                ),
              ),
          },
          github: { ...standInSlack(), provider: 'github' },
        },
      });

      const deletion = await new InngestTestEngine({
        function: createIntegrationOrganizationDeletedFunction(
          inngest(),
          system,
        ),
      }).execute({
        events: [
          { name: ORGANIZATION_DELETED, data: { orgId: acme.organization.id } },
        ],
        steps: [
          { id: 'end-each-1', handler: () => ({ ids: ['evt-1', 'evt-2'] }) },
        ],
      });
      // Fails if someone ends the connections in one loop again: each gets
      // its own event, so its own job.
      expect(deletion.error).toBeUndefined();
      expect(deletion.result).toEqual({ connections: 2 });
      expect(deletion.ctx.step.sendEvent).toHaveBeenCalledWith(
        'end-each-1',
        expect.arrayContaining([
          expect.objectContaining({
            name: CONNECTION_END_REQUESTED,
            id: `integrations-end:${github}`,
          }),
          expect.objectContaining({
            name: CONNECTION_END_REQUESTED,
            id: `integrations-end:${slackRow.id}`,
          }),
        ]),
      );

      const end = (connectionId: string) =>
        new InngestTestEngine({
          function: createIntegrationConnectionEndFunction(
            inngest(),
            system,
            createNoopTelemetry(),
          ),
        }).execute({
          events: [
            {
              name: CONNECTION_END_REQUESTED,
              data: {
                orgId: acme.organization.id,
                workspaceId: acme.workspace.id,
                connectionId,
                reason: 'org_deleted',
              },
            },
          ],
        });
      // Fails if someone lets a vendor's refusal keep the row live: the
      // organization is gone, and its Slack must be free to connect again.
      const refusedRun = await end(slackRow.id);
      expect(refusedRun.error).toBeUndefined();
      expect((await end(github)).error).toBeUndefined();

      const statuses = await runtime.db
        .selectFrom('integration_connections')
        .select(['provider', 'status', 'ended_by_reason'])
        .orderBy('provider')
        .execute();
      expect(statuses).toEqual([
        {
          provider: 'github',
          status: 'disconnected',
          ended_by_reason: 'org_deleted',
        },
        {
          provider: 'slack',
          status: 'disconnected',
          ended_by_reason: 'org_deleted',
        },
      ]);
    });
  });
});

describe('GitHub pull request state hand-off (SDK setup)', () => {
  const repository = {
    id: 1003,
    owner: 'example-org',
    name: 'platform',
    fullName: 'example-org/platform',
    defaultBranch: 'main',
  };
  const prState = {
    repository: { id: 1003, fullName: 'example-org/platform' },
    number: 12,
    url: 'https://github.example.com/example-org/platform/pull/12',
    state: 'merged',
    updatedAt: '2026-11-28T12:00:00Z',
  } as const;

  /** A GitHub whose every delivery verifies as `verified`. */
  async function githubWebhookApp(
    runtime: DatabaseRuntime,
    verified: VerifiedWebhook,
    send: (payload: unknown) => Promise<{ ids: string[] }>,
  ) {
    const client = inngest();
    vi.spyOn(client, 'send').mockImplementation(send);
    const app = await buildApp({
      config,
      database: { ...runtime, close: () => Promise.resolve() },
      inngestClient: client,
      inngestFunctions: [],
      integrationVendors: {
        github: {
          ...standInSlack(),
          provider: 'github',
          verifyWebhook: () => verified,
        },
      },
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () => Promise.reject(new Error('not called')),
        },
        externalAuth: createExternalAuthStub(),
      },
    });
    return () =>
      app.inject({
        method: 'POST',
        url: '/webhooks/github',
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ action: 'closed' }),
      });
  }

  async function connectedGithub(runtime: DatabaseRuntime, external: string) {
    const acme = await insertActiveOrganizationGraph(runtime.db, {
      userExternalAuthId: `external-pr-state-${external}`,
      orgExternalAuthId: `external-pr-state-${external}-org`,
    });
    await runtime.db
      .insertInto('integration_connections')
      .values({
        org_id: acme.organization.id,
        workspace_id: acme.workspace.id,
        provider: 'github',
        external_id: external,
        external_name: 'example-org',
        status_changed_by: acme.user.id,
        created_by: acme.user.id,
      })
      .execute();
    return { orgId: acme.organization.id, workspaceId: acme.workspace.id };
  }

  const prOf = { number: 12, headSha: 'c9', baseRef: 'main' };

  // Fails if someone sends SDK setup's event in a send of its own (Inngest
  // could take one and refuse the other, and GitHub's redelivery would then
  // start PR checks twice), under PR checks' id (Inngest drops it as a
  // repeat), drops the state from a delivery PR checks also acts on, or
  // lets the state into PR checks' strict payload.
  it.each([
    [
      'a merge',
      {
        kind: 'pull_request_closed',
        deliveryId: 'delivery-12',
        externalId: '1000',
        repository,
        pullRequest: prOf,
        prState,
      },
      { trigger: 'closed', pullRequest: prOf },
      'merged',
    ],
    [
      'a ready pull request reopened',
      {
        kind: 'pull_request',
        deliveryId: 'delivery-12',
        externalId: '1000',
        action: 'reopened',
        repository,
        pullRequest: { ...prOf, title: 'Set up Agentrail' },
        prState: { ...prState, state: 'open' },
      },
      {
        trigger: 'pull_request',
        action: 'reopened',
        pullRequest: { ...prOf, title: 'Set up Agentrail' },
      },
      'open',
    ],
  ] as const)(
    'hands %s to PR checks and SDK setup in one send, each under its own id',
    async (_what, verified, checksEvent, state) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const scope = await connectedGithub(runtime, '1000');
        const sent: unknown[] = [];
        const post = await githubWebhookApp(runtime, verified, (payload) => {
          sent.push(payload);
          return Promise.resolve({ ids: ['event-1', 'event-2'] });
        });

        expect((await post()).statusCode).toBe(200);
        expect(sent).toEqual([
          [
            {
              name: PR_CHANGED,
              id: 'github:delivery-12',
              data: {
                schemaVersion: 1,
                ...scope,
                installationId: '1000',
                prKey: '1000-1003-12',
                repository,
                ...checksEvent,
              },
            },
            {
              name: GITHUB_PR_STATE,
              id: 'github:delivery-12:sdk-setup',
              data: {
                schemaVersion: 1,
                ...scope,
                installationId: '1000',
                repository: { id: 1003, fullName: 'example-org/platform' },
                pullRequest: {
                  number: 12,
                  url: 'https://github.example.com/example-org/platform/pull/12',
                  state,
                  updatedAt: '2026-11-28T12:00:00Z',
                },
              },
            },
          ],
        ]);
        const [[checks, setup]] = sent as [
          [{ data: unknown }, { data: unknown }],
        ];
        expect(prChangedDataSchema.safeParse(checks.data).success).toBe(true);
        expect(githubPrStateDataSchema.safeParse(setup.data).success).toBe(
          true,
        );
      });
    },
  );

  // Fails if someone answers 200 when Inngest gave an id for one of the two
  // events only: GitHub would not send the delivery again.
  it('answers 503 unless Inngest took both events of the delivery', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await connectedGithub(runtime, '1000');
      const post = await githubWebhookApp(
        runtime,
        {
          kind: 'pull_request_closed',
          deliveryId: 'delivery-12',
          externalId: '1000',
          repository,
          pullRequest: prOf,
          prState,
        },
        () => Promise.resolve({ ids: ['event-1'] }),
      );

      expect((await post()).statusCode).toBe(503);
    });
  });

  // Fails if someone answers a delivery PR checks ignores before handing on
  // its state, or hands on an installation no workspace holds.
  it('hands on the state of a pull request PR checks ignores, for a held installation only', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await connectedGithub(runtime, '1000');
      const sent: unknown[] = [];
      const record = (payload: unknown) => {
        sent.push(payload);
        return Promise.resolve({ ids: ['event-1'] });
      };
      const ignoredByChecks = (externalId: string): VerifiedWebhook => ({
        kind: 'pull_request_state',
        deliveryId: 'delivery-13',
        externalId,
        prState: { ...prState, state: 'closed' },
      });

      const held = await githubWebhookApp(
        runtime,
        ignoredByChecks('1000'),
        record,
      );
      expect((await held()).statusCode).toBe(200);
      expect(sent).toMatchObject([
        {
          name: GITHUB_PR_STATE,
          id: 'github:delivery-13:sdk-setup',
          data: { pullRequest: { state: 'closed' } },
        },
      ]);

      const stranger = await githubWebhookApp(
        runtime,
        ignoredByChecks('9999'),
        record,
      );
      expect((await stranger()).statusCode).toBe(200);
      expect(sent).toHaveLength(1);
    });
  });
});
