import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';
import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T06:00:00.000Z');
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

function databaseWithoutClose(runtime: DatabaseRuntime): DatabaseRuntime {
  return { ...runtime, close: () => Promise.resolve() };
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
    externalAuthSessionId: 'session-workspace-test',
    tokenId: 'token-workspace-test',
    issuedAt: new Date('2026-08-16T05:00:00.000Z'),
    expiresAt: new Date('2026-08-16T07:00:00.000Z'),
  };
}

async function buildWorkspaceApp(input: {
  runtime: DatabaseRuntime;
  currentPrincipal: () => AuthenticatedPrincipal;
}) {
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(input.currentPrincipal()),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  return buildApp({
    config,
    database: databaseWithoutClose(input.runtime),
    authTenant,
  });
}

describe('workspace lifecycle', () => {
  it('creates exact-host-unique workspaces while preserving paths, distinguishing www, and allowing cross-organization reuse', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-workspace-admin',
        orgExternalAuthId: 'external-workspace-primary-org',
      });
      const secondCreator = await userBuilder().insert(runtime.db);
      const secondOrganization = await organizationBuilder({
        createdBy: secondCreator.id,
        externalAuthId: 'external-workspace-second-org',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: secondOrganization.id,
        userId: graph.user.id,
        role: 'admin',
      }).insert(runtime.db);
      await workspaceBuilder({
        orgId: secondOrganization.id,
        createdBy: secondCreator.id,
      }).insert(runtime.db);
      let currentPrincipal = principal({
        externalAuthUserId: graph.user.external_auth_id,
        externalAuthOrgId: graph.organization.external_auth_id!,
      });
      const app = await buildWorkspaceApp({
        runtime,
        currentPrincipal: () => currentPrincipal,
      });

      const create = (websiteUrl: string, name: string) =>
        app.inject({
          method: 'POST',
          url: `/v1/organizations/${
            currentPrincipal.externalAuthOrgId ===
            graph.organization.external_auth_id
              ? graph.organization.id
              : secondOrganization.id
          }/workspaces`,
          headers: { authorization: 'Bearer test-access-token' },
          payload: { name, websiteUrl },
        });

      const apex = await create(
        'https://product.example/path?campaign=ignored#section',
        'Apex Product',
      );
      expect(apex.statusCode, apex.body).toBe(201);
      expect(apex.json()).toMatchObject({
        orgId: graph.organization.id,
        name: 'Apex Product',
        websiteUrl: 'https://product.example/path',
        normalizedDomain: 'product.example',
      });
      expect(apex.json<{ ingestionKey: string }>().ingestionKey).toMatch(
        /^[A-Za-z0-9_-]{43}$/,
      );

      const sameHostDifferentPath = await create(
        'product.example/another-path',
        'Duplicate Host',
      );
      expect(sameHostDifferentPath.statusCode).toBe(409);

      const www = await create('www.product.example', 'WWW Product');
      expect(www.statusCode, www.body).toBe(201);
      expect(www.json()).toMatchObject({
        normalizedDomain: 'www.product.example',
      });

      currentPrincipal = principal({
        externalAuthUserId: graph.user.external_auth_id,
        externalAuthOrgId: secondOrganization.external_auth_id!,
      });
      const crossOrganization = await create(
        'product.example/other-tenant',
        'Other Tenant Product',
      );
      expect(crossOrganization.statusCode, crossOrganization.body).toBe(201);
      expect(crossOrganization.json()).toMatchObject({
        orgId: secondOrganization.id,
        normalizedDomain: 'product.example',
      });

      await app.close();
    });
  }, 120_000);

  it('lets members read every undeleted workspace but denies create, rename, and delete without changing state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-workspace-member',
      });
      const app = await buildWorkspaceApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const list = await app.inject({
        method: 'GET',
        url: `/v1/organizations/${graph.organization.id}/workspaces`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(list.json()).toMatchObject({
        items: [{ id: graph.workspace.id, orgId: graph.organization.id }],
        nextCursor: null,
      });
      const get = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${graph.workspace.id}`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(get.statusCode, get.body).toBe(200);
      expect(get.json()).toMatchObject({ id: graph.workspace.id });

      for (const mutation of [
        {
          method: 'POST' as const,
          url: `/v1/organizations/${graph.organization.id}/workspaces`,
          payload: { name: 'Forbidden', websiteUrl: 'forbidden.example' },
        },
        {
          method: 'PATCH' as const,
          url: `/v1/workspaces/${graph.workspace.id}`,
          payload: { name: 'Forbidden Rename' },
        },
        {
          method: 'DELETE' as const,
          url: `/v1/workspaces/${graph.workspace.id}`,
        },
      ]) {
        const response = await app.inject({
          ...mutation,
          headers: { authorization: 'Bearer test-access-token' },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ code: 'ADMIN_REQUIRED' });
      }
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(['name', 'deleted_at'])
          .where('id', '=', graph.workspace.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ name: graph.workspace.name, deleted_at: null });

      await app.close();
    });
  }, 120_000);

  it('renames an undeleted workspace and paginates the complete member-visible list without exposing scope in cursors', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-workspace-pagination-admin',
      });
      const second = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
        name: 'Second Workspace',
      }).insert(runtime.db);
      await runtime.db
        .updateTable('workspaces')
        .set({ created_at: new Date('2026-08-14T00:00:00.000Z') })
        .where('id', '=', graph.workspace.id)
        .execute();
      await runtime.db
        .updateTable('workspaces')
        .set({ created_at: new Date('2026-08-15T00:00:00.000Z') })
        .where('id', '=', second.id)
        .execute();
      const app = await buildWorkspaceApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const renamed = await app.inject({
        method: 'PATCH',
        url: `/v1/workspaces/${second.id}`,
        headers: { authorization: 'Bearer test-access-token' },
        payload: { name: 'Renamed Workspace' },
      });
      expect(renamed.statusCode, renamed.body).toBe(200);
      expect(renamed.json()).toMatchObject({
        id: second.id,
        name: 'Renamed Workspace',
      });

      const firstPage = await app.inject({
        method: 'GET',
        url: `/v1/organizations/${graph.organization.id}/workspaces?limit=1`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(firstPage.statusCode, firstPage.body).toBe(200);
      const firstBody = firstPage.json<{
        items: Array<{ id: string }>;
        nextCursor: string;
      }>();
      expect(firstBody.items).toHaveLength(1);
      expect(firstBody.items[0]).toMatchObject({ id: graph.workspace.id });
      expect(firstBody.nextCursor).not.toContain(graph.organization.id);

      const secondPage = await app.inject({
        method: 'GET',
        url: `/v1/organizations/${graph.organization.id}/workspaces?limit=1&cursor=${encodeURIComponent(firstBody.nextCursor)}`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(secondPage.statusCode, secondPage.body).toBe(200);
      expect(secondPage.json()).toMatchObject({
        items: [{ id: second.id, name: 'Renamed Workspace' }],
        nextCursor: null,
      });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('resource_id', '=', second.id)
          .execute(),
      ).toEqual([{ action: 'workspace.renamed' }]);

      await app.close();
    });
  }, 120_000);

  it('soft-deletes a non-final workspace atomically, returns the deterministic fallback, rejects its key, and retains history', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-workspace-delete-admin',
      });
      const deletedCandidate = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
        name: 'Delete Me',
        ingestionKey: 'delete-me-ingestion-key',
      }).insert(runtime.db);
      const app = await buildWorkspaceApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const response = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${deletedCandidate.id}`,
        headers: { authorization: 'Bearer test-access-token' },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        deletedWorkspaceId: deletedCandidate.id,
        fallbackWorkspace: {
          id: graph.workspace.id,
          orgId: graph.organization.id,
          name: graph.workspace.name,
          websiteUrl: graph.workspace.website_url,
          normalizedDomain: graph.workspace.normalized_domain,
        },
      });
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(['deleted_at', 'deleted_by', 'updated_at'])
          .where('id', '=', deletedCandidate.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        deleted_at: NOW,
        deleted_by: graph.user.id,
        updated_at: NOW,
      });
      await expect(
        accessContextService.resolveIngestionTarget(
          runtime.db,
          deletedCandidate.ingestion_key,
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('id', '=', deletedCandidate.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '1' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('resource_id', '=', deletedCandidate.id)
          .execute(),
      ).toEqual([{ action: 'workspace.deleted' }]);

      await app.close();
    });
  }, 120_000);

  it('serializes concurrent deletion so an organization always retains one undeleted workspace and hides cross-tenant selectors', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-workspace-concurrency-admin',
      });
      const secondWorkspace = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const otherGraph = await insertActiveOrganizationGraph(runtime.db);
      const app = await buildWorkspaceApp({
        runtime,
        currentPrincipal: () =>
          principal({
            externalAuthUserId: graph.user.external_auth_id,
            externalAuthOrgId: graph.organization.external_auth_id!,
          }),
      });

      const crossTenant = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${otherGraph.workspace.id}`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(crossTenant.statusCode).toBe(404);

      const results = await Promise.all([
        app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${graph.workspace.id}`,
          headers: { authorization: 'Bearer test-access-token' },
        }),
        app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${secondWorkspace.id}`,
          headers: { authorization: 'Bearer test-access-token' },
        }),
      ]);
      expect(results.map((result) => result.statusCode).sort()).toEqual([
        200, 409,
      ]);
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .where('org_id', '=', graph.organization.id)
          .where('deleted_at', 'is', null)
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '1' });

      await app.close();
    });
  }, 120_000);
});
