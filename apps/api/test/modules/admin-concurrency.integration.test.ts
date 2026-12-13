import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { accessContextService } from '../../src/access/access-context-service.js';
import { createInvitationService } from '../../src/modules/invitations/service.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T10:00:00.000Z');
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

describe('last-admin concurrency', () => {
  it('rechecks admin authority under the mutation lock before issuing an invitation', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-stale-admin',
        orgExternalAuthId: 'external-stale-admin-org',
      });
      let providerCalls = 0;
      let preflightCalls = 0;
      const principal = {
        mode: 'direct_user' as const,
        caller: {
          type: 'user' as const,
          externalAuthUserId: graph.user.external_auth_id,
        },
        authority: { externalAuthUserId: graph.user.external_auth_id },
        externalAuthOrgId: graph.organization.external_auth_id!,
        externalAuthSessionId: 'session-stale-admin',
        tokenId: 'token-stale-admin',
        issuedAt: new Date('2026-08-16T09:00:00.000Z'),
        expiresAt: new Date('2026-08-16T11:00:00.000Z'),
      };
      const service = createInvitationService({
        database: runtime.db,
        externalAuth: createExternalAuthStub({
          createInvitation: () => {
            providerCalls += 1;
            throw new Error('provider must not be called');
          },
        }),
        accessContext: {
          ...accessContextService,
          requireOrganization: async (...args) => {
            const access = await accessContextService.requireOrganization(
              ...args,
            );
            preflightCalls += 1;
            if (preflightCalls === 1) {
              await runtime.db
                .updateTable('organization_memberships')
                .set({
                  role: 'member',
                  status_changed_at: NOW,
                  status_changed_by: graph.user.id,
                  updated_at: NOW,
                })
                .where('id', '=', graph.membership.id)
                .executeTakeFirstOrThrow();
            }
            return access;
          },
        },
        now: () => NOW,
      });

      await expect(
        service.create(
          {
            principal,
            userId: graph.user.id,
            attribution: {
              caller: { type: 'user', userId: graph.user.id },
              authorityUserId: graph.user.id,
              authenticationMode: 'direct_user',
            },
          },
          graph.organization.id,
          { email: 'blocked-after-demotion@example.com', role: 'member' },
          'stale-admin-invitation',
        ),
      ).rejects.toMatchObject({ code: 'ADMIN_REQUIRED' });
      expect(providerCalls).toBe(0);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select('id')
          .where('org_id', '=', graph.organization.id)
          .execute(),
      ).toHaveLength(0);
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select('id')
          .where('org_id', '=', graph.organization.id)
          .execute(),
      ).toHaveLength(0);
    });
  }, 120_000);

  it('serializes concurrent removals so exactly one active admin remains', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-admin-one',
        orgExternalAuthId: 'external-concurrency-org',
      });
      const secondAdmin = await userBuilder({
        externalAuthId: 'external-admin-two',
      }).insert(runtime.db);
      const secondMembership = await membershipBuilder({
        orgId: graph.organization.id,
        userId: secondAdmin.id,
        externalAuthId: 'external-admin-two-membership',
        role: 'admin',
      }).insert(runtime.db);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: (token) => {
              const externalAuthUserId =
                token === 'admin-one'
                  ? graph.user.external_auth_id
                  : secondAdmin.external_auth_id;
              return Promise.resolve({
                mode: 'direct_user' as const,
                caller: { type: 'user' as const, externalAuthUserId },
                authority: { externalAuthUserId },
                externalAuthOrgId: graph.organization.external_auth_id!,
                externalAuthSessionId: `session-${token}`,
                tokenId: `token-${token}`,
                issuedAt: new Date('2026-08-16T09:00:00.000Z'),
                expiresAt: new Date('2026-08-16T11:00:00.000Z'),
              });
            },
          },
          externalAuth: createExternalAuthStub({
            deactivateMembership: (externalMembershipId) =>
              Promise.resolve({
                externalAuthId: externalMembershipId,
                externalOrgId: graph.organization.external_auth_id!,
                externalUserId:
                  externalMembershipId === graph.membership.external_auth_id
                    ? graph.user.external_auth_id
                    : secondAdmin.external_auth_id,
                role: 'admin',
                status: 'inactive',
                updatedAt: NOW,
              }),
          }),
          now: () => NOW,
        },
      });

      const [first, second] = await Promise.all([
        app.inject({
          method: 'DELETE',
          url: `/v1/organizations/${graph.organization.id}/memberships/${secondMembership.id}`,
          headers: {
            authorization: 'Bearer admin-one',
            'idempotency-key': 'admin-one-removes-two',
          },
        }),
        app.inject({
          method: 'DELETE',
          url: `/v1/organizations/${graph.organization.id}/memberships/${graph.membership.id}`,
          headers: {
            authorization: 'Bearer admin-two',
            'idempotency-key': 'admin-two-removes-one',
          },
        }),
      ]);

      expect([first.statusCode, second.statusCode].sort()).toEqual([200, 403]);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select('id')
          .where('org_id', '=', graph.organization.id)
          .where('role', '=', 'admin')
          .where('status', '=', 'active')
          .execute(),
      ).toHaveLength(1);
      const rejected = first.statusCode === 403 ? first : second;
      expect(rejected.json()).toMatchObject({
        code: 'ORGANIZATION_CONTEXT_INVALID',
      });

      await app.close();
    });
  }, 120_000);
});
