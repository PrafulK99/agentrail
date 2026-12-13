import { createHash } from 'node:crypto';

import type { AuthSyncAction, AuthSyncResource } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { hashInvitationRequest } from '../src/modules/invitations/invitation-response.js';
import { hashMembershipRequest } from '../src/modules/memberships/membership-response.js';
import type { AuthenticatedPrincipal } from '../src/ports/external-auth-access-token.js';
import type { ApiConfig } from '../src/plugins/config.js';
import {
  insertActiveOrganizationGraph,
  invitationBuilder,
  membershipBuilder,
  userBuilder,
} from './support/auth-tenancy-builders.js';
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

const REDACTED_OPERATION_KEYS = [
  'action',
  'createdAt',
  'errorCode',
  'operationId',
  'pollUrl',
  'resourceId',
  'resourceType',
  'status',
  'statusChangedAt',
  'updatedAt',
] as const;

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
    externalAuthSessionId: `session-${input.externalAuthUserId}`,
    tokenId: `token-${input.externalAuthUserId}`,
    issuedAt: new Date('2026-08-16T11:00:00.000Z'),
    expiresAt: new Date('2026-08-16T13:00:00.000Z'),
    ...(input.externalAuthOrgId
      ? { externalAuthOrgId: input.externalAuthOrgId }
      : {}),
  };
}

function delegatedPrincipal(input: {
  mode: 'impersonated_user' | 'claimed_agent';
  callerRef: string;
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  const base = {
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    tokenId: `token-${input.callerRef}`,
    issuedAt: new Date('2026-08-16T11:00:00.000Z'),
    expiresAt: new Date('2026-08-16T13:00:00.000Z'),
  };
  return input.mode === 'impersonated_user'
    ? {
        ...base,
        mode: input.mode,
        caller: { type: 'support', ref: input.callerRef },
        externalAuthSessionId: `session-${input.callerRef}`,
      }
    : {
        ...base,
        mode: input.mode,
        caller: { type: 'agent', ref: input.callerRef },
        scopes: ['product:access'],
      };
}

function hash(value: unknown): Buffer {
  return createHash('sha256').update(JSON.stringify(value)).digest();
}

async function insertSucceededOperation(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    action: AuthSyncAction;
    resourceType: AuthSyncResource;
    resourceId: string;
    userId: string;
    idempotencyKey: string;
    requestHash: Buffer;
  },
) {
  return executor
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: input.action,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      status: 'succeeded',
      initiator_type: 'user',
      initiator_user_id: input.userId,
      initiator_ref: null,
      authority_user_id: input.userId,
      idempotency_key: input.idempotencyKey,
      request_hash: input.requestHash,
      next_attempt_at: null,
      lease_token: null,
      lease_expires_at: null,
      last_error_code: null,
      status_changed_by: input.userId,
      status_changed_at: NOW,
      updated_at: NOW,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

async function insertDelegatedSucceededOperation(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    action: AuthSyncAction;
    resourceType: AuthSyncResource;
    resourceId: string;
    initiatorType: 'support' | 'agent';
    initiatorRef: string;
    authorityUserId: string;
    idempotencyKey: string;
    requestHash: Buffer;
  },
) {
  return executor
    .insertInto('auth_sync_operations')
    .values({
      org_id: input.orgId,
      action: input.action,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
      status: 'succeeded',
      initiator_type: input.initiatorType,
      initiator_user_id: null,
      initiator_ref: input.initiatorRef,
      authority_user_id: input.authorityUserId,
      idempotency_key: input.idempotencyKey,
      request_hash: input.requestHash,
      next_attempt_at: null,
      lease_token: null,
      lease_expires_at: null,
      last_error_code: null,
      status_changed_by: input.authorityUserId,
      status_changed_at: NOW,
      updated_at: NOW,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

function expectRedactedOperation(
  body: Record<string, unknown>,
  operation: { id: string; action: string; resource_id: string },
) {
  expect(Object.keys(body).sort()).toEqual([...REDACTED_OPERATION_KEYS].sort());
  expect(body).toMatchObject({
    operationId: operation.id,
    action: operation.action,
    resourceId: operation.resource_id,
    status: 'succeeded',
  });
}

describe('auth-sync lost-access replay contract', () => {
  it.each([
    {
      mode: 'impersonated_user' as const,
      initiatorType: 'support' as const,
      callerRef: 'staff-replay@example.com',
    },
    {
      mode: 'claimed_agent' as const,
      initiatorType: 'agent' as const,
      callerRef: 'agent_reg_lost_access_replay',
    },
  ])(
    'returns the owning $mode operation before current authority checks after access is removed',
    async ({ mode, initiatorType, callerRef }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const externalAuthOrgId = `${initiatorType}-replay-org`;
        const graph = await insertActiveOrganizationGraph(runtime.db, {
          userExternalAuthId: `${initiatorType}-replay-authority`,
          orgExternalAuthId: externalAuthOrgId,
        });
        const invitation = await invitationBuilder({
          orgId: graph.organization.id,
          invitedBy: graph.user.id,
          externalAuthId: `${initiatorType}-replay-invitation`,
          statusChangedAt: NOW,
        }).insert(runtime.db);
        await runtime.db
          .updateTable('organization_invitations')
          .set({ status: 'revoked', status_changed_at: NOW, updated_at: NOW })
          .where('id', '=', invitation.id)
          .executeTakeFirstOrThrow();
        const idempotencyKey = `${initiatorType}-lost-access-replay`;
        const operation = await insertDelegatedSucceededOperation(runtime.db, {
          orgId: graph.organization.id,
          action: 'invitation_resend',
          resourceType: 'invitation',
          resourceId: invitation.id,
          initiatorType,
          initiatorRef: callerRef,
          authorityUserId: graph.user.id,
          idempotencyKey,
          requestHash: hashInvitationRequest({ invitationId: invitation.id }),
        });
        await runtime.db
          .updateTable('organization_memberships')
          .set({ status: 'inactive', status_changed_at: NOW, updated_at: NOW })
          .where('id', '=', graph.membership.id)
          .executeTakeFirstOrThrow();
        let providerCalls = 0;
        const app = await buildApp({
          config,
          database: databaseWithoutClose(runtime),
          authTenant: {
            accessTokenVerifier: {
              verifyAccessToken: () =>
                Promise.resolve(
                  delegatedPrincipal({
                    mode,
                    callerRef,
                    externalAuthUserId: graph.user.external_auth_id,
                    externalAuthOrgId,
                  }),
                ),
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
              revokeInvitation: () => {
                providerCalls += 1;
                throw new Error('provider mutation must not run on replay');
              },
            }),
            now: () => NOW,
          },
        });

        const replay = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${graph.organization.id}/invitations/${invitation.id}/resend`,
          headers: {
            authorization: 'Bearer delegated-replay',
            'idempotency-key': idempotencyKey,
          },
        });
        expect(replay.statusCode, replay.body).toBe(200);
        expectRedactedOperation(replay.json(), operation);
        expect(providerCalls).toBe(0);
        await app.close();
      });
    },
    120_000,
  );

  it('returns only the owning operation for a targetless organization-create replay after access is removed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'organization-create-replay-user',
        orgExternalAuthId: 'organization-create-replay-org',
      });
      await runtime.db
        .updateTable('organization_memberships')
        .set({ status: 'inactive', status_changed_at: NOW, updated_at: NOW })
        .where('id', '=', graph.membership.id)
        .executeTakeFirstOrThrow();
      const request = {
        initialWorkspace: {
          websiteUrl: 'https://replay-create.example/',
        },
      };
      const operation = await insertSucceededOperation(runtime.db, {
        orgId: graph.organization.id,
        action: 'organization_setup',
        resourceType: 'organization',
        resourceId: graph.organization.id,
        userId: graph.user.id,
        idempotencyKey: 'organization-create-replay',
        // The stored hash covers what setup stores: the website and the
        // names derived from it.
        requestHash: hash({
          name: 'Replay-create',
          initialWorkspace: {
            name: 'Replay-create',
            websiteUrl: 'https://replay-create.example/',
          },
        }),
      });
      let providerCalls = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({
                  externalAuthUserId: graph.user.external_auth_id,
                }),
              ),
          },
          externalAuth: createExternalAuthStub({
            getOrganizationByExternalId: () => {
              providerCalls += 1;
              return Promise.resolve(null);
            },
          }),
          now: () => NOW,
        },
      });

      const replay = await app.inject({
        method: 'POST',
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer organization-create-replay-user',
          'idempotency-key': 'organization-create-replay',
        },
        payload: request,
      });
      expect(replay.statusCode, replay.body).toBe(200);
      expectRedactedOperation(replay.json(), operation);
      expect(providerCalls).toBe(0);

      const changed = await app.inject({
        method: 'POST',
        url: '/v1/organizations',
        headers: {
          authorization: 'Bearer organization-create-replay-user',
          'idempotency-key': 'organization-create-replay',
        },
        payload: {
          initialWorkspace: { websiteUrl: 'https://changed-create.example/' },
        },
      });
      expect(changed.statusCode, changed.body).toBe(409);
      expect(changed.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
      expect(providerCalls).toBe(0);
      await app.close();
    });
  }, 120_000);

  it('re-verifies the exact invitation account but returns a redacted acceptance replay after membership removal', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'accept-replay-admin',
        orgExternalAuthId: 'accept-replay-org',
      });
      const invitee = await userBuilder({
        externalAuthId: 'accept-replay-invitee',
        email: 'accept-replay@example.com',
      }).insert(runtime.db);
      const membership = await membershipBuilder({
        orgId: graph.organization.id,
        userId: invitee.id,
        role: 'member',
        status: 'inactive',
      }).insert(runtime.db);
      const invitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        externalAuthId: 'accept-replay-invitation',
        email: invitee.email,
        statusChangedAt: NOW,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'accepted', status_changed_at: NOW, updated_at: NOW })
        .where('id', '=', invitation.id)
        .executeTakeFirstOrThrow();
      const operation = await insertSucceededOperation(runtime.db, {
        orgId: graph.organization.id,
        action: 'invitation_accept',
        resourceType: 'invitation',
        resourceId: invitation.id,
        userId: invitee.id,
        idempotencyKey: 'accept-replay',
        requestHash: hashInvitationRequest({ invitationId: invitation.id }),
      });
      let lookupCalls = 0;
      let acceptCalls = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({ externalAuthUserId: invitee.external_auth_id }),
              ),
          },
          externalAuth: createExternalAuthStub({
            getInvitationByToken: () => {
              lookupCalls += 1;
              return Promise.resolve({
                externalAuthId: invitation.external_auth_id!,
                externalOrgId: graph.organization.external_auth_id!,
                email: invitee.email,
                role: 'member',
                status: 'accepted',
                issuedAt: NOW,
                expiresAt: invitation.expires_at!,
                inviterExternalUserId: graph.user.external_auth_id,
                acceptedExternalUserId: invitee.external_auth_id,
                updatedAt: NOW,
              });
            },
            getUser: () => {
              lookupCalls += 1;
              return Promise.resolve({
                externalAuthId: invitee.external_auth_id,
                email: invitee.email,
                emailVerified: true,
                updatedAt: NOW,
              });
            },
            acceptInvitation: () => {
              acceptCalls += 1;
              throw new Error('accept must not run on replay');
            },
          }),
          now: () => NOW,
        },
      });
      const replay = await app.inject({
        method: 'POST',
        url: '/v1/invitations/accept',
        headers: {
          authorization: 'Bearer accept-replay-invitee',
          'idempotency-key': 'accept-replay',
        },
        payload: { token: 'memory-only-replay-token' },
      });
      expect(replay.statusCode, replay.body).toBe(200);
      expectRedactedOperation(replay.json(), operation);
      expect(lookupCalls).toBe(2);
      expect(acceptCalls).toBe(0);
      expect(
        await runtime.db
          .selectFrom('organization_memberships')
          .select('status')
          .where('id', '=', membership.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'inactive' });
      await app.close();
    });
  }, 120_000);

  it('replays a terminal decline before the pending-state predicate without another provider mutation', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'decline-replay-admin',
        orgExternalAuthId: 'decline-replay-org',
      });
      const invitee = await userBuilder({
        externalAuthId: 'decline-replay-invitee',
        email: 'decline-replay@example.com',
      }).insert(runtime.db);
      const invitation = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: invitee.email,
        statusChangedAt: NOW,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'declined', status_changed_at: NOW, updated_at: NOW })
        .where('id', '=', invitation.id)
        .executeTakeFirstOrThrow();
      const operation = await insertSucceededOperation(runtime.db, {
        orgId: graph.organization.id,
        action: 'invitation_decline',
        resourceType: 'invitation',
        resourceId: invitation.id,
        userId: invitee.id,
        idempotencyKey: 'decline-replay',
        requestHash: hashInvitationRequest({
          invitationId: invitation.id,
          action: 'invitation_decline',
        }),
      });
      let providerCalls = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({ externalAuthUserId: invitee.external_auth_id }),
              ),
          },
          externalAuth: createExternalAuthStub({
            revokeInvitation: () => {
              providerCalls += 1;
              throw new Error('revoke must not run on replay');
            },
          }),
          now: () => NOW,
        },
      });
      const replay = await app.inject({
        method: 'POST',
        url: `/v1/invitations/${invitation.id}/decline`,
        headers: {
          authorization: 'Bearer decline-replay-invitee',
          'idempotency-key': 'decline-replay',
        },
      });
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toMatchObject({
        invitation: { id: invitation.id, status: 'declined' },
        operationId: operation.id,
        authSync: 'converged',
      });
      expect(providerCalls).toBe(0);
      await app.close();
    });
  }, 120_000);

  it('returns redacted issue, revoke, and resend replays to a former admin and rejects cross-resource key reuse', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'invitation-admin-replay-user',
        orgExternalAuthId: 'invitation-admin-replay-org',
      });
      const currentAdmin = await userBuilder({
        externalAuthId: 'invitation-current-admin',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: currentAdmin.id,
        role: 'admin',
      }).insert(runtime.db);
      const targetMember = await userBuilder({
        externalAuthId: 'replay-target-member',
      }).insert(runtime.db);
      const targetMembership = await membershipBuilder({
        orgId: graph.organization.id,
        userId: targetMember.id,
        role: 'member',
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_memberships')
        .set({ status: 'inactive', status_changed_at: NOW, updated_at: NOW })
        .where('id', '=', graph.membership.id)
        .executeTakeFirstOrThrow();
      const issued = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'issued-replay@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);
      const revoked = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'revoked-replay@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);
      const resent = await invitationBuilder({
        orgId: graph.organization.id,
        invitedBy: graph.user.id,
        email: 'resent-replay@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);
      await runtime.db
        .updateTable('organization_invitations')
        .set({ status: 'revoked', status_changed_at: NOW, updated_at: NOW })
        .where('id', 'in', [revoked.id, resent.id])
        .execute();
      const fresh = await runtime.db
        .insertInto('organization_invitations')
        .values({
          external_auth_id: 'resent-replay-fresh-external',
          org_id: graph.organization.id,
          email: resent.email,
          role: 'member',
          status: 'pending',
          invited_by: graph.user.id,
          expires_at: new Date(NOW.getTime() + 14 * 24 * 60 * 60 * 1_000),
          supersedes_invitation_id: resent.id,
          status_changed_at: NOW,
          updated_at: NOW,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      const cases = [
        {
          name: 'organization rename',
          method: 'PATCH' as const,
          url: `/v1/organizations/${graph.organization.id}`,
          key: 'rename-lost-access-replay',
          action: 'organization_rename' as const,
          resourceType: 'organization' as const,
          resourceId: graph.organization.id,
          requestHash: hash({
            orgId: graph.organization.id,
            name: 'Replay renamed organization',
          }),
          payload: { name: 'Replay renamed organization' },
        },
        {
          name: 'membership promote',
          method: 'PATCH' as const,
          url: `/v1/organizations/${graph.organization.id}/memberships/${targetMembership.id}`,
          key: 'promote-lost-access-replay',
          action: 'membership_promote' as const,
          resourceType: 'membership' as const,
          resourceId: targetMembership.id,
          requestHash: hashMembershipRequest({
            membershipId: targetMembership.id,
            role: 'admin',
          }),
          payload: { role: 'admin' },
        },
        {
          name: 'membership demote',
          method: 'PATCH' as const,
          url: `/v1/organizations/${graph.organization.id}/memberships/${targetMembership.id}`,
          key: 'demote-lost-access-replay',
          action: 'membership_demote' as const,
          resourceType: 'membership' as const,
          resourceId: targetMembership.id,
          requestHash: hashMembershipRequest({
            membershipId: targetMembership.id,
            mode: 'demote',
          }),
          payload: { role: 'member' },
        },
        {
          name: 'membership remove',
          method: 'DELETE' as const,
          url: `/v1/organizations/${graph.organization.id}/memberships/${targetMembership.id}`,
          key: 'remove-lost-access-replay',
          action: 'membership_deactivate' as const,
          resourceType: 'membership' as const,
          resourceId: targetMembership.id,
          requestHash: hashMembershipRequest({
            membershipId: targetMembership.id,
            mode: 'remove',
          }),
        },
        {
          name: 'membership leave',
          method: 'POST' as const,
          url: `/v1/organizations/${graph.organization.id}/leave`,
          key: 'leave-lost-access-replay',
          action: 'membership_deactivate' as const,
          resourceType: 'membership' as const,
          resourceId: graph.membership.id,
          requestHash: hashMembershipRequest({
            membershipId: graph.membership.id,
            mode: 'leave',
          }),
        },
        {
          name: 'issue',
          method: 'POST' as const,
          url: `/v1/organizations/${graph.organization.id}/invitations`,
          key: 'issue-lost-access-replay',
          action: 'invitation_issue' as const,
          resourceType: 'invitation' as const,
          resourceId: issued.id,
          requestHash: hashInvitationRequest({
            orgId: graph.organization.id,
            email: issued.email,
            role: 'member',
          }),
          payload: { email: issued.email, role: 'member' },
        },
        {
          name: 'revoke',
          method: 'POST' as const,
          url: `/v1/organizations/${graph.organization.id}/invitations/${revoked.id}/revoke`,
          key: 'revoke-lost-access-replay',
          action: 'invitation_revoke' as const,
          resourceType: 'invitation' as const,
          resourceId: revoked.id,
          requestHash: hashInvitationRequest({
            invitationId: revoked.id,
            action: 'invitation_revoke',
          }),
        },
        {
          name: 'resend',
          method: 'POST' as const,
          url: `/v1/organizations/${graph.organization.id}/invitations/${resent.id}/resend`,
          key: 'resend-lost-access-replay',
          action: 'invitation_resend' as const,
          resourceType: 'invitation' as const,
          resourceId: resent.id,
          requestHash: hashInvitationRequest({ invitationId: resent.id }),
        },
      ];
      const operations = new Map<
        string,
        Awaited<ReturnType<typeof insertSucceededOperation>>
      >();
      for (const replayCase of cases) {
        operations.set(
          replayCase.name,
          await insertSucceededOperation(runtime.db, {
            orgId: graph.organization.id,
            action: replayCase.action,
            resourceType: replayCase.resourceType,
            resourceId: replayCase.resourceId,
            userId: graph.user.id,
            idempotencyKey: replayCase.key,
            requestHash: replayCase.requestHash,
          }),
        );
      }
      let providerCalls = 0;
      const app = await buildApp({
        config,
        database: databaseWithoutClose(runtime),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({
                  externalAuthUserId: graph.user.external_auth_id,
                  externalAuthOrgId: graph.organization.external_auth_id!,
                }),
              ),
          },
          externalAuth: createExternalAuthStub({
            createInvitation: () => {
              providerCalls += 1;
              throw new Error('create must not run on replay');
            },
            revokeInvitation: () => {
              providerCalls += 1;
              throw new Error('revoke must not run on replay');
            },
            updateMembership: () => {
              providerCalls += 1;
              throw new Error('membership update must not run on replay');
            },
            deactivateMembership: () => {
              providerCalls += 1;
              throw new Error('membership deactivation must not run on replay');
            },
            updateOrganization: () => {
              providerCalls += 1;
              throw new Error('organization update must not run on replay');
            },
          }),
          now: () => NOW,
        },
      });

      for (const replayCase of cases) {
        const replay = await app.inject({
          method: replayCase.method,
          url: replayCase.url,
          headers: {
            authorization: 'Bearer former-invitation-admin',
            'idempotency-key': replayCase.key,
          },
          ...('payload' in replayCase ? { payload: replayCase.payload } : {}),
        });
        expect(replay.statusCode, `${replayCase.name}: ${replay.body}`).toBe(
          200,
        );
        expectRedactedOperation(
          replay.json(),
          operations.get(replayCase.name)!,
        );
      }
      expect(providerCalls).toBe(0);
      expect(fresh.supersedes_invitation_id).toBe(resent.id);

      const mismatchedResource = await app.inject({
        method: 'POST',
        url: `/v1/organizations/${graph.organization.id}/invitations/${issued.id}/resend`,
        headers: {
          authorization: 'Bearer former-invitation-admin',
          'idempotency-key': 'resend-lost-access-replay',
        },
      });
      expect(mismatchedResource.statusCode, mismatchedResource.body).toBe(409);
      expect(mismatchedResource.json()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
      expect(providerCalls).toBe(0);
      await app.close();
    });
  }, 120_000);
});
