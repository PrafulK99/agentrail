import { Writable } from 'node:stream';

import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { createLogger } from '../src/observability/logger.js';
import type { Telemetry } from '../src/observability/reporter.js';
import type { ApiConfig } from '../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from './support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from './support/database.js';
import { createExternalAuthStub } from './support/external-auth.js';

const config: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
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

function requiredPrincipal(
  principals: ReadonlyMap<string, AuthenticatedPrincipal>,
  token: string,
): AuthenticatedPrincipal {
  const principal = principals.get(token);
  if (!principal) throw new Error('Synthetic principal fixture is missing');
  return principal;
}

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId?: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthSessionId: `session-${input.externalAuthUserId}`,
    tokenId: `token-${input.externalAuthUserId}`,
    issuedAt: new Date('2026-08-16T00:00:00.000Z'),
    expiresAt: new Date('2026-08-16T02:00:00.000Z'),
    ...(input.externalAuthOrgId
      ? { externalAuthOrgId: input.externalAuthOrgId }
      : {}),
  };
}

describe('auth-tenancy security boundaries', () => {
  it('gives claimed agents only their user current access and keeps anonymous agents out of tenant routes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'delegated-agent-user',
        orgExternalAuthId: 'delegated-agent-org',
      });
      const workspace = await workspaceBuilder({
        orgId: graph.organization.id,
        createdBy: graph.user.id,
      }).insert(runtime.db);
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'other-tenant-user',
        orgExternalAuthId: 'other-tenant-org',
      });
      await membershipBuilder({
        orgId: other.organization.id,
        userId: graph.user.id,
        role: 'admin',
      }).insert(runtime.db);
      const delegatedExternalOrgId = graph.organization.external_auth_id;
      if (!delegatedExternalOrgId) {
        throw new Error('Synthetic organization fixture is not provider-bound');
      }
      const principals = new Map<string, AuthenticatedPrincipal>([
        [
          'claimed',
          {
            mode: 'claimed_agent',
            caller: { type: 'agent', ref: 'agent-registration-delegated' },
            authority: { externalAuthUserId: graph.user.external_auth_id },
            externalAuthOrgId: delegatedExternalOrgId,
            scopes: ['product:access'],
            tokenId: 'agent-token-delegated',
            issuedAt: new Date('2026-08-16T00:00:00.000Z'),
            expiresAt: new Date('2026-08-16T02:00:00.000Z'),
          },
        ],
        [
          'anonymous',
          {
            mode: 'unclaimed_agent',
            caller: { type: 'agent', ref: 'agent-registration-anonymous' },
            authority: null,
            scopes: ['discovery:read'],
            tokenId: 'agent-token-anonymous',
            issuedAt: new Date('2026-08-16T00:00:00.000Z'),
            expiresAt: new Date('2026-08-16T02:00:00.000Z'),
          },
        ],
      ]);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: (token) =>
              Promise.resolve(requiredPrincipal(principals, token)),
          },
          agentCredentialValidator: {
            validateCredential: ({ registrationId }) =>
              Promise.resolve({
                credentialStatus: 'valid',
                registrationId,
                ...(registrationId === 'agent-registration-delegated'
                  ? { externalAuthOrgId: delegatedExternalOrgId }
                  : {}),
                registrationStatus:
                  registrationId === 'agent-registration-delegated'
                    ? 'verified'
                    : 'unverified',
              }),
          },
          externalAuth: createExternalAuthStub(),
        },
      });

      const claimedRead = await app.inject({
        url: `/v1/workspaces/${workspace.id}`,
        headers: { authorization: 'Bearer claimed' },
      });
      expect(claimedRead.statusCode, claimedRead.body).toBe(200);
      const claimedWrite = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/workspaces`,
        headers: { authorization: 'Bearer claimed' },
        payload: {
          name: 'Agent-created workspace',
          websiteUrl: 'https://agent-created.example.com',
        },
      });
      expect(claimedWrite.statusCode, claimedWrite.body).toBe(201);
      const audit = await runtime.db
        .selectFrom('audit_events')
        .select([
          'actor_type',
          'actor_ref',
          'authority_user_id',
          'authentication_mode',
          'action',
        ])
        .where('action', '=', 'workspace.created')
        .executeTakeFirstOrThrow();
      expect(audit).toEqual({
        actor_type: 'agent',
        actor_ref: 'agent-registration-delegated',
        authority_user_id: graph.user.id,
        authentication_mode: 'claimed_agent',
        action: 'workspace.created',
      });

      await runtime.db
        .updateTable('organization_memberships')
        .set({ role: 'member' })
        .where('id', '=', graph.membership.id)
        .execute();
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/v1/organizations/${graph.organization.id}/workspaces`,
            headers: { authorization: 'Bearer claimed' },
            payload: {
              name: 'Denied workspace',
              websiteUrl: 'https://denied.example.com',
            },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            url: `/v1/organizations/${graph.organization.id}/workspaces`,
            headers: { authorization: 'Bearer claimed' },
          })
        ).statusCode,
      ).toBe(200);

      const crossTenant = await app.inject({
        url: `/v1/organizations/${other.organization.id}/workspaces`,
        headers: { authorization: 'Bearer claimed' },
      });
      expect(crossTenant.statusCode).toBe(404);
      expect(crossTenant.body).not.toContain(other.organization.name);

      const humanSessionOnlyRequests = [
        app.inject({
          url: '/v1/me/organizations',
          headers: { authorization: 'Bearer claimed' },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/organizations',
          headers: {
            authorization: 'Bearer claimed',
            'idempotency-key': 'claimed-agent-create-organization',
          },
          payload: {
            initialWorkspace: {
              websiteUrl: 'https://escaped.example.com',
            },
          },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/organization-switches/prepare',
          headers: { authorization: 'Bearer claimed' },
          payload: { targetOrgId: other.organization.id },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/organization-switches/validate',
          headers: { authorization: 'Bearer claimed' },
          payload: { targetOrgId: graph.organization.id },
        }),
        app.inject({
          url: '/v1/invitations/pending',
          headers: { authorization: 'Bearer claimed' },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/invitations/accept',
          headers: {
            authorization: 'Bearer claimed',
            'idempotency-key': 'claimed-agent-accept-invitation',
          },
          payload: { token: 'synthetic-invitation-token' },
        }),
        app.inject({
          method: 'POST',
          url: '/v1/invitations/00000000-0000-4000-8000-000000000001/decline',
          headers: {
            authorization: 'Bearer claimed',
            'idempotency-key': 'claimed-agent-decline-invitation',
          },
        }),
        // Agent access and the connected apps are people's to
        // see and change, never an agent's, even one acting for an Admin.
        app.inject({
          url: '/v1/agent-setup',
          headers: { authorization: 'Bearer claimed' },
        }),
        app.inject({
          url: `/v1/organizations/${graph.organization.id}/agent-access`,
          headers: { authorization: 'Bearer claimed' },
        }),
        app.inject({
          method: 'PUT',
          url: `/v1/organizations/${graph.organization.id}/agent-access`,
          headers: { authorization: 'Bearer claimed' },
          payload: { enabled: true },
        }),
        app.inject({
          url: `/v1/organizations/${graph.organization.id}/connected-apps`,
          headers: { authorization: 'Bearer claimed' },
        }),
        app.inject({
          method: 'DELETE',
          url: `/v1/organizations/${graph.organization.id}/connected-apps/00000000-0000-4000-8000-000000000002`,
          headers: { authorization: 'Bearer claimed' },
        }),
      ];
      for (const response of await Promise.all(humanSessionOnlyRequests)) {
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toMatchObject({ code: 'FORBIDDEN' });
        expect(response.body).not.toContain(other.organization.id);
      }

      const anonymous = await app.inject({
        url: `/v1/workspaces/${workspace.id}`,
        headers: { authorization: 'Bearer anonymous' },
      });
      expect(anonymous.statusCode).toBe(403);
      expect(anonymous.body).not.toContain(workspace.id);
      expect(anonymous.body).not.toContain(graph.organization.id);
      await app.close();
    });
  }, 120_000);

  it('rate limits a verified identity across client IPs without sharing its bucket with another identity', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const first = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'rate-limited-user',
      });
      const secondUser = await userBuilder({
        externalAuthId: 'separate-rate-limit-user',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: first.organization.id,
        userId: secondUser.id,
        role: 'member',
      }).insert(runtime.db);
      const principals = new Map<string, AuthenticatedPrincipal>([
        [
          'first',
          principal({ externalAuthUserId: first.user.external_auth_id }),
        ],
        [
          'second',
          principal({ externalAuthUserId: secondUser.external_auth_id }),
        ],
      ]);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: (token) =>
              Promise.resolve(requiredPrincipal(principals, token)),
          },
          externalAuth: createExternalAuthStub(),
        },
      });
      const request = (token: string, remoteAddress: string) =>
        app.inject({
          method: 'POST',
          url: '/v1/organization-switches/prepare',
          headers: { authorization: `Bearer ${token}` },
          remoteAddress,
          payload: { targetOrgId: first.organization.id },
        });

      for (let count = 0; count < 10; count += 1) {
        expect((await request('first', '198.51.100.10')).statusCode).toBe(200);
      }

      const sameIdentityDifferentIp = await request('first', '198.51.100.11');
      expect(
        sameIdentityDifferentIp.statusCode,
        sameIdentityDifferentIp.body,
      ).toBe(429);
      expect(sameIdentityDifferentIp.json()).toMatchObject({
        code: 'RATE_LIMITED',
      });
      expect(sameIdentityDifferentIp.headers['retry-after']).toBeDefined();

      expect((await request('second', '198.51.100.10')).statusCode).toBe(200);
      await app.close();
    });
  }, 120_000);

  it('gives distinct claimed agent callers separate rate-limit buckets even when they share one human authority', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const externalAuthOrgId = 'external-shared-agent-org';
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'shared-agent-authority',
        orgExternalAuthId: externalAuthOrgId,
      });
      const memberUser = await userBuilder().insert(runtime.db);
      const member = await membershipBuilder({
        orgId: graph.organization.id,
        userId: memberUser.id,
        role: 'member',
      }).insert(runtime.db);
      const secondMemberUser = await userBuilder().insert(runtime.db);
      const secondMember = await membershipBuilder({
        orgId: graph.organization.id,
        userId: secondMemberUser.id,
        role: 'member',
      }).insert(runtime.db);
      const claimedAgent = (ref: string): AuthenticatedPrincipal => ({
        mode: 'claimed_agent',
        caller: { type: 'agent', ref },
        authority: { externalAuthUserId: graph.user.external_auth_id },
        externalAuthOrgId,
        scopes: ['product:access'],
        tokenId: `token-${ref}`,
        issuedAt: new Date('2026-08-16T00:00:00.000Z'),
        expiresAt: new Date('2026-08-16T02:00:00.000Z'),
      });
      const principals = new Map<string, AuthenticatedPrincipal>([
        ['agent-one', claimedAgent('agent-one')],
        ['agent-two', claimedAgent('agent-two')],
      ]);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: (token) =>
              Promise.resolve(requiredPrincipal(principals, token)),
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
          externalAuth: createExternalAuthStub({
            updateMembership: ({ externalMembershipId, role }) =>
              Promise.resolve({
                externalAuthId: externalMembershipId,
                externalOrgId: externalAuthOrgId,
                externalUserId:
                  externalMembershipId === member.external_auth_id
                    ? memberUser.external_auth_id
                    : secondMemberUser.external_auth_id,
                role,
                status: 'active',
                updatedAt: new Date('2026-08-16T00:30:00.000Z'),
              }),
          }),
        },
      });
      const request = (token: string) =>
        app.inject({
          method: 'PATCH',
          url: `/v1/organizations/${graph.organization.id}/memberships/${
            token === 'agent-one' ? member.id : secondMember.id
          }`,
          headers: {
            authorization: `Bearer ${token}`,
            'idempotency-key': `shared-agent-rate-limit-${token}`,
          },
          payload: { role: 'admin' },
        });

      for (let count = 0; count < 10; count += 1) {
        const response = await request('agent-one');
        expect(response.statusCode, response.body).toBe(200);
      }
      expect((await request('agent-one')).statusCode).toBe(429);
      expect((await request('agent-two')).statusCode).toBe(200);

      await app.close();
    });
  }, 120_000);

  it('gives distinct impersonation sessions separate rate-limit buckets for one support actor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'impersonated-rate-limit-user',
      });
      const impersonated = (sessionId: string): AuthenticatedPrincipal => ({
        mode: 'impersonated_user',
        caller: { type: 'support', ref: 'staff@example.com' },
        authority: { externalAuthUserId: graph.user.external_auth_id },
        externalAuthSessionId: sessionId,
        tokenId: `token-${sessionId}`,
        issuedAt: new Date('2026-08-16T00:00:00.000Z'),
        expiresAt: new Date('2026-08-16T02:00:00.000Z'),
      });
      const principals = new Map<string, AuthenticatedPrincipal>([
        ['support-session-one', impersonated('support-session-one')],
        ['support-session-two', impersonated('support-session-two')],
      ]);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: (token) =>
              Promise.resolve(requiredPrincipal(principals, token)),
          },
          externalAuth: createExternalAuthStub(),
        },
      });
      const request = (token: string) =>
        app.inject({
          method: 'POST',
          url: '/v1/organization-switches/prepare',
          headers: { authorization: `Bearer ${token}` },
          payload: { targetOrgId: graph.organization.id },
        });

      for (let count = 0; count < 10; count += 1) {
        expect((await request('support-session-one')).statusCode).toBe(200);
      }
      expect((await request('support-session-one')).statusCode).toBe(429);
      expect((await request('support-session-two')).statusCode).toBe(200);

      await app.close();
    });
  }, 120_000);

  it('contains a real PostgreSQL duplicate email before Pino, Sentry, and the public response', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const records: string[] = [];
      const captured: unknown[] = [];
      const logger = createLogger(
        { appEnv: 'dev' },
        new Writable({
          write(chunk, _encoding, callback) {
            records.push((chunk as Buffer).toString());
            callback();
          },
        }),
      );
      const telemetry: Telemetry = {
        captureException: (error) => {
          captured.push(error);
        },
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(true),
      };
      const existing = await userBuilder({
        externalAuthId: 'existing-duplicate-user',
        email: 'secret.person@example.com',
      }).insert(runtime.db);
      const app = await buildApp({
        config: { ...config, appEnv: 'dev' },
        database: databaseWithoutClose(runtime),
        logger,
        telemetry,
      });
      app.get('/test/postgres-duplicate', () =>
        runtime.db
          .insertInto('users')
          .values({
            external_auth_id: 'conflicting-duplicate-user',
            email: existing.email,
            status: 'active',
          })
          .execute(),
      );

      const response = await app.inject('/test/postgres-duplicate');
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'IDENTITY_RECONCILIATION_REQUIRED',
      });
      const serialized = JSON.stringify({
        records,
        captured,
        response: response.body,
      });
      expect(serialized).not.toContain(existing.email);
      expect(serialized).not.toContain('insert into');
      expect(serialized).not.toContain('Key (email)');
      await app.close();
    });
  }, 120_000);

  it('requires the signed organization even when a user belongs to both organizations and revokes stale access immediately', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const user = await userBuilder({
        externalAuthId: 'dual-organization-user',
      }).insert(runtime.db);
      const creator = await userBuilder().insert(runtime.db);
      const removalAdmin = await userBuilder({
        externalAuthId: 'dual-organization-removal-admin',
      }).insert(runtime.db);
      const organizationA = await organizationBuilder({
        createdBy: creator.id,
        externalAuthId: 'external-organization-a',
      }).insert(runtime.db);
      const membershipA = await membershipBuilder({
        orgId: organizationA.id,
        userId: user.id,
        role: 'member',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organizationA.id,
        userId: removalAdmin.id,
        externalAuthId: 'dual-organization-removal-admin-membership',
        role: 'admin',
      }).insert(runtime.db);
      const workspaceA = await workspaceBuilder({
        orgId: organizationA.id,
        createdBy: creator.id,
        name: 'A workspace',
      }).insert(runtime.db);
      const secondCreator = await userBuilder().insert(runtime.db);
      const organizationB = await organizationBuilder({
        createdBy: secondCreator.id,
        externalAuthId: 'external-organization-b',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organizationB.id,
        userId: user.id,
        role: 'member',
      }).insert(runtime.db);
      const workspaceB = await workspaceBuilder({
        orgId: organizationB.id,
        createdBy: secondCreator.id,
        name: 'B workspace',
      }).insert(runtime.db);
      let currentPrincipal = principal({
        externalAuthUserId: user.external_auth_id,
        externalAuthOrgId: organizationA.external_auth_id!,
      });
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(currentPrincipal),
          },
          externalAuth: createExternalAuthStub({
            deactivateMembership: (externalMembershipId) =>
              Promise.resolve({
                externalAuthId: externalMembershipId,
                externalOrgId: organizationA.external_auth_id!,
                externalUserId: user.external_auth_id,
                role: 'member',
                status: 'inactive',
                updatedAt: new Date('2026-08-16T00:00:00.000Z'),
              }),
          }),
        },
      });

      const foreign = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceB.id}`,
        headers: { authorization: 'Bearer scoped-to-a' },
      });
      const missing = await app.inject({
        method: 'GET',
        url: '/v1/workspaces/00000000-0000-7000-8000-000000000000',
        headers: { authorization: 'Bearer scoped-to-a' },
      });
      expect(foreign.statusCode).toBe(404);
      expect(foreign.json()).toMatchObject({ code: 'NOT_FOUND' });
      expect(foreign.body).not.toContain(workspaceB.name);
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({ code: 'NOT_FOUND' });

      currentPrincipal = principal({
        externalAuthUserId: removalAdmin.external_auth_id,
        externalAuthOrgId: organizationA.external_auth_id!,
      });
      const removed = await app.inject({
        method: 'DELETE',
        url: `/v1/organizations/${organizationA.id}/memberships/${membershipA.id}`,
        headers: {
          authorization: 'Bearer removal-admin-token',
          'idempotency-key': 'remove-dual-organization-member',
        },
      });
      expect(removed.statusCode, removed.body).toBe(200);

      currentPrincipal = principal({
        externalAuthUserId: user.external_auth_id,
        externalAuthOrgId: organizationA.external_auth_id!,
      });
      const staleA = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceA.id}`,
        headers: { authorization: 'Bearer stale-a-token' },
      });
      expect(staleA.statusCode).toBe(403);
      expect(staleA.json()).toMatchObject({
        code: 'ORGANIZATION_CONTEXT_INVALID',
      });

      currentPrincipal = principal({
        externalAuthUserId: user.external_auth_id,
        externalAuthOrgId: organizationB.external_auth_id!,
      });
      const activeB = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceB.id}`,
        headers: { authorization: 'Bearer scoped-to-b' },
      });
      expect(activeB.statusCode, activeB.body).toBe(200);
      expect(activeB.json()).toMatchObject({ id: workspaceB.id });
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select('status')
          .where('id', '=', membershipA.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'inactive' });
      await app.close();
    });
  }, 120_000);
});
