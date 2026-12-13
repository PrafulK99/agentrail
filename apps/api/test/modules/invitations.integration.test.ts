import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import { ExternalAuthAdapterError } from '../../src/ports/external-auth-error.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type {
  ExternalAuthInvitation,
  ExternalAuthMembership,
} from '../../src/ports/external-auth.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  invitationBuilder,
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { createEmailInvitationNotifier } from '../../src/adapters/notifications/email-invitation-notifier.js';
import type { NotificationPublisher } from '../../src/modules/notifications/notification-events.js';
import { createNotificationService } from '../../src/modules/notifications/service.js';

const NOW = new Date('2026-08-16T08:00:00.000Z');
const EXPIRES_AT = new Date('2026-08-30T08:00:00.000Z');
const PROVIDER_EXPIRES_AT = new Date('2026-08-30T08:00:00.047Z');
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
    externalAuthSessionId: 'session-invitation-test',
    tokenId: 'token-invitation-test',
    issuedAt: new Date('2026-08-16T07:00:00.000Z'),
    expiresAt: new Date('2026-08-16T09:00:00.000Z'),
    ...(externalAuthOrgId ? { externalAuthOrgId } : {}),
  };
}

describe('organization invitations', () => {
  it('issues a 14-day invitation, privately rejects the wrong account, and accepts once for the exact verified email', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-inviting-admin',
        orgExternalAuthId: 'external-invitation-org',
      });
      const invitee = await userBuilder({
        externalAuthId: 'external-invitee',
        email: 'invitee@example.com',
      }).insert(runtime.db);
      const inactiveMembership = await membershipBuilder({
        orgId: graph.organization.id,
        userId: invitee.id,
        externalAuthId: 'external-inactive-invitee-membership',
        role: 'member',
        status: 'inactive',
      }).insert(runtime.db);
      const wrongUser = await userBuilder({
        externalAuthId: 'external-wrong-user',
        email: 'wrong@example.com',
      }).insert(runtime.db);
      let currentPrincipal = principal(
        graph.user.external_auth_id,
        graph.organization.external_auth_id!,
      );
      let providerInvitation: ExternalAuthInvitation | null = null;
      let providerMembership: ExternalAuthMembership | null = null;
      let providerCreates = 0;
      let providerAccepts = 0;
      const requested: Parameters<NotificationPublisher['publish']>[0][] = [];
      let userLookupUnavailable = false;
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () => Promise.resolve(currentPrincipal),
        },
        externalAuth: createExternalAuthStub({
          createInvitation: ({ externalOrgId, email, role }) => {
            providerCreates += 1;
            providerInvitation = {
              externalAuthId: 'external-invitation',
              externalOrgId,
              email,
              role,
              status: 'pending',
              issuedAt: NOW,
              expiresAt: PROVIDER_EXPIRES_AT,
              inviterExternalUserId: graph.user.external_auth_id,
              acceptedExternalUserId: null,
              updatedAt: NOW,
            };
            return Promise.resolve({
              ...providerInvitation,
              acceptanceUrl: 'https://example.test/private-invitation-token',
            });
          },
          getInvitationByToken: () => Promise.resolve(providerInvitation!),
          getUser: (externalUserId) => {
            if (userLookupUnavailable) {
              return Promise.reject(
                new ExternalAuthAdapterError('transport_outcome_unknown'),
              );
            }
            const exact = externalUserId === invitee.external_auth_id;
            return Promise.resolve({
              externalAuthId: externalUserId,
              email: exact ? invitee.email : wrongUser.email,
              emailVerified: true,
              updatedAt: NOW,
            });
          },
          acceptInvitation: () => {
            providerAccepts += 1;
            providerInvitation = {
              ...providerInvitation!,
              status: 'accepted',
              acceptedExternalUserId: invitee.external_auth_id,
              updatedAt: NOW,
            };
            providerMembership = {
              externalAuthId: 'external-invitee-membership',
              externalOrgId: graph.organization.external_auth_id!,
              externalUserId: invitee.external_auth_id,
              role: 'member',
              status: 'active',
              updatedAt: NOW,
            };
            return Promise.resolve(providerInvitation);
          },
          listMemberships: () =>
            Promise.resolve(providerMembership ? [providerMembership] : []),
        }),
        invitationNotifier: createEmailInvitationNotifier(
          createNotificationService({
            publisher: {
              publish: (event) => {
                requested.push(event);
                return Promise.resolve();
              },
              publishMany: (events) => {
                requested.push(...events);
                return Promise.resolve();
              },
            },
          }),
        ),
        now: () => NOW,
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant,
      });

      const issued = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'issue-invitee',
        },
        payload: { email: ' Invitee@Example.com ', role: 'member' },
      });
      expect(issued.statusCode, issued.body).toBe(201);
      expect(issued.json()).toMatchObject({
        invitation: {
          email: 'invitee@example.com',
          status: 'pending',
          expiresAt: EXPIRES_AT.toISOString(),
        },
        authSync: 'converged',
        notificationDelivery: 'delivered',
      });
      // The email names WorkOS's link, the organization and who sent it.
      expect(requested).toEqual([
        {
          name: 'notifications/email.requested',
          data: {
            schemaVersion: 1,
            type: 'organization_invitation',
            to: 'invitee@example.com',
            data: {
              acceptance_url: 'https://example.test/private-invitation-token',
              organization_name: graph.organization.name,
              inviter_email: graph.user.email,
            },
          },
        },
      ]);
      const replayedIssue = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'issue-invitee',
        },
        payload: { email: 'invitee@example.com', role: 'member' },
      });
      expect(replayedIssue.statusCode, replayedIssue.body).toBe(201);
      expect(replayedIssue.json()).toMatchObject({
        invitation: {
          id: issued.json<{ invitation: { id: string } }>().invitation.id,
        },
      });
      expect(providerCreates).toBe(1);
      expect(requested).toHaveLength(1);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .selectAll()
          .where('org_id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).not.toHaveProperty('token');

      currentPrincipal = principal(wrongUser.external_auth_id);
      const wrong = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'wrong-account-attempt',
        },
        payload: { token: 'private-provider-token' },
      });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.body).not.toContain('invitee@example.com');
      expect(wrong.body).not.toContain(graph.organization.name);
      const privateDecline = await app.inject({
        method: 'POST',
        url: `/v1/invitations/${issued.json<{ invitation: { id: string } }>().invitation.id}/decline`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'wrong-recipient-decline',
        },
      });
      expect(privateDecline.statusCode, privateDecline.body).toBe(404);

      currentPrincipal = principal(invitee.external_auth_id);
      userLookupUnavailable = true;
      const unavailable = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'unavailable-user-lookup',
        },
        payload: { token: 'private-provider-token' },
      });
      expect(unavailable.statusCode, unavailable.body).toBe(503);
      expect(unavailable.json()).toMatchObject({
        code: 'UPSTREAM_UNAVAILABLE',
      });
      userLookupUnavailable = false;

      const accepted = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'accept-invitee',
        },
        payload: { token: 'private-provider-token' },
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(accepted.json()).toMatchObject({
        invitation: { status: 'accepted' },
        membership: { role: 'member', status: 'active' },
        authSync: 'converged',
      });
      const replayedAcceptance = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'accept-invitee',
        },
        payload: { token: 'private-provider-token' },
      });
      expect(replayedAcceptance.statusCode, replayedAcceptance.body).toBe(200);
      expect(providerAccepts).toBe(1);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select([
            'id',
            'external_auth_id',
            'org_id',
            'user_id',
            'role',
            'status',
          ])
          .where('org_id', '=', graph.organization.id)
          .where('user_id', '=', invitee.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        id: inactiveMembership.id,
        external_auth_id: 'external-invitee-membership',
        org_id: graph.organization.id,
        user_id: invitee.id,
        role: 'member',
        status: 'active',
      });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', graph.organization.id)
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .execute(),
      ).toEqual(
        expect.arrayContaining([
          { action: 'invitation.issue_requested' },
          { action: 'invitation.issued' },
          { action: 'membership.reactivated' },
          { action: 'invitation.accepted' },
        ]),
      );

      await app.close();
    });
  }, 120_000);

  it('suppresses delivery safely and rejects live-invitation and active-member duplicates before another provider write', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-conflict-admin',
        orgExternalAuthId: 'external-conflict-org',
      });
      const existingUser = await userBuilder({
        externalAuthId: 'external-existing-member',
        email: 'existing@example.com',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: existingUser.id,
        externalAuthId: 'external-existing-membership',
        role: 'member',
      }).insert(runtime.db);
      const elapsedInvitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'elapsed@example.com',
        statusChangedAt: new Date('2026-08-01T08:00:00.000Z'),
      }).insert(runtime.db);
      let providerCreates = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal(
                  graph.user.external_auth_id,
                  graph.organization.external_auth_id!,
                ),
              ),
          },
          externalAuth: createExternalAuthStub({
            createInvitation: ({ externalOrgId, email, role }) => {
              providerCreates += 1;
              return Promise.resolve({
                externalAuthId: 'external-suppressed-invitation',
                externalOrgId,
                email,
                role,
                status: 'pending',
                issuedAt: NOW,
                expiresAt: EXPIRES_AT,
                inviterExternalUserId: graph.user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
                acceptanceUrl: 'https://example.test/private-suppressed-token',
              });
            },
          }),
          invitationNotifier: {
            notify: () => Promise.resolve('suppressed'),
          },
          now: () => NOW,
        },
      });

      const issued = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'suppressed-invitation',
        },
        payload: { email: 'pending@example.com', role: 'member' },
      });
      expect(issued.statusCode, issued.body).toBe(201);
      expect(issued.json()).toMatchObject({
        notificationDelivery: 'suppressed',
        invitation: { email: 'pending@example.com', status: 'pending' },
      });
      expect(issued.body).not.toContain('private-suppressed-token');

      const duplicatePending = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'duplicate-pending-invitation',
        },
        payload: { email: 'pending@example.com', role: 'member' },
      });
      expect(duplicatePending.statusCode).toBe(409);

      const duplicateMember = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'duplicate-active-member',
        },
        payload: { email: existingUser.email, role: 'member' },
      });
      expect(duplicateMember.statusCode).toBe(409);
      // The reason, in the words the person inviting reads, not a bare
      // "Conflict".
      expect(duplicateMember.json<{ message: string }>().message).toBe(
        'This person is already a member of the organization.',
      );
      expect(providerCreates).toBe(1);

      const expiredDuringRevoke = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'expired-during-revoke@example.com',
        statusChangedAt: new Date('2026-08-01T07:00:00.000Z'),
      }).insert(runtime.db);
      const expiredRevoke = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${expiredDuringRevoke.id}/revoke`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'expire-during-revoke',
        },
      });
      expect(expiredRevoke.statusCode, expiredRevoke.body).toBe(409);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select('status')
          .where('id', '=', expiredDuringRevoke.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'expired' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_id'])
          .where('resource_id', '=', expiredDuringRevoke.id)
          .execute(),
      ).toEqual([
        {
          action: 'invitation.expired',
          resource_id: expiredDuringRevoke.id,
        },
      ]);

      const expiredDuringResend = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'expired-during-resend@example.com',
        statusChangedAt: new Date('2026-08-01T06:00:00.000Z'),
      }).insert(runtime.db);
      const expiredResend = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${expiredDuringResend.id}/resend`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'expire-during-resend',
        },
      });
      expect(expiredResend.statusCode, expiredResend.body).toBe(409);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select('status')
          .where('id', '=', expiredDuringResend.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'expired' });

      const listed = await app.inject({
        method: 'GET',
        url: `/v1/organizations/${graph.organization.id}/invitations`,
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select('status')
          .where('id', '=', elapsedInvitation.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'expired' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'resource_id'])
          .where('resource_id', '=', elapsedInvitation.id)
          .execute(),
      ).toEqual([
        { action: 'invitation.expired', resource_id: elapsedInvitation.id },
      ]);

      await app.close();
    });
  }, 120_000);

  it.each([
    ['transport_outcome_unknown', 'outcome_unknown'],
    ['transport_before_send', 'in_progress'],
  ] as const)(
    'keeps %s provider issuance recoverable and never notifies',
    async (kind, expectedStatus) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const graph = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: 'external-ambiguous-admin',
          orgExternalAuthId: 'external-ambiguous-org',
        });
        let notifications = 0;
        const app = await buildApp({
          config,
          database: databaseWithoutClose(runtime),
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () =>
                Promise.resolve(
                  principal(
                    graph.user.external_auth_id,
                    graph.organization.external_auth_id!,
                  ),
                ),
            },
            externalAuth: createExternalAuthStub({
              createInvitation: () =>
                Promise.reject(new ExternalAuthAdapterError(kind)),
            }),
            invitationNotifier: {
              notify: () => {
                notifications += 1;
                return Promise.resolve('delivered');
              },
            },
            now: () => NOW,
          },
        });

        const response = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${graph.organization.id}/invitations`,
          headers: {
            authorization: 'Bearer test-access-token',
            'idempotency-key': `recoverable-invitation-${kind}`,
          },
          payload: { email: `${kind}@example.com`, role: 'member' },
        });
        expect(response.statusCode, response.body).toBe(202);
        expect(response.json()).toMatchObject({
          action: 'invitation_issue',
          status: expectedStatus,
        });
        expect(notifications).toBe(0);
        expect(
          await runtime.db
            .selectFrom('organization_invitations')
            .select(['status', 'external_auth_id', 'expires_at'])
            .where('org_id', '=', graph.organization.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({
          status: 'issuing',
          external_auth_id: null,
          expires_at: null,
        });

        await app.close();
      });
    },
    120_000,
  );

  it('resends by revoking the old invitation and creating one linked fresh invitation', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-resend-admin',
        orgExternalAuthId: 'external-resend-org',
      });
      const invitee = await userBuilder({
        externalAuthId: 'external-resend-invitee',
        email: 'resend@example.com',
      }).insert(runtime.db);
      const oldInvitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        externalAuthId: 'external-old-invitation',
        email: invitee.email,
        statusChangedAt: NOW,
      }).insert(runtime.db);
      let currentPrincipal = principal(
        graph.user.external_auth_id,
        graph.organization.external_auth_id!,
      );
      const providerCalls: string[] = [];
      const externalOld: ExternalAuthInvitation = {
        externalAuthId: oldInvitation.external_auth_id!,
        externalOrgId: graph.organization.external_auth_id!,
        email: invitee.email,
        role: 'member',
        status: 'revoked',
        issuedAt: NOW,
        expiresAt: EXPIRES_AT,
        inviterExternalUserId: graph.user.external_auth_id,
        acceptedExternalUserId: null,
        updatedAt: NOW,
      };
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () => Promise.resolve(currentPrincipal),
          },
          externalAuth: createExternalAuthStub({
            revokeInvitation: (externalInvitationId) => {
              providerCalls.push(`revoke:${externalInvitationId}`);
              return Promise.resolve(externalOld);
            },
            createInvitation: ({ externalOrgId, email, role }) => {
              providerCalls.push('create');
              return Promise.resolve({
                externalAuthId: 'external-fresh-invitation',
                externalOrgId,
                email,
                role,
                status: 'pending',
                issuedAt: NOW,
                expiresAt: PROVIDER_EXPIRES_AT,
                inviterExternalUserId: graph.user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
                acceptanceUrl: 'https://example.test/fresh-token',
              });
            },
            getInvitationByToken: (token) =>
              token === 'provider-missing-token'
                ? Promise.reject(new ExternalAuthAdapterError('not_found'))
                : Promise.resolve(externalOld),
            getUser: () =>
              Promise.resolve({
                externalAuthId: invitee.external_auth_id,
                email: invitee.email,
                emailVerified: true,
                updatedAt: NOW,
              }),
          }),
          now: () => NOW,
        },
      });

      const resent = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${oldInvitation.id}/resend`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'resend-invitation',
        },
      });
      expect(resent.statusCode, resent.body).toBe(201);
      expect(providerCalls).toEqual([
        `revoke:${oldInvitation.external_auth_id}`,
        'create',
      ]);
      const replayedResend = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${oldInvitation.id}/resend`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'resend-invitation',
        },
      });
      expect(replayedResend.statusCode, replayedResend.body).toBe(201);
      expect(replayedResend.json()).toMatchObject({
        invitation: {
          id: resent.json<{ invitation: { id: string } }>().invitation.id,
        },
      });
      expect(providerCalls).toEqual([
        `revoke:${oldInvitation.external_auth_id}`,
        'create',
      ]);
      const rows = await runtime.db
        .selectFrom('organization_invitations')
        .select(['id', 'status', 'supersedes_invitation_id'])
        .where('org_id', '=', graph.organization.id)
        .orderBy('created_at', 'asc')
        .orderBy('id', 'asc')
        .execute();
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            id: oldInvitation.id,
            status: 'revoked',
            supersedes_invitation_id: null,
          },
          {
            id: resent.json<{ invitation: { id: string } }>().invitation.id,
            status: 'pending',
            supersedes_invitation_id: oldInvitation.id,
          },
        ]),
      );

      currentPrincipal = principal(invitee.external_auth_id);
      const oldToken = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'accept-old-token',
        },
        payload: { token: 'old-token' },
      });
      expect(oldToken.statusCode).toBe(409);

      const providerMissingToken = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'accept-provider-missing-token',
        },
        payload: { token: 'provider-missing-token' },
      });
      expect(providerMissingToken.statusCode).toBe(409);

      await app.close();
    });
  }, 120_000);

  it('does not create a replacement when external revocation is not confirmed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-revoke-validation-admin',
        orgExternalAuthId: 'external-revoke-validation-org',
      });
      const oldInvitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        externalAuthId: 'external-revoke-validation-invitation',
        email: 'revoke-validation@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);
      let creates = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal(
                  graph.user.external_auth_id,
                  graph.organization.external_auth_id!,
                ),
              ),
          },
          externalAuth: createExternalAuthStub({
            revokeInvitation: () =>
              Promise.resolve({
                externalAuthId: oldInvitation.external_auth_id!,
                externalOrgId: graph.organization.external_auth_id!,
                email: oldInvitation.email,
                role: oldInvitation.role,
                status: 'pending',
                issuedAt: NOW,
                expiresAt: EXPIRES_AT,
                inviterExternalUserId: graph.user.external_auth_id,
                acceptedExternalUserId: null,
                updatedAt: NOW,
              }),
            createInvitation: () => {
              creates += 1;
              throw new Error('replacement must not be created');
            },
          }),
          now: () => NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${oldInvitation.id}/resend`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'revoke-contract-mismatch',
        },
      });

      expect(response.statusCode, response.body).toBe(202);
      expect(response.json()).toMatchObject({
        status: 'in_progress',
        errorCode: 'EXTERNAL_AUTH_CONTRACT_MISMATCH',
      });
      expect(creates).toBe(0);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select('action')
          .where('org_id', '=', graph.organization.id)
          .execute(),
      ).toEqual(
        expect.arrayContaining([
          { action: 'invitation.revoked' },
          { action: 'invitation.resend_requested' },
        ]),
      );

      await app.close();
    });
  }, 120_000);

  it('terminalizes a rejected resend while retaining the revoked predecessor', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-resend-terminal-admin',
        orgExternalAuthId: 'external-resend-terminal-org',
      });
      const oldInvitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        externalAuthId: 'external-resend-terminal-invitation',
        email: 'resend-terminal@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal(
                  graph.user.external_auth_id,
                  graph.organization.external_auth_id!,
                ),
              ),
          },
          externalAuth: createExternalAuthStub({
            revokeInvitation: () =>
              Promise.reject(new ExternalAuthAdapterError('invalid_request')),
          }),
          now: () => NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${oldInvitation.id}/resend`,
        headers: {
          authorization: 'Bearer test-access-token',
          'idempotency-key': 'resend-terminal-rejection',
        },
      });
      expect(response.statusCode, response.body).toBe(502);
      expect(
        await runtime.db
          .selectFrom('organization_invitations')
          .select(['status', 'supersedes_invitation_id'])
          .where('org_id', '=', graph.organization.id)
          .execute(),
      ).toEqual(
        expect.arrayContaining([
          { status: 'revoked', supersedes_invitation_id: null },
          { status: 'failed', supersedes_invitation_id: oldInvitation.id },
        ]),
      );
      expect(
        await runtime.db
          .selectFrom('auth_sync_operations')
          .select(['status', 'last_error_code'])
          .where('idempotency_key', '=', 'resend-terminal-rejection')
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status: 'failed',
        last_error_code: 'EXTERNAL_AUTH_INVALID_REQUEST',
      });
      await app.close();
    });
  }, 120_000);
});
