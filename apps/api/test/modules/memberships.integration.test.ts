import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  ExternalAuthAdapterError,
  type ExternalAuthErrorKind,
} from '../../src/ports/external-auth-error.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-16T09:00:00.000Z');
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

describe('organization membership lifecycle', () => {
  it('promotes external-first, demotes and removes local-first, and prevents members from managing the organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-membership-admin',
        orgExternalAuthId: 'external-membership-org',
      });
      const memberUser = await userBuilder({
        externalAuthId: 'external-member-user',
      }).insert(runtime.db);
      const member = await membershipBuilder({
        orgId: graph.organization.id,
        userId: memberUser.id,
        externalAuthId: 'external-member-membership',
        role: 'member',
      }).insert(runtime.db);
      let currentExternalUserId = graph.user.external_auth_id;
      const calls: string[] = [];
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve({
              mode: 'direct_user',
              caller: {
                type: 'user',
                externalAuthUserId: currentExternalUserId,
              },
              authority: { externalAuthUserId: currentExternalUserId },
              externalAuthOrgId: graph.organization.external_auth_id!,
              externalAuthSessionId: 'session-membership-test',
              tokenId: 'token-membership-test',
              issuedAt: new Date('2026-08-16T08:00:00.000Z'),
              expiresAt: new Date('2026-08-16T10:00:00.000Z'),
            } satisfies AuthenticatedPrincipal),
        },
        externalAuth: createExternalAuthStub({
          updateMembership: async ({ externalMembershipId, role }) => {
            const local = await runtime.db
              .selectFrom('organization_memberships')
              .select('role')
              .where('id', '=', member.id)
              .executeTakeFirstOrThrow();
            expect(local.role).toBe('member');
            calls.push(`update:${role}`);
            return {
              externalAuthId: externalMembershipId,
              externalOrgId: graph.organization.external_auth_id!,
              externalUserId: memberUser.external_auth_id,
              role,
              status: 'active',
              updatedAt: NOW,
            };
          },
          deactivateMembership: async (externalMembershipId) => {
            const local = await runtime.db
              .selectFrom('organization_memberships')
              .select('status')
              .where('id', '=', member.id)
              .executeTakeFirstOrThrow();
            expect(local.status).toBe('inactive');
            calls.push('deactivate');
            return {
              externalAuthId: externalMembershipId,
              externalOrgId: graph.organization.external_auth_id!,
              externalUserId: memberUser.external_auth_id,
              role: 'member',
              status: 'inactive',
              updatedAt: NOW,
            };
          },
        }),
        now: () => NOW,
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant,
      });

      currentExternalUserId = memberUser.external_auth_id;
      const forbidden = await app.inject({
        method: 'GET',
        url: `/v1/organizations/${graph.organization.id}/memberships`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(forbidden.statusCode).toBe(403);

      currentExternalUserId = graph.user.external_auth_id;

      const selfDemotion = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${graph.organization.id}/memberships/${graph.membership.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'self-demotion',
        },
        payload: { role: 'member' },
      });
      expect(selfDemotion.statusCode).toBe(409);

      const promoted = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'promote-member',
        },
        payload: { role: 'admin' },
      });
      expect(promoted.statusCode, promoted.body).toBe(200);
      expect(promoted.json()).toMatchObject({
        membership: { role: 'admin', status: 'active' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin']);
      const replayedPromotion = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'promote-member',
        },
        payload: { role: 'admin' },
      });
      expect(replayedPromotion.statusCode, replayedPromotion.body).toBe(200);
      expect(replayedPromotion.json()).toMatchObject({
        membership: { id: member.id, role: 'admin' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin']);

      const selfRemoval = await app.inject({
        method: 'DELETE',
        url: `/v1/organizations/${graph.organization.id}/memberships/${graph.membership.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'admin-self-removal',
        },
      });
      expect(selfRemoval.statusCode, selfRemoval.body).toBe(409);

      const demoted = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'demote-member',
        },
        payload: { role: 'member' },
      });
      expect(demoted.statusCode, demoted.body).toBe(200);
      expect(demoted.json()).toMatchObject({
        membership: { role: 'member', status: 'active' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin', 'update:member']);
      const replayedDemotion = await app.inject({
        method: 'PATCH',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'demote-member',
        },
        payload: { role: 'member' },
      });
      expect(replayedDemotion.statusCode, replayedDemotion.body).toBe(200);
      expect(replayedDemotion.json()).toMatchObject({
        membership: { id: member.id, role: 'member' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin', 'update:member']);

      const removed = await app.inject({
        method: 'DELETE',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'remove-member',
        },
      });
      expect(removed.statusCode, removed.body).toBe(200);
      expect(removed.json()).toMatchObject({
        membership: { status: 'inactive' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin', 'update:member', 'deactivate']);
      const replayedRemoval = await app.inject({
        method: 'DELETE',
        url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'remove-member',
        },
      });
      expect(replayedRemoval.statusCode, replayedRemoval.body).toBe(200);
      expect(replayedRemoval.json()).toMatchObject({
        membership: { id: member.id, status: 'inactive' },
        authSync: 'converged',
      });
      expect(calls).toEqual(['update:admin', 'update:member', 'deactivate']);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', graph.organization.id)
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .execute(),
      ).toEqual([
        { action: 'membership.promoted' },
        { action: 'membership.demoted' },
        { action: 'membership.removed' },
      ]);

      await app.close();
    });
  }, 120_000);

  it.each([
    {
      kind: 'transport_before_send' as ExternalAuthErrorKind,
      responseStatus: 202,
      responseBody: {},
      expectedStatus: 'in_progress',
      expectedErrorCode: 'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND',
      retryAfterMs: null,
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
    },
    {
      kind: 'conflict_or_invalid_state' as ExternalAuthErrorKind,
      responseStatus: 202,
      responseBody: {},
      expectedStatus: 'in_progress',
      expectedErrorCode: 'EXTERNAL_AUTH_STATE_CONFLICT',
      retryAfterMs: null,
      nextAttemptAt: new Date(NOW.getTime() + 60_000),
    },
    {
      kind: 'rate_limited' as ExternalAuthErrorKind,
      responseStatus: 202,
      responseBody: {},
      expectedStatus: 'outcome_unknown',
      expectedErrorCode: 'EXTERNAL_AUTH_RATE_LIMITED',
      retryAfterMs: 120_000,
      nextAttemptAt: new Date(NOW.getTime() + 120_000),
    },
    // A conclusive rejection is not rescheduled: the grant fails upstream.
    {
      kind: 'authentication_or_configuration' as ExternalAuthErrorKind,
      responseStatus: 502,
      responseBody: { code: 'UPSTREAM_REJECTED' },
      expectedStatus: 'failed',
      expectedErrorCode: 'EXTERNAL_AUTH_CONFIGURATION_ERROR',
      retryAfterMs: null,
      nextAttemptAt: null,
    },
  ])(
    'records a $kind promotion failure as $expectedStatus without granting the role',
    async ({
      kind,
      responseStatus,
      responseBody,
      expectedStatus,
      expectedErrorCode,
      retryAfterMs,
      nextAttemptAt,
    }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: `promotion-${kind}-admin`,
          orgExternalAuthId: `promotion-${kind}-org`,
        });
        const memberUser = await userBuilder({
          externalAuthId: `promotion-${kind}-member`,
        }).insert(runtime.db);
        const member = await membershipBuilder({
          orgId: graph.organization.id,
          userId: memberUser.id,
          externalAuthId: `promotion-${kind}-membership`,
          role: 'member',
        }).insert(runtime.db);
        let providerCalls = 0;
        const app = await buildApp({
          config,
          database: databaseWithoutClose(runtime),
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () =>
                Promise.resolve({
                  mode: 'direct_user' as const,
                  caller: {
                    type: 'user' as const,
                    externalAuthUserId: graph.user.external_auth_id,
                  },
                  authority: {
                    externalAuthUserId: graph.user.external_auth_id,
                  },
                  externalAuthOrgId: graph.organization.external_auth_id!,
                  externalAuthSessionId: `session-${kind}`,
                  tokenId: `token-${kind}`,
                  issuedAt: new Date('2026-08-16T08:00:00.000Z'),
                  expiresAt: new Date('2026-08-16T10:00:00.000Z'),
                }),
            },
            externalAuth: createExternalAuthStub({
              updateMembership: () => {
                providerCalls += 1;
                throw new ExternalAuthAdapterError(kind, retryAfterMs);
              },
            }),
            now: () => NOW,
          },
        });

        const response = await app.inject({
          method: 'PATCH',
          url: `/v1/organizations/${graph.organization.id}/memberships/${member.id}`,
          headers: {
            authorization: 'Bearer test-access-token',
            'idempotency-key': `promotion-${kind}`,
          },
          payload: { role: 'admin' },
        });
        expect(response.statusCode, response.body).toBe(responseStatus);
        expect(response.json()).toMatchObject(responseBody);
        const operation = await runtime.db
          .selectFrom('auth_sync_operations')
          .selectAll()
          .where('initiator_user_id', '=', graph.user.id)
          .where('idempotency_key', '=', `promotion-${kind}`)
          .executeTakeFirstOrThrow();
        expect(operation).toMatchObject({
          status: expectedStatus,
          last_error_code: expectedErrorCode,
          lease_token: null,
          lease_expires_at: null,
          next_attempt_at: nextAttemptAt,
        });
        expect(providerCalls).toBe(1);
        expect(
          await runtime.db
            .selectFrom('organization_memberships')
            .select('role')
            .where('id', '=', member.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({ role: 'member' });
        await app.close();
      });
    },
    120_000,
  );

  it('rejects a claimed agent before it can leave an organization for its authority', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        role: 'member',
        userExternalAuthId: 'external-agent-authority',
        orgExternalAuthId: 'external-agent-leave-org',
      });
      const organizationAdmin = await userBuilder().insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: organizationAdmin.id,
        role: 'admin',
      }).insert(runtime.db);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve({
                mode: 'claimed_agent' as const,
                caller: {
                  type: 'agent' as const,
                  ref: 'agent-registration-leave-test',
                },
                authority: {
                  externalAuthUserId: graph.user.external_auth_id,
                },
                externalAuthOrgId: graph.organization.external_auth_id!,
                scopes: ['product:access'],
                tokenId: 'agent-token-leave-test',
                issuedAt: new Date('2026-08-16T08:00:00.000Z'),
                expiresAt: new Date('2026-08-16T10:00:00.000Z'),
              }),
          },
          agentCredentialValidator: {
            validateCredential: () =>
              Promise.resolve({
                credentialStatus: 'valid' as const,
                registrationId: 'agent-registration-leave-test',
                externalAuthOrgId: graph.organization.external_auth_id!,
                registrationStatus: 'verified' as const,
              }),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/leave`,
        headers: {
          authorization: 'Bearer claimed-agent-token',
          'idempotency-key': 'claimed-agent-leave',
        },
      });

      expect(response.statusCode, response.body).toBe(403);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select('status')
          .where('id', '=', graph.membership.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'active' });
      await app.close();
    });
  }, 120_000);

  it.each(['direct_user', 'impersonated_user'] as const)(
    'lets a non-final member leave through the %s authentication mode and returns the next usable organization context',
    async (mode) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db, {
          role: 'member',
          userExternalAuthId: 'external-leaving-member',
          orgExternalAuthId: 'external-leaving-org',
        });
        const firstOrgAdmin = await userBuilder().insert(runtime.db);
        await membershipBuilder({
          orgId: graph.organization.id,
          userId: firstOrgAdmin.id,
          role: 'admin',
        }).insert(runtime.db);
        const secondOrgAdmin = await userBuilder().insert(runtime.db);
        const secondOrganization = await organizationBuilder({
          createdBy: secondOrgAdmin.id,
          externalAuthId: 'external-next-org',
          name: 'Next Organization',
        }).insert(runtime.db);
        await membershipBuilder({
          orgId: secondOrganization.id,
          userId: secondOrgAdmin.id,
          role: 'admin',
        }).insert(runtime.db);
        await membershipBuilder({
          orgId: secondOrganization.id,
          userId: graph.user.id,
          role: 'member',
        }).insert(runtime.db);
        const secondWorkspace = await workspaceBuilder({
          orgId: secondOrganization.id,
          createdBy: secondOrgAdmin.id,
          name: 'Next Workspace',
        }).insert(runtime.db);
        let signedExternalOrgId = secondOrganization.external_auth_id!;
        const app = await buildApp({
          config,
          database: databaseWithoutClose(runtime),
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () =>
                Promise.resolve(
                  mode === 'direct_user'
                    ? {
                        mode,
                        caller: {
                          type: 'user' as const,
                          externalAuthUserId: graph.user.external_auth_id,
                        },
                        authority: {
                          externalAuthUserId: graph.user.external_auth_id,
                        },
                        externalAuthOrgId: signedExternalOrgId,
                        externalAuthSessionId: 'session-leave-test',
                        tokenId: 'token-leave-test',
                        issuedAt: new Date('2026-08-16T08:00:00.000Z'),
                        expiresAt: new Date('2026-08-16T10:00:00.000Z'),
                      }
                    : {
                        mode,
                        caller: {
                          type: 'support' as const,
                          ref: 'staff-leave-test@example.com',
                        },
                        authority: {
                          externalAuthUserId: graph.user.external_auth_id,
                        },
                        externalAuthOrgId: signedExternalOrgId,
                        externalAuthSessionId:
                          'impersonation-session-leave-test',
                        tokenId: 'impersonation-token-leave-test',
                        issuedAt: new Date('2026-08-16T08:00:00.000Z'),
                        expiresAt: new Date('2026-08-16T10:00:00.000Z'),
                      },
                ),
            },
            externalAuth: createExternalAuthStub({
              deactivateMembership: (externalMembershipId) =>
                Promise.resolve({
                  externalAuthId: externalMembershipId,
                  externalOrgId: graph.organization.external_auth_id!,
                  externalUserId: graph.user.external_auth_id,
                  role: 'member',
                  status: 'inactive',
                  updatedAt: NOW,
                }),
            }),
            now: () => NOW,
          },
        });

        const wrongSignedContext = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${graph.organization.id}/leave`,
          headers: {
            authorization: 'Bearer test-access-token',
            'idempotency-key': 'leave-with-wrong-signed-context',
          },
        });
        expect(wrongSignedContext.statusCode, wrongSignedContext.body).toBe(
          404,
        );
        expect(
          await runtime.db
            .selectFrom('organization_memberships')
            .select('status')
            .where('id', '=', graph.membership.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({ status: 'active' });

        signedExternalOrgId = graph.organization.external_auth_id!;
        const response = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${graph.organization.id}/leave`,
          headers: {
            authorization: 'Bearer test-access-token',
            'idempotency-key': 'leave-first-organization',
          },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({
          membership: { id: graph.membership.id, status: 'inactive' },
          nextContext: {
            organization: { id: secondOrganization.id },
            workspace: { id: secondWorkspace.id },
          },
        });
        await app.close();
      });
    },
    120_000,
  );
});
