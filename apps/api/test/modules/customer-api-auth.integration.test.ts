import { createHash } from 'node:crypto';

import { sql } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  ALL_PERMISSIONS,
  bearer,
  customerApiFixture,
} from '../support/customer-api.js';

/**
 * Customer API keys over a real database: the key page, the lookup that admits a key, and the isolation
 * between the Customer API and every other route.
 */
describe('Customer API keys', () => {
  // Fails if someone stores or lists the secret, stores anything but its
  // SHA-256, or records the creation as anyone but the Admin.
  it('shows the secret once and stores only its hash', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const created = await f.createKey(['executions:read']);
        expect(created.secret).toMatch(/^ar_live_[A-Za-z0-9_-]{43}$/);
        expect(created.keyPrefix).toBe(created.secret.slice(0, 16));

        const row = await f.db
          .selectFrom('api_keys')
          .selectAll()
          .where('id', '=', created.id)
          .executeTakeFirstOrThrow();
        expect(row.key_hash).toBe(
          createHash('sha256').update(created.secret).digest('hex'),
        );
        expect(row.created_by_user_id).toBe(f.ours.graph.user.id);
        expect(JSON.stringify(row)).not.toContain(created.secret);

        const listed = await f.app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.ours.workspaceId}/api-keys`,
          headers: bearer('ours-session'),
        });
        expect(listed.statusCode, listed.body).toBe(200);
        expect(listed.body).not.toContain(created.secret);
        expect(listed.json()).toEqual({
          items: [
            {
              id: created.id,
              name: 'GitHub Actions',
              keyPrefix: created.keyPrefix,
              permissions: ['executions:read'],
              createdAt: expect.any(String) as string,
              expiresAt: null,
              lastUsedAt: null,
              revokedAt: null,
            },
          ],
        });

        const audit = await f.db
          .selectFrom('audit_events')
          .select(['actor_type', 'actor_user_id', 'authentication_mode'])
          .where('action', '=', 'api_key.created')
          .where('resource_id', '=', created.id)
          .executeTakeFirstOrThrow();
        expect(audit).toEqual({
          actor_type: 'user',
          actor_user_id: f.ours.graph.user.id,
          authentication_mode: 'direct_user',
        });
      } finally {
        await f.app.close();
      }
    });
  });

  // Fails if someone checks revocation or expiry only at creation, or lets a
  // lookup miss of any kind through.
  it('refuses unknown, revoked and expired keys with one 401', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const live = await f.createKey(['executions:read']);
        const ok = await f.app.inject({
          method: 'GET',
          url: '/v1/workspace',
          headers: bearer(live.secret),
        });
        expect(ok.statusCode, ok.body).toBe(200);

        const revoked = await f.createKey(['executions:read']);
        const revoke = await f.app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${f.ours.workspaceId}/api-keys/${revoked.id}`,
          headers: bearer('ours-session'),
        });
        expect(revoke.statusCode, revoke.body).toBe(200);
        expect(revoke.json()).toEqual({ revokedApiKeyId: revoked.id });
        const revokedRow = await f.db
          .selectFrom('api_keys')
          .select(['revoked_at', 'revoked_by_user_id'])
          .where('id', '=', revoked.id)
          .executeTakeFirstOrThrow();
        expect(revokedRow.revoked_at).not.toBeNull();
        expect(revokedRow.revoked_by_user_id).toBe(f.ours.graph.user.id);
        expect(
          await f.db
            .selectFrom('audit_events')
            .select('action')
            .where('resource_id', '=', revoked.id)
            .where('action', '=', 'api_key.revoked')
            .execute(),
        ).toHaveLength(1);

        const expired = await f.createKey(['executions:read'], {
          expiresAt: '2099-01-01T00:00:00.000Z',
        });
        await f.db
          .updateTable('api_keys')
          .set({
            created_at: sql<Date>`now() - interval '2 days'`,
            expires_at: sql<Date>`now() - interval '1 day'`,
          })
          .where('id', '=', expired.id)
          .execute();

        for (const secret of [
          revoked.secret,
          expired.secret,
          `ar_live_${'A'.repeat(43)}`,
        ]) {
          const refused = await f.app.inject({
            method: 'GET',
            url: '/v1/workspace',
            headers: bearer(secret),
          });
          expect(refused.statusCode, refused.body).toBe(401);
          expect(refused.json()).toMatchObject({
            code: 'AUTHENTICATION_REQUIRED',
            message:
              'This API key is not valid. Check the key, or create a new one in your workspace settings.',
          });
        }
      } finally {
        await f.app.close();
      }
    });
  });

  // Fails if someone lets an API key reach a web app route (or the WorkOS
  // verifier), or lets a session reach a Customer API route.
  it('keeps API keys and sessions to their own routes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const key = await f.createKey([...ALL_PERMISSIONS]);
        f.verified.length = 0;
        for (const request of [
          {
            method: 'GET' as const,
            url: `/v1/workspaces/${f.ours.workspaceId}/workflows`,
          },
          {
            method: 'GET' as const,
            url: `/v1/workspaces/${f.ours.workspaceId}/api-keys`,
          },
          {
            method: 'POST' as const,
            url: `/v1/workspaces/${f.ours.workspaceId}/api-keys`,
            payload: {
              name: 'Minted by a key',
              permissions: ['workflows:read'],
            },
          },
        ]) {
          const refused = await f.app.inject({
            ...request,
            headers: bearer(key.secret),
          });
          expect(refused.statusCode, refused.body).toBe(401);
          expect(refused.json()).toMatchObject({
            message:
              'API keys can only be used with the Agentrail Customer API.',
          });
        }
        expect(f.verified).toEqual([]);

        for (const url of [
          '/v1/workspace',
          '/v1/workflows',
          '/v1/executions',
        ]) {
          const refused = await f.app.inject({
            method: 'GET',
            url,
            headers: bearer('ours-session'),
          });
          expect(refused.statusCode, refused.body).toBe(401);
          expect(refused.json()).toMatchObject({
            message:
              'Provide an Agentrail API key in one header: Authorization: Bearer <key>.',
          });
        }
        expect(f.verified).toEqual([]);
      } finally {
        await f.app.close();
      }
    });
  });

  // Fails if someone drops a route's permission check, or makes
  // GET /v1/workspace need one.
  it('answers 403 INSUFFICIENT_SCOPE for a permission the key lacks', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const key = await f.createKey(['executions:read']);
        const workspace = await f.app.inject({
          method: 'GET',
          url: '/v1/workspace',
          headers: bearer(key.secret),
        });
        expect(workspace.statusCode, workspace.body).toBe(200);
        const refused = await f.app.inject({
          method: 'POST',
          url: '/v1/topics',
          headers: bearer(key.secret),
          payload: { name: 'Billing' },
        });
        expect(refused.statusCode, refused.body).toBe(403);
        expect(refused.json()).toMatchObject({
          code: 'INSUFFICIENT_SCOPE',
          message:
            'This API key needs the scenarios:write permission. Create a key that has it in your workspace settings.',
        });
        expect(
          await f.db
            .selectFrom('topics')
            .select('id')
            .where('workspace_id', '=', f.ours.workspaceId)
            .where('name', '=', 'Billing')
            .execute(),
        ).toEqual([]);
      } finally {
        await f.app.close();
      }
    });
  });

  // Fails if someone resolves a record by its id alone: another workspace's
  // workflow, scenario or key must answer 404.
  it('answers 404 for another workspace’s records', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const key = await f.createKey([...ALL_PERMISSIONS]);
        for (const url of [
          `/v1/workflows/${f.theirs.workflowId}`,
          `/v1/scenarios/${f.theirs.visibleScenarioId}`,
        ]) {
          const response = await f.app.inject({
            method: 'GET',
            url,
            headers: bearer(key.secret),
          });
          expect(response.statusCode, `${url} ${response.body}`).toBe(404);
        }
        const listed = await f.app.inject({
          method: 'GET',
          url: `/v1/scenarios?workflowId=${f.theirs.workflowId}`,
          headers: bearer(key.secret),
        });
        expect(listed.json()).toEqual({ items: [], nextCursor: null });
        const launch = await f.app.inject({
          method: 'POST',
          url: '/v1/executions',
          headers: bearer(key.secret),
          payload: { scenarioIds: [f.theirs.visibleScenarioId] },
        });
        expect(launch.statusCode, launch.body).toBe(404);

        // Their Admin cannot list, mint or revoke our keys.
        const theirList = await f.app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.ours.workspaceId}/api-keys`,
          headers: bearer('theirs-session'),
        });
        expect(theirList.statusCode).toBe(404);
        const theirRevoke = await f.app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${f.theirs.workspaceId}/api-keys/${key.id}`,
          headers: bearer('theirs-session'),
        });
        expect(theirRevoke.statusCode, theirRevoke.body).toBe(404);
      } finally {
        await f.app.close();
      }
    });
  });

  // Fails if someone records a key's write as the person who created the key,
  // or writes a creator onto what a key creates.
  it('records what a key does as the key, with no person behind it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const key = await f.createKey(['scenarios:write']);
        const created = await f.app.inject({
          method: 'POST',
          url: '/v1/topics',
          headers: bearer(key.secret),
          payload: { name: 'Billing', description: 'Invoices and receipts' },
        });
        expect(created.statusCode, created.body).toBe(201);
        const topic = created.json<{ id: string }>();
        expect(created.json()).toEqual({
          id: topic.id,
          name: 'Billing',
          description: 'Invoices and receipts',
        });
        const row = await f.db
          .selectFrom('topics')
          .select(['created_by', 'workspace_id'])
          .where('id', '=', topic.id)
          .executeTakeFirstOrThrow();
        expect(row).toEqual({
          created_by: null,
          workspace_id: f.ours.workspaceId,
        });
        const audit = await f.db
          .selectFrom('audit_events')
          .select([
            'actor_type',
            'actor_user_id',
            'actor_ref',
            'authority_user_id',
            'authentication_mode',
          ])
          .where('action', '=', 'topic.created')
          .where('resource_id', '=', topic.id)
          .executeTakeFirstOrThrow();
        expect(audit).toEqual({
          actor_type: 'api_key',
          actor_user_id: null,
          actor_ref: key.id,
          authority_user_id: null,
          authentication_mode: 'api_key',
        });

        // The key's use is recorded once the response is sent.
        await expect
          .poll(
            async () =>
              (
                await f.db
                  .selectFrom('api_keys')
                  .select('last_used_at')
                  .where('id', '=', key.id)
                  .executeTakeFirstOrThrow()
              ).last_used_at,
          )
          .not.toBeNull();
        expect(f.reported).toEqual([]);
      } finally {
        await f.app.close();
      }
    });
  });
});
