import { describe, expect, it } from 'vitest';
import {
  pluginSchema,
  pluginBindingSchema,
  pluginDetailSchema,
  pluginListSchema,
} from '@agentrail/contracts';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { trackingFixture } from '../../support/plugin-performance.js';
import { performanceApp } from '../../support/plugin-performance-http.js';
import {
  workspaceBuilder,
  userBuilder,
  membershipBuilder,
} from '../../support/auth-tenancy-builders.js';

describe('plugin deployment identity over HTTP', () => {
  // Fails if plugin lists pick an older binding, ignore release dates, or include another workspace.
  it('lists the newest scoped binding and update timestamp, including unbound plugins', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      const other = await trackingFixture(runtime.db);
      const app = await performanceApp(runtime, () => f.context.principal);
      const base = `/v1/workspaces/${f.scope.workspaceId}/plugins`;
      const headers = { authorization: 'Bearer synthetic-settings-admin' };
      const createdAt = new Date('2026-11-01T00:00:00.000Z');
      const releaseAt = new Date('2026-11-11T00:00:00.000Z');
      try {
        const insert = (scope: typeof f.scope, name: string) =>
          runtime.db
            .insertInto('plugins')
            .values({
              name,
              platform: 'claude',
              org_id: scope.orgId,
              workspace_id: scope.workspaceId,
              created_at: createdAt,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
        const bound = await insert(f.scope, 'Bound');
        const unbound = await insert(f.scope, 'Unbound');
        await insert(other.scope, 'Foreign');
        await runtime.db
          .insertInto('plugin_releases')
          .values({
            org_id: f.scope.orgId,
            workspace_id: f.scope.workspaceId,
            plugin_id: bound.id,
            label: 'November release',
            artifact_sha256: 'b'.repeat(64),
            created_at: releaseAt,
          })
          .execute();
        const bindingTime = new Date('2026-11-12T00:00:00.000Z');
        for (const [id, time, server] of [
          ['018f0000-0000-7000-8000-000000000003', createdAt, 'older'],
          ['018f0000-0000-7000-8000-000000000001', bindingTime, 'tied'],
          ['018f0000-0000-7000-8000-000000000002', bindingTime, 'latest'],
        ] as const) {
          await runtime.db
            .insertInto('plugin_bindings')
            .values({
              id,
              org_id: f.scope.orgId,
              workspace_id: f.scope.workspaceId,
              plugin_id: bound.id,
              source_id: f.sourceId,
              environment: 'production',
              deployment_ref: server,
              server_url: `https://${server}.example.com/mcp`,
              created_at: time,
            })
            .execute();
        }
        const response = await app.inject({ url: base, headers });
        expect(response.statusCode, response.body).toBe(200);
        const byName = pluginListSchema
          .parse(response.json())
          .items.sort((a, b) => a.name.localeCompare(b.name));
        expect(byName).toEqual([
          {
            id: bound.id,
            platform: 'claude',
            name: 'Bound',
            serverUrl: 'https://latest.example.com/mcp',
            updatedAt: releaseAt.toISOString(),
          },
          {
            id: unbound.id,
            platform: 'claude',
            name: 'Unbound',
            serverUrl: null,
            updatedAt: createdAt.toISOString(),
          },
        ]);
        const foreign = await app.inject({
          url: `/v1/workspaces/${other.scope.workspaceId}/plugins`,
          headers,
        });
        expect(foreign.statusCode).toBe(404);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if route wiring or validation breaks, foreign sources are accepted,
  // or deployments infer the latest package when the installed one is unknown.
  it('registers scoped deployments and keeps unknown releases unknown', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await trackingFixture(runtime.db);
      let principal = f.context.principal;
      const app = await performanceApp(runtime, () => principal);
      const base = `/v1/workspaces/${f.scope.workspaceId}/plugins`;
      const headers = { authorization: 'Bearer synthetic-registry-admin' };
      try {
        const created = await app.inject({
          method: 'POST',
          url: base,
          headers,
          payload: { name: 'Mail assistant', platform: 'claude' },
        });
        expect(created.statusCode, created.body).toBe(201);
        const plugin = pluginSchema.parse(created.json());
        const input = {
          sourceId: f.sourceId,
          environment: 'production',
          deploymentRef: 'prod-a',
          serverUrl: 'https://mail.example.com/mcp',
          release: {
            label: 'November release',
            artifactSha256: 'a'.repeat(64),
          },
        };
        const bind = (payload: object) =>
          app.inject({
            method: 'POST',
            url: `${base}/${plugin.id}/deployments`,
            headers,
            payload,
          });
        const known = await bind(input);
        expect(known.statusCode, known.body).toBe(201);
        expect(
          pluginBindingSchema.parse(known.json()).release?.artifactSha256,
        ).toBe('a'.repeat(64));
        const unknown = await bind({
          ...input,
          deploymentRef: 'prod-b',
          release: null,
        });
        expect(unknown.statusCode, unknown.body).toBe(201);
        expect(pluginBindingSchema.parse(unknown.json()).release).toBeNull();
        expect(
          (await bind({ ...input, release: { label: 'Incomplete' } }))
            .statusCode,
        ).toBe(400);
        const sibling = await workspaceBuilder({
          orgId: f.scope.orgId,
          createdBy: f.graph.user.id,
        }).insert(runtime.db);
        const other = await trackingFixture(runtime.db, {
          ...f.graph,
          workspace: sibling,
        });
        expect(
          (await bind({ ...input, sourceId: other.sourceId })).statusCode,
        ).toBe(404);
        const member = await userBuilder().insert(runtime.db);
        await membershipBuilder({
          orgId: f.scope.orgId,
          userId: member.id,
          role: 'member',
        }).insert(runtime.db);
        principal = {
          ...f.context.principal,
          mode: 'direct_user',
          externalAuthSessionId: 'synthetic-registry-member',
          caller: { type: 'user', externalAuthUserId: member.external_auth_id },
          authority: { externalAuthUserId: member.external_auth_id },
        };
        expect((await bind(input)).statusCode).toBe(403);
        expect(
          (
            await app.inject({
              method: 'POST',
              url: base,
              headers,
              payload: { name: 'Refused', platform: 'claude' },
            })
          ).statusCode,
        ).toBe(403);
        const read = await app.inject({
          method: 'GET',
          url: `${base}/${plugin.id}`,
          headers,
        });
        expect(read.statusCode, read.body).toBe(200);
        expect(
          pluginDetailSchema
            .parse(read.json())
            .bindings.map((binding) => binding.release?.artifactSha256 ?? null),
        ).toEqual([null, 'a'.repeat(64)]);
      } finally {
        await app.close();
      }
    });
  });
});
