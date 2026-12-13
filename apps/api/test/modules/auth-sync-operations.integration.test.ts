import { randomUUID } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { authSyncOperationLifecycle } from '../../src/modules/auth-sync-operations/operation-lifecycle.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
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

function principal(
  externalAuthUserId: string,
  externalAuthOrgId?: string,
): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority: { externalAuthUserId },
    externalAuthSessionId: 'session-operation-polling',
    tokenId: 'token-operation-polling',
    issuedAt: new Date('2026-08-16T09:00:00.000Z'),
    expiresAt: new Date('2026-08-16T11:00:00.000Z'),
    ...(externalAuthOrgId ? { externalAuthOrgId } : {}),
  };
}

function claimedAgentPrincipal(input: {
  callerRef: string;
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: input.callerRef },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    scopes: ['product:access'],
    tokenId: `token-${input.callerRef}-${input.externalAuthUserId}`,
    issuedAt: new Date('2026-08-16T09:00:00.000Z'),
    expiresAt: new Date('2026-08-16T11:00:00.000Z'),
  };
}

describe('auth-sync operation polling', () => {
  it('lets a delegated non-admin owner poll only when caller and authority both match', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const externalAuthOrgId = 'external-delegated-poll-org';
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        orgExternalAuthId: externalAuthOrgId,
      });
      const authority = await userBuilder({
        externalAuthId: 'external-delegated-poll-authority',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: authority.id,
        role: 'member',
      }).insert(runtime.db);
      const otherAuthority = await userBuilder({
        externalAuthId: 'external-delegated-poll-other-authority',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: otherAuthority.id,
        role: 'member',
      }).insert(runtime.db);
      const callerRef = 'agent_reg_poll_owner';
      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: graph.organization.id,
          action: 'invitation_accept',
          resourceType: 'invitation',
          resourceId: randomUUID(),
          attribution: {
            caller: { type: 'agent', ref: callerRef },
            authorityUserId: authority.id,
            authenticationMode: 'claimed_agent',
          },
          idempotencyKey: 'delegated-poll-owner',
          requestHash: Buffer.alloc(32, 12),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date('2026-08-16T10:01:00.000Z'),
          now: NOW,
        },
      );
      let currentPrincipal = claimedAgentPrincipal({
        callerRef,
        externalAuthUserId: authority.external_auth_id,
        externalAuthOrgId,
      });
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(currentPrincipal),
          },
          agentCredentialValidator: {
            validateCredential: ({ registrationId }) =>
              Promise.resolve({
                credentialStatus: 'valid',
                registrationId,
                externalAuthOrgId,
                registrationStatus: 'verified',
              }),
          },
          externalAuth: createExternalAuthStub(),
          now: () => NOW,
        },
      });
      const url = `/v1/auth-sync-operations/${operation.id}`;

      const owner = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer delegated-owner' },
      });
      expect(owner.statusCode, owner.body).toBe(200);
      expect(owner.json()).toMatchObject({ operationId: operation.id });

      for (const deniedPrincipal of [
        claimedAgentPrincipal({
          callerRef: 'agent_reg_different_caller',
          externalAuthUserId: authority.external_auth_id,
          externalAuthOrgId,
        }),
        claimedAgentPrincipal({
          callerRef,
          externalAuthUserId: otherAuthority.external_auth_id,
          externalAuthOrgId,
        }),
      ]) {
        currentPrincipal = deniedPrincipal;
        const denied = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: 'Bearer delegated-impostor' },
        });
        expect(denied.statusCode, denied.body).toBe(404);
      }

      await app.close();
    });
  }, 120_000);

  it('returns only the safe operation to its unscoped owner and a current same-org admin while every inaccessible lookup is 404', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-operation-owner',
        orgExternalAuthId: 'external-operation-org',
      });
      const admin = await userBuilder({
        externalAuthId: 'external-operation-admin',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: admin.id,
        role: 'admin',
      }).insert(runtime.db);
      const member = await userBuilder({
        externalAuthId: 'external-operation-member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: member.id,
        role: 'member',
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-operation-other-admin',
        orgExternalAuthId: 'external-operation-other-org',
      });

      const operation = await authSyncOperationLifecycle.reserveOperation(
        runtime.db,
        {
          orgId: graph.organization.id,
          action: 'organization_rename',
          resourceType: 'organization',
          resourceId: graph.organization.id,
          attribution: {
            caller: { type: 'user', userId: graph.user.id },
            authorityUserId: graph.user.id,
            authenticationMode: 'direct_user',
          },
          idempotencyKey: 'poll-safe-operation',
          requestHash: Buffer.alloc(32, 7),
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date('2026-08-16T10:01:00.000Z'),
          now: NOW,
        },
      );

      // The durable owner may still inspect only the redacted operation after
      // a later restriction removes their organization access.
      await runtime.db
        .updateTable('organization_memberships')
        .set({
          status: 'inactive',
          status_changed_at: new Date('2026-08-16T10:00:30.000Z'),
          status_changed_by: admin.id,
          updated_at: new Date('2026-08-16T10:00:30.000Z'),
        })
        .where('id', '=', graph.membership.id)
        .executeTakeFirstOrThrow();

      let currentPrincipal = principal(graph.user.external_auth_id);
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () => Promise.resolve(currentPrincipal),
        },
        externalAuth: createExternalAuthStub(),
        now: () => NOW,
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant,
      });
      const url = `/v1/auth-sync-operations/${operation.id}`;

      const ownerResponse = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer owner-token' },
      });
      expect(ownerResponse.statusCode, ownerResponse.body).toBe(200);
      expect(ownerResponse.json()).toEqual({
        operationId: operation.id,
        action: 'organization_rename',
        resourceType: 'organization',
        resourceId: graph.organization.id,
        status: 'pending',
        errorCode: null,
        createdAt: operation.createdAt.toISOString(),
        updatedAt: operation.updatedAt.toISOString(),
        statusChangedAt: operation.statusChangedAt.toISOString(),
        pollUrl: url,
      });

      currentPrincipal = principal(
        admin.external_auth_id,
        graph.organization.external_auth_id!,
      );
      const adminResponse = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer admin-token' },
      });
      expect(adminResponse.statusCode, adminResponse.body).toBe(200);
      expect(adminResponse.json()).toEqual(ownerResponse.json());

      const deniedPrincipals = [
        principal(
          member.external_auth_id,
          graph.organization.external_auth_id!,
        ),
        principal(
          other.user.external_auth_id,
          other.organization.external_auth_id!,
        ),
        principal(admin.external_auth_id),
      ];
      for (const deniedPrincipal of deniedPrincipals) {
        currentPrincipal = deniedPrincipal;
        const denied = await app.inject({
          method: 'GET',
          url,
          headers: { authorization: 'Bearer denied-token' },
        });
        expect(denied.statusCode, denied.body).toBe(404);
        expect(denied.json()).toMatchObject({ code: 'NOT_FOUND' });
      }

      currentPrincipal = principal(admin.external_auth_id);
      const unknown = await app.inject({
        method: 'GET',
        url: `/v1/auth-sync-operations/${randomUUID()}`,
        headers: { authorization: 'Bearer unknown-token' },
      });
      expect(unknown.statusCode, unknown.body).toBe(404);
      expect(unknown.json()).toMatchObject({ code: 'NOT_FOUND' });

      await app.close();
    });
  }, 120_000);
});
