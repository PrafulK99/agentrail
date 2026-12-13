import { createHash } from 'node:crypto';
import {
  attemptNamespaceSchema,
  workflowTrackingSchema,
} from '@agentrail/contracts';
import { performanceApp } from '../../support/plugin-performance-http.js';
import { describe, expect, it } from 'vitest';
import { createTrackingService } from '../../../src/modules/plugin-performance/tracking-service.js';
import {
  workspaceBuilder,
  userBuilder,
  membershipBuilder,
} from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { trackingFixture as fixture } from '../../support/plugin-performance.js';

const rules = {
  start: { eventName: 'mail.requested' },
  progress: [],
  success: { eventName: 'mail.delivered' },
  failure: { eventName: 'mail.rejected' },
};

describe('production workflow tracking configuration', () => {
  // Fails if saving an edit overwrites the previous rules or requires simulation readiness.
  it('supports independent workflows before any traffic and preserves immutable rule versions', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const a = await fixture(runtime.db);
      const b = await fixture(runtime.db);
      const service = createTrackingService({ database: runtime.db });
      for (const f of [a, b]) {
        const params = {
          workspaceId: f.scope.workspaceId,
          workflowId: f.workflowId,
        };
        expect(await service.getTracking(f.context, params)).toEqual({
          current: null,
          versions: [],
        });
        const namespace = await service.createAttemptNamespace(
          f.context,
          f.scope.workspaceId,
          {
            name: 'Mail delivery operation',
            producers: [
              {
                sourceId: f.sourceId,
                roles: ['start', 'progress', 'terminal'],
              },
            ],
          },
        );
        const request = {
          baseVersionId: null,
          workflowVersionId: f.versionId,
          namespaceId: namespace.id,
          observationSeconds: 3600,
          correctionSeconds: 86400,
          rules,
        };
        const first = await service.saveTracking(f.context, params, request);
        const second = await service.saveTracking(f.context, params, {
          ...request,
          baseVersionId: first.current!.id,
          observationSeconds: 7200,
        });
        expect(
          second.versions.map((v) => [v.version, v.observationSeconds]),
        ).toEqual([
          [2, 7200],
          [1, 3600],
        ]);
        expect(second.current!.workflowVersionId).toBe(f.versionId);
        expect(first.current!.id).not.toBe(second.current!.id);
        await expect(
          service.saveTracking(f.context, params, request),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(
          (await service.getTracking(f.context, params)).versions,
        ).toHaveLength(2);
      }
    });
  });

  // Fails if ownership checks on namespace, workflow versions or authenticated sources are removed.
  it('refuses foreign references and untrusted browser producers without partial configuration', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const a = await fixture(runtime.db);
      const sibling = await workspaceBuilder({
        orgId: a.scope.orgId,
        createdBy: a.graph.user.id,
      }).insert(runtime.db);
      const b = await fixture(runtime.db, { ...a.graph, workspace: sibling });
      const service = createTrackingService({ database: runtime.db });
      await expect(
        service.createAttemptNamespace(a.context, a.scope.workspaceId, {
          name: 'Foreign',
          producers: [{ sourceId: b.sourceId, roles: ['terminal'] }],
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const namespace = await service.createAttemptNamespace(
        b.context,
        b.scope.workspaceId,
        {
          name: 'Own',
          producers: [{ sourceId: b.sourceId, roles: ['start', 'terminal'] }],
        },
      );
      const params = {
        workspaceId: a.scope.workspaceId,
        workflowId: a.workflowId,
      };
      const request = {
        baseVersionId: null,
        workflowVersionId: a.versionId,
        namespaceId: namespace.id,
        observationSeconds: 3600,
        correctionSeconds: 86400,
        rules,
      };
      await expect(
        service.saveTracking(a.context, params, request),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const own = await service.createAttemptNamespace(
        a.context,
        a.scope.workspaceId,
        {
          name: 'Own',
          producers: [{ sourceId: a.sourceId, roles: ['start', 'terminal'] }],
        },
      );
      await expect(
        service.saveTracking(a.context, params, {
          ...request,
          namespaceId: own.id,
          workflowVersionId: b.versionId,
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await service.getTracking(a.context, params)).toEqual({
        current: null,
        versions: [],
      });
      await runtime.db
        .updateTable('journey_sources')
        .set({
          kind: 'browser',
          public_key: 'public-key-for-workflow-tracking-fixture',
        })
        .where('org_id', '=', a.scope.orgId)
        .where('workspace_id', '=', a.scope.workspaceId)
        .where('id', '=', a.sourceId)
        .execute();
      await expect(
        service.createAttemptNamespace(a.context, a.scope.workspaceId, {
          name: 'Browser',
          producers: [{ sourceId: a.sourceId, roles: ['terminal'] }],
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });
  // Fails if writes stop locking and rechecking fresh Admin authority against the saved base.
  it('serializes concurrent edits and refuses an Admin whose membership changed', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const f = await fixture(runtime.db);
        const service = createTrackingService({ database: runtime.db });
        const namespace = await service.createAttemptNamespace(
          f.context,
          f.scope.workspaceId,
          {
            name: 'Delivery',
            producers: [{ sourceId: f.sourceId, roles: ['start', 'terminal'] }],
          },
        );
        const params = {
          workspaceId: f.scope.workspaceId,
          workflowId: f.workflowId,
        };
        const request = {
          baseVersionId: null,
          workflowVersionId: f.versionId,
          namespaceId: namespace.id,
          observationSeconds: 3600,
          correctionSeconds: 86400,
          rules,
        };
        const writes = await Promise.allSettled([
          service.saveTracking(f.context, params, request),
          service.saveTracking(f.context, params, {
            ...request,
            observationSeconds: 7200,
          }),
        ]);
        expect(writes.filter((w) => w.status === 'fulfilled')).toHaveLength(1);
        const rejected = writes.find((w) => w.status === 'rejected');
        expect(rejected).toMatchObject({ reason: { code: 'CONFLICT' } });
        const saved = await service.getTracking(f.context, params);
        await runtime.db
          .updateTable('organization_memberships')
          .set({ role: 'member' })
          .where('org_id', '=', f.scope.orgId)
          .where('user_id', '=', f.graph.user.id)
          .execute();
        await expect(
          service.saveTracking(f.context, params, {
            ...request,
            baseVersionId: saved.current!.id,
          }),
        ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
        expect(
          (await service.getTracking(f.context, params)).versions,
        ).toHaveLength(1);
      },
      { maxConnections: 3 },
    );
  });
});

// Fails if HTTP validation/auth wiring is lost or a revoked source permanently
// strands the workflow's namespace. Historical grants must retain their IDs.
it('configures tracking through HTTP and authorizes replacement producers without changing operation identity', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const f = await fixture(runtime.db);
    const sibling = await workspaceBuilder({
      orgId: f.scope.orgId,
      createdBy: f.graph.user.id,
    }).insert(runtime.db);
    const foreign = await fixture(runtime.db, {
      ...f.graph,
      workspace: sibling,
    });
    let principal = f.context.principal;
    const app = await performanceApp(runtime, () => principal);
    const headers = { authorization: 'Bearer synthetic-performance-admin' };
    const base = `/v1/workspaces/${f.scope.workspaceId}`;
    try {
      const created = await app.inject({
        method: 'POST',
        url: `${base}/attempt-namespaces`,
        headers,
        payload: {
          name: 'Delivery',
          producers: [{ sourceId: f.sourceId, roles: ['start', 'terminal'] }],
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const namespace = attemptNamespaceSchema.parse(created.json());
      const input = {
        baseVersionId: null,
        workflowVersionId: f.versionId,
        namespaceId: namespace.id,
        observationSeconds: 60,
        correctionSeconds: 60,
        rules,
      };
      const saved = await app.inject({
        method: 'PUT',
        url: `${base}/workflows/${f.workflowId}/tracking`,
        headers,
        payload: input,
      });
      expect(saved.statusCode, saved.body).toBe(200);
      const first = workflowTrackingSchema.parse(saved.json());
      const invalid = await app.inject({
        method: 'PUT',
        url: `${base}/workflows/${f.workflowId}/tracking`,
        headers,
        payload: {
          ...input,
          baseVersionId: first.current!.id,
          rules: { ...rules, success: rules.start },
        },
      });
      expect(invalid.statusCode).toBe(400);
      const replacement = await runtime.db
        .insertInto('journey_sources')
        .values({
          org_id: f.scope.orgId,
          workspace_id: f.scope.workspaceId,
          kind: 'node',
          label: 'Replacement',
          created_by: f.graph.user.id,
          secret_sha256: createHash('sha256')
            .update(`${f.sourceId}-replacement`)
            .digest('hex'),
          secret_hint: 'next',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const historical = await runtime.db
        .selectFrom('attempt_namespace_sources')
        .select('id')
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('namespace_id', '=', namespace.id)
        .execute();
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `${base}/journey-sources/${f.sourceId}`,
            headers,
          })
        ).statusCode,
      ).toBe(200);
      const producersUrl = `${base}/attempt-namespaces/${namespace.id}/producers`;
      expect(
        (
          await app.inject({
            method: 'POST',
            url: producersUrl,
            headers,
            payload: {
              producers: [{ sourceId: foreign.sourceId, roles: ['terminal'] }],
            },
          })
        ).statusCode,
      ).toBe(404);
      const additions = {
        producers: [
          {
            sourceId: replacement.id,
            roles: ['start', 'progress', 'terminal'],
          },
        ],
      };
      await runtime.db
        .updateTable('journey_sources')
        .set({
          kind: 'browser',
          public_key: 'synthetic-replacement-browser-public-key',
        })
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('id', '=', replacement.id)
        .execute();
      expect(
        (
          await app.inject({
            method: 'POST',
            url: producersUrl,
            headers,
            payload: additions,
          })
        ).statusCode,
      ).toBe(400);
      await runtime.db
        .updateTable('journey_sources')
        .set({ kind: 'node', public_key: null })
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('id', '=', replacement.id)
        .execute();
      const added = await app.inject({
        method: 'POST',
        url: producersUrl,
        headers,
        payload: additions,
      });
      expect(added.statusCode, added.body).toBe(200);
      expect(attemptNamespaceSchema.parse(added.json()).producers).toEqual([
        { sourceId: replacement.id, roles: ['start', 'progress', 'terminal'] },
      ]);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: producersUrl,
            headers,
            payload: additions,
          })
        ).statusCode,
      ).toBe(200);
      const retained = await runtime.db
        .selectFrom('attempt_namespace_sources')
        .select('id')
        .where('org_id', '=', f.scope.orgId)
        .where('workspace_id', '=', f.scope.workspaceId)
        .where('namespace_id', '=', namespace.id)
        .execute();
      expect(retained).toHaveLength(5);
      expect(retained).toEqual(expect.arrayContaining(historical));
      const next = await app.inject({
        method: 'PUT',
        url: `${base}/workflows/${f.workflowId}/tracking`,
        headers,
        payload: {
          ...input,
          baseVersionId: first.current!.id,
          observationSeconds: 120,
        },
      });
      expect(next.statusCode, next.body).toBe(200);
      const member = await userBuilder().insert(runtime.db);
      await membershipBuilder({
        orgId: f.scope.orgId,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      principal = {
        ...f.context.principal,
        mode: 'direct_user',
        externalAuthSessionId: 'synthetic-member-session',
        caller: { type: 'user', externalAuthUserId: member.external_auth_id },
        authority: { externalAuthUserId: member.external_auth_id },
      };
      expect(
        (
          await app.inject({
            method: 'POST',
            url: producersUrl,
            headers,
            payload: additions,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${base}/workflows/${f.workflowId}/tracking`,
            headers,
            payload: input,
          })
        ).statusCode,
      ).toBe(403);
      const read = await app.inject({
        method: 'GET',
        url: `${base}/workflows/${f.workflowId}/tracking`,
        headers,
      });
      expect(read.statusCode, read.body).toBe(200);
      expect(
        workflowTrackingSchema
          .parse(read.json())
          .versions.map((v) => v.namespaceId),
      ).toEqual([namespace.id, namespace.id]);
    } finally {
      await app.close();
    }
  });
});
