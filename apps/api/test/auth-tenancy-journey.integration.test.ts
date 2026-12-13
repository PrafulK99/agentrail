import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import type { AuthTenantDependencies } from '../src/modules/routes.js';
import type { ApiConfig } from '../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../src/ports/external-auth-access-token.js';
import type {
  CreatedExternalAuthInvitation,
  ExternalAuthInvitation,
  ExternalAuthMembership,
  ExternalAuthOrganization,
} from '../src/ports/external-auth.js';
import { withApiDatabaseTestFixture } from './support/database.js';
import { createExternalAuthStub } from './support/external-auth.js';

const NOW = new Date('2026-08-16T12:00:00.000Z');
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

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId?: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthSessionId: `journey-session-${input.externalAuthUserId}`,
    tokenId: `journey-token-${input.externalAuthUserId}`,
    issuedAt: new Date('2026-08-16T11:00:00.000Z'),
    expiresAt: new Date('2026-08-16T13:00:00.000Z'),
    ...(input.externalAuthOrgId
      ? { externalAuthOrgId: input.externalAuthOrgId }
      : {}),
  };
}

describe('auth-tenancy journey', () => {
  it('carries bootstrap, invitation acceptance, member policy, and immediate removal through one tenant journey', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      let currentPrincipal = principal({
        externalAuthUserId: 'journey-user-a',
      });
      let providerOrganization: ExternalAuthOrganization | null = null;
      const providerMemberships = new Map<string, ExternalAuthMembership>();
      let providerInvitation: ExternalAuthInvitation | null = null;
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () => Promise.resolve(currentPrincipal),
        },
        externalAuth: createExternalAuthStub({
          getUser: (externalAuthUserId) =>
            Promise.resolve({
              externalAuthId: externalAuthUserId,
              email:
                externalAuthUserId === 'journey-user-b'
                  ? 'journey.member@example.com'
                  : 'journey.user@example.com',
              emailVerified: true,
              updatedAt: NOW,
            }),
          getOrganizationByExternalId: () =>
            Promise.resolve(providerOrganization),
          createOrganization: ({ externalId, name }) => {
            providerOrganization = {
              externalAuthId: 'journey-provider-org',
              externalId,
              name,
              updatedAt: NOW,
            };
            return Promise.resolve(providerOrganization);
          },
          listMemberships: ({ externalUserId }) =>
            Promise.resolve(
              externalUserId
                ? [providerMemberships.get(externalUserId)].filter(
                    (membership): membership is ExternalAuthMembership =>
                      membership !== undefined,
                  )
                : [...providerMemberships.values()],
            ),
          createMembership: ({ externalOrgId, externalUserId, role }) => {
            const membership = {
              externalAuthId: 'journey-provider-membership',
              externalOrgId,
              externalUserId,
              role,
              status: 'active' as const,
              updatedAt: NOW,
            };
            providerMemberships.set(externalUserId, membership);
            return Promise.resolve(membership);
          },
          createInvitation: ({ externalOrgId, email, role }) => {
            providerInvitation = {
              externalAuthId: 'journey-provider-invitation',
              externalOrgId,
              email,
              role,
              status: 'pending',
              issuedAt: NOW,
              expiresAt: new Date('2026-08-30T12:00:00.000Z'),
              inviterExternalUserId: 'journey-user-a',
              acceptedExternalUserId: null,
              updatedAt: NOW,
            };
            return Promise.resolve({
              ...providerInvitation,
              acceptanceUrl: 'https://example.test/private-journey-token',
            } satisfies CreatedExternalAuthInvitation);
          },
          getInvitationByToken: () => Promise.resolve(providerInvitation!),
          acceptInvitation: () => {
            providerInvitation = {
              ...providerInvitation!,
              status: 'accepted',
              acceptedExternalUserId: 'journey-user-b',
              updatedAt: NOW,
            };
            providerMemberships.set('journey-user-b', {
              externalAuthId: 'journey-provider-membership-b',
              externalOrgId: providerOrganization!.externalAuthId,
              externalUserId: 'journey-user-b',
              role: 'member',
              status: 'active',
              updatedAt: NOW,
            });
            return Promise.resolve(providerInvitation);
          },
          deactivateMembership: (externalMembershipId) => {
            const membership = providerMemberships.get('journey-user-b')!;
            const inactive = {
              ...membership,
              externalAuthId: externalMembershipId,
              status: 'inactive' as const,
              updatedAt: NOW,
            };
            providerMemberships.set('journey-user-b', inactive);
            return Promise.resolve(inactive);
          },
        }),
        now: () => NOW,
      };
      // Creating the organization asks for getting in after its commit.
      const inngestClient = new Inngest({ id: 'argus-api-test' });
      vi.spyOn(inngestClient, 'send').mockResolvedValue({ ids: [] });
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        inngestClient,
        inngestFunctions: [],
        authTenant,
      });

      const bootstrap = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer journey-unscoped-token' },
      });
      expect(bootstrap.statusCode, bootstrap.body).toBe(200);
      const userId = bootstrap.json<{ userId: string }>().userId;
      expect(
        await runtime.db
          .selectFrom('users')
          .select(['id', 'email', 'status'])
          .where('id', '=', userId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: userId,
        email: 'journey.user@example.com',
        status: 'active',
      });

      const created = await app.inject({
        method: 'POST',
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer journey-unscoped-token',
          'idempotency-key': 'journey-create-organization',
        },
        payload: {
          initialWorkspace: {
            websiteUrl: 'journey.example',
          },
        },
      });
      expect(created.statusCode, created.body).toBe(201);
      const createdBody = created.json<{
        organization: { id: string };
        workspace: { id: string };
      }>();
      const organization = await runtime.db
        .selectFrom('organizations')
        .select(['id', 'external_auth_id', 'status'])
        .where('id', '=', createdBody.organization.id)
        .executeTakeFirstOrThrow();
      expect(organization.status).toBe('active');
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(['id', 'org_id', 'deleted_at'])
          .where('id', '=', createdBody.workspace.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: createdBody.workspace.id,
        org_id: organization.id,
        deleted_at: null,
      });

      currentPrincipal = principal({
        externalAuthUserId: 'journey-user-a',
        externalAuthOrgId: organization.external_auth_id!,
      });
      const validated = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/validate',
        headers: { authorization: 'Bearer journey-org-token' },
        payload: { targetOrgId: organization.id },
      });
      expect(validated.statusCode, validated.body).toBe(200);

      const issued = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${organization.id}/invitations`,
        headers: {
          authorization: 'Bearer journey-org-token',
          'idempotency-key': 'journey-issue-member',
        },
        payload: { email: 'journey.member@example.com', role: 'member' },
      });
      expect(issued.statusCode, issued.body).toBe(201);
      const invitationId = issued.json<{ invitation: { id: string } }>()
        .invitation.id;
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['id', 'email', 'status'])
          .where('id', '=', invitationId)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: invitationId,
        email: 'journey.member@example.com',
        status: 'pending',
      });

      currentPrincipal = principal({ externalAuthUserId: 'journey-user-b' });
      const memberBootstrap = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer journey-member-unscoped-token' },
      });
      expect(memberBootstrap.statusCode, memberBootstrap.body).toBe(200);
      const memberUserId = memberBootstrap.json<{ userId: string }>().userId;
      const pending = await app.inject({
        method: 'GET',
        url: '/v1/invitations/pending',
        headers: { authorization: 'Bearer journey-member-unscoped-token' },
      });
      expect(pending.statusCode, pending.body).toBe(200);
      expect(pending.json()).toMatchObject({
        items: [{ id: invitationId, email: 'journey.member@example.com' }],
      });

      currentPrincipal = principal({
        externalAuthUserId: 'journey-user-a',
        externalAuthOrgId: organization.external_auth_id!,
      });
      const wrongAccount = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer journey-org-token',
          'idempotency-key': 'journey-wrong-account',
        },
        payload: { token: 'private-journey-token' },
      });
      expect(wrongAccount.statusCode, wrongAccount.body).toBe(403);
      expect(wrongAccount.json()).toMatchObject({
        code: 'INVITATION_ACCOUNT_MISMATCH',
      });

      currentPrincipal = principal({ externalAuthUserId: 'journey-user-b' });
      const accepted = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer journey-member-unscoped-token',
          'idempotency-key': 'journey-accept-member',
        },
        payload: { token: 'private-journey-token' },
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      const acceptedBody = accepted.json<{ membership: { id: string } }>();
      expect(accepted.json()).toMatchObject({
        invitation: { id: invitationId, status: 'accepted' },
        membership: { id: acceptedBody.membership.id, status: 'active' },
      });
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select(['user_id', 'status', 'role'])
          .where('id', '=', acceptedBody.membership.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ user_id: memberUserId, status: 'active', role: 'member' });

      currentPrincipal = principal({
        externalAuthUserId: 'journey-user-b',
        externalAuthOrgId: organization.external_auth_id!,
      });
      const memberValidated = await app.inject({
        method: 'POST',
        url: '/v1/organization-switches/validate',
        headers: { authorization: 'Bearer journey-member-org-token' },
        payload: { targetOrgId: organization.id },
      });
      expect(memberValidated.statusCode, memberValidated.body).toBe(200);
      expect(memberValidated.json()).toMatchObject({
        organization: { id: organization.id },
        role: 'member',
      });
      const memberRead = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${createdBody.workspace.id}`,
        headers: { authorization: 'Bearer journey-member-org-token' },
      });
      expect(memberRead.statusCode, memberRead.body).toBe(200);
      const auditsBeforeMemberCreate = await runtime.db
        .selectFrom('audit_events')
        .select('id')
        .where('org_id', '=', organization.id)
        .orderBy('id', 'asc')
        .execute();
      const memberCreate = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${organization.id}/workspaces`,
        headers: { authorization: 'Bearer journey-member-org-token' },
        payload: { name: 'Member cannot create', websiteUrl: 'member.example' },
      });
      expect(memberCreate.statusCode).toBe(403);
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select('id')
          .where('org_id', '=', organization.id)
          .where('normalized_domain', '=', 'member.example')
          .execute(),
      ).toEqual([]);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('id')
          .where('org_id', '=', organization.id)
          .orderBy('id', 'asc')
          .execute(),
      ).toEqual(auditsBeforeMemberCreate);

      currentPrincipal = principal({
        externalAuthUserId: 'journey-user-a',
        externalAuthOrgId: organization.external_auth_id!,
      });
      const createdWorkspace = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${organization.id}/workspaces`,
        headers: { authorization: 'Bearer journey-org-token' },
        payload: {
          name: 'Disposable',
          websiteUrl: 'disposable.journey.example',
        },
      });
      expect(createdWorkspace.statusCode, createdWorkspace.body).toBe(201);
      const disposableId = createdWorkspace.json<{ id: string }>().id;
      const deleted = await app.inject({
        method: 'DELETE',
        url: `/v1/workspaces/${disposableId}`,
        headers: { authorization: 'Bearer journey-org-token' },
      });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(
        await runtime.db
          .selectFrom('workspaces')
          .select(['deleted_at', 'deleted_by'])
          .where('id', '=', disposableId)
          .executeTakeFirstOrThrow(),
      ).toMatchObject({ deleted_at: NOW, deleted_by: userId });

      const removed = await app.inject({
        method: 'DELETE',
        url: `/v1/organizations/${organization.id}/memberships/${acceptedBody.membership.id}`,
        headers: {
          authorization: 'Bearer journey-org-token',
          'idempotency-key': 'journey-remove-member',
        },
      });
      expect(removed.statusCode, removed.body).toBe(200);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select('status')
          .where('id', '=', acceptedBody.membership.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'inactive' });

      currentPrincipal = principal({
        externalAuthUserId: 'journey-user-b',
        externalAuthOrgId: organization.external_auth_id!,
      });
      const staleMember = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${createdBody.workspace.id}`,
        headers: { authorization: 'Bearer journey-member-stale-org-token' },
      });
      expect(staleMember.statusCode).toBe(403);
      expect(staleMember.json()).toMatchObject({
        code: 'ORGANIZATION_CONTEXT_INVALID',
      });
      await app.close();
    });
  }, 120_000);
});
