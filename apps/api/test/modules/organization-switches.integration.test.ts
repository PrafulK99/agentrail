import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T05:30:00.000Z');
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
  externalAuthOrgId?: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthSessionId: 'session-switch-test',
    tokenId: 'token-switch-test',
    issuedAt: new Date('2026-08-16T04:30:00.000Z'),
    expiresAt: new Date('2026-08-16T06:30:00.000Z'),
    ...(input.externalAuthOrgId
      ? { externalAuthOrgId: input.externalAuthOrgId }
      : {}),
  };
}

async function buildSwitchApp(input: {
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

describe('stateless organization switching', () => {
  it('prepares an unscoped target using the deterministic or supplied valid workspace without persisting switch state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-switch-user',
      }).insert(runtime.db);
      const creator = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: creator.id,
        externalAuthId: 'external-switch-target',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organization.id,
        userId: user.id,
        role: 'member',
      }).insert(runtime.db);
      const earliestWorkspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: creator.id,
        name: 'Earliest',
      }).insert(runtime.db);
      const preferredWorkspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: creator.id,
        name: 'Preferred',
      }).insert(runtime.db);
      await runtime.db
        .updateTable('workspaces')
        .set({ created_at: new Date('2026-08-14T00:00:00.000Z') })
        .where('id', '=', earliestWorkspace.id)
        .execute();
      await runtime.db
        .updateTable('workspaces')
        .set({ created_at: new Date('2026-08-15T00:00:00.000Z') })
        .where('id', '=', preferredWorkspace.id)
        .execute();
      const app = await buildSwitchApp({
        runtime,
        currentPrincipal: () =>
          principal({ externalAuthUserId: user.external_auth_id }),
      });

      const defaultResponse = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/prepare',
        headers: { authorization: 'Bearer test-access-token' },
        payload: { targetOrgId: organization.id },
      });
      expect(defaultResponse.statusCode, defaultResponse.body).toBe(200);
      expect(defaultResponse.json()).toEqual({
        orgId: organization.id,
        externalAuthOrgId: organization.external_auth_id,
        workspaceId: earliestWorkspace.id,
      });

      const preferredResponse = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/prepare',
        headers: { authorization: 'Bearer test-access-token' },
        payload: {
          targetOrgId: organization.id,
          preferredWorkspaceId: preferredWorkspace.id,
        },
      });
      expect(preferredResponse.statusCode, preferredResponse.body).toBe(200);
      expect(preferredResponse.json()).toEqual({
        orgId: organization.id,
        externalAuthOrgId: organization.external_auth_id,
        workspaceId: preferredWorkspace.id,
      });
      expect(preferredResponse.body).not.toMatch(/token|nonce|refresh/i);
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '0' });

      await app.close();
    });
  }, 120_000);

  it('rejects supplied missing, deleted, and cross-organization workspace preferences with the same safe 404', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-invalid-workspace-user',
      }).insert(runtime.db);
      const firstCreator = await userBuilder().insert(runtime.db);
      const secondCreator = await userBuilder().insert(runtime.db);
      const targetOrganization = await organizationBuilder({
        createdBy: firstCreator.id,
      }).insert(runtime.db);
      const otherOrganization = await organizationBuilder({
        createdBy: secondCreator.id,
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: targetOrganization.id,
        userId: user.id,
      }).insert(runtime.db);
      const validWorkspace = await workspaceBuilder({
        orgId: targetOrganization.id,
        createdBy: firstCreator.id,
      }).insert(runtime.db);
      const deletedWorkspace = await workspaceBuilder({
        orgId: targetOrganization.id,
        createdBy: firstCreator.id,
        deletedBy: firstCreator.id,
        deletedAt: NOW,
      }).insert(runtime.db);
      const crossOrganizationWorkspace = await workspaceBuilder({
        orgId: otherOrganization.id,
        createdBy: secondCreator.id,
      }).insert(runtime.db);
      const app = await buildSwitchApp({
        runtime,
        currentPrincipal: () =>
          principal({ externalAuthUserId: user.external_auth_id }),
      });

      const valid = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/prepare',
        headers: { authorization: 'Bearer test-access-token' },
        payload: {
          targetOrgId: targetOrganization.id,
          preferredWorkspaceId: validWorkspace.id,
        },
      });
      expect(valid.statusCode, valid.body).toBe(200);

      for (const preferredWorkspaceId of [
        '00000000-0000-7000-8000-000000000000',
        deletedWorkspace.id,
        crossOrganizationWorkspace.id,
      ]) {
        const response = await app.inject({
          method: 'POST',
          url: '/v1/organization-switches/prepare',
          headers: { authorization: 'Bearer test-access-token' },
          payload: { targetOrgId: targetOrganization.id, preferredWorkspaceId },
        });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({
          code: 'NOT_FOUND',
          message:
            'This workspace does not exist or you do not have access to it.',
        });
      }

      await app.close();
    });
  }, 120_000);

  it('validates only the organization signed into the candidate token and returns its deterministic context', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'external-validate-switch-user',
      }).insert(runtime.db);
      const creator = await userBuilder().insert(runtime.db);
      const organization = await organizationBuilder({
        createdBy: creator.id,
        externalAuthId: 'external-validate-switch-org',
        name: 'Validated Organization',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organization.id,
        userId: user.id,
        role: 'admin',
      }).insert(runtime.db);
      const workspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: creator.id,
        name: 'Validated Workspace',
      }).insert(runtime.db);
      let currentPrincipal = principal({
        externalAuthUserId: user.external_auth_id,
        externalAuthOrgId: organization.external_auth_id!,
      });
      const app = await buildSwitchApp({
        runtime,
        currentPrincipal: () => currentPrincipal,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/validate',
        headers: { authorization: 'Bearer candidate-access-token' },
        payload: { targetOrgId: organization.id },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        organization: {
          id: organization.id,
          name: 'Validated Organization',
        },
        role: 'admin',
        journeyAlertEmails: true,
        capabilities: [],
        workspace: {
          id: workspace.id,
          orgId: organization.id,
          name: 'Validated Workspace',
          websiteUrl: workspace.website_url,
          normalizedDomain: workspace.normalized_domain,
        },
        workspaces: {
          items: [
            {
              id: workspace.id,
              orgId: organization.id,
              name: 'Validated Workspace',
              websiteUrl: workspace.website_url,
              normalizedDomain: workspace.normalized_domain,
            },
          ],
          nextCursor: null,
        },
      });

      currentPrincipal = principal({
        externalAuthUserId: user.external_auth_id,
        externalAuthOrgId: 'external-wrong-organization',
      });
      const rejected = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/validate',
        headers: { authorization: 'Bearer wrong-candidate-token' },
        payload: { targetOrgId: organization.id },
      });
      expect(rejected.statusCode).toBe(403);
      expect(rejected.body).not.toContain('Validated Organization');

      await app.close();
    });
  }, 120_000);
});
