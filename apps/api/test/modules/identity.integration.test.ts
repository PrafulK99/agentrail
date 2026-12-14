import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { SignupCreatedEvent } from '../../src/modules/identity/signup-events.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { ExternalAuthUser } from '../../src/ports/external-auth.js';
import {
  ExternalAuthAdapterError,
  type ExternalAuthErrorKind,
} from '../../src/ports/external-auth-error.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  invitationBuilder,
  membershipBuilder,
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const NOW = new Date('2026-08-15T12:00:00.000Z');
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

function principal(externalAuthUserId: string): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority: { externalAuthUserId },
    externalAuthSessionId: 'session-bootstrap-test',
    tokenId: 'token-bootstrap-test',
    issuedAt: new Date('2026-08-15T11:00:00.000Z'),
    expiresAt: new Date('2026-08-15T13:00:00.000Z'),
  };
}

function impersonatedPrincipal(
  externalAuthUserId: string,
): AuthenticatedPrincipal {
  return {
    mode: 'impersonated_user',
    caller: { type: 'support', ref: 'staff@example.com' },
    authority: { externalAuthUserId },
    externalAuthSessionId: 'session-impersonation-test',
    tokenId: 'token-impersonation-test',
    issuedAt: new Date('2026-08-15T11:00:00.000Z'),
    expiresAt: new Date('2026-08-15T13:00:00.000Z'),
  };
}

async function buildIdentityApp(input: {
  runtime: DatabaseRuntime;
  externalUser: ExternalAuthUser;
  principalFor?: (externalAuthUserId: string) => AuthenticatedPrincipal;
  signups?: AuthTenantDependencies['signups'];
  telemetry?: Telemetry;
}) {
  const principalFor = input.principalFor ?? principal;
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () =>
        Promise.resolve(principalFor(input.externalUser.externalAuthId)),
    },
    externalAuth: createExternalAuthStub({
      getUser: () => Promise.resolve(input.externalUser),
    }),
    now: () => NOW,
    ...(input.signups ? { signups: input.signups } : {}),
  };
  return buildApp({
    config,
    database: databaseWithoutClose(input.runtime),
    authTenant,
    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
  });
}

/** Sign-ups, kept as published; the sender is never reached from a request. */
function signupsThatAnswer(answer: () => Promise<void>) {
  const published: SignupCreatedEvent[] = [];
  return {
    published,
    signups: {
      publisher: {
        publish: (event: SignupCreatedEvent) => {
          published.push(event);
          return answer();
        },
      },
      sender: { send: () => Promise.resolve() },
    },
  };
}

const bootstrap = (app: Awaited<ReturnType<typeof buildIdentityApp>>) =>
  app.inject({
    method: 'POST',
    url: '/v1/auth/bootstrap',
    headers: { authorization: 'Bearer test-access-token' },
  });

describe('a new sign-up, announced', () => {
  const externalUser: ExternalAuthUser = {
    externalAuthId: 'external-announced-user',
    email: '  Person@Example.com ',
    emailVerified: true,
    updatedAt: NOW,
  };

  it('is published once, by the sign-in that created the account, and never by a later one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { published, signups } = signupsThatAnswer(() => Promise.resolve());
      const app = await buildIdentityApp({ runtime, externalUser, signups });

      const first = await bootstrap(app);
      const second = await bootstrap(app);

      expect(first.statusCode, first.body).toBe(200);
      expect(second.statusCode, second.body).toBe(200);
      const { userId } = first.json<{ userId: string }>();
      expect(published).toEqual([
        {
          name: 'identity/signup.created',
          id: `signup:${userId}`,
          data: { schemaVersion: 1, userId, email: 'person@example.com' },
        },
      ]);
      await app.close();
    });
  }, 120_000);

  it('keeps the sign-in when Inngest does not accept it, and reports it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const outage = new Error('Inngest did not answer');
      const { signups } = signupsThatAnswer(() => Promise.reject(outage));
      const reported: unknown[] = [];
      const app = await buildIdentityApp({
        runtime,
        externalUser,
        signups,
        telemetry: {
          captureException: (error) => {
            reported.push(error);
          },
          startCheckIn: () => 'check-in',
          checkIn: () => undefined,
          flush: () => Promise.resolve(true),
        },
      });

      const response = await bootstrap(app);

      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ email: 'person@example.com' });
      expect(reported).toEqual([
        expect.objectContaining({
          name: 'SignupNotAnnouncedError',
          cause: outage,
        }),
      ]);
      await app.close();
    });
  }, 120_000);
});

describe('POST /v1/auth/bootstrap', () => {
  it('creates one canonical user, then replays without duplicating it and reopens committed onboarding state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const externalUser: ExternalAuthUser = {
        externalAuthId: 'external-new-user',
        email: '  Person@Example.com ',
        emailVerified: true,
        updatedAt: NOW,
      };
      const app = await buildIdentityApp({ runtime, externalUser });

      const first = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({
        email: 'person@example.com',
        canCreateOrganization: true,
        pendingInvitationCount: 0,
      });
      const firstBody = first.json<{ userId: string }>();
      const organization = await organizationBuilder({
        createdBy: firstBody.userId,
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: organization.id,
        userId: firstBody.userId,
      }).insert(runtime.db);
      const workspace = await workspaceBuilder({
        orgId: organization.id,
        createdBy: firstBody.userId,
      }).insert(runtime.db);
      await invitationBuilder({
        orgId: organization.id,
        invitedBy: firstBody.userId,
        email: 'person@example.com',
        statusChangedAt: NOW,
      }).insert(runtime.db);

      const second = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer test-access-token' },
      });

      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({
        userId: firstBody.userId,
        email: 'person@example.com',
        canCreateOrganization: false,
        inviteCodeRequired: false,
        inviteCodesEnabled: false,
        pendingInvitationCount: 1,
        defaultSwitchCandidate: {
          orgId: organization.id,
          workspaceId: workspace.id,
        },
      });
      expect(
        await runtime.db
          .selectFrom('users')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '1' });
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action'])
          .execute(),
      ).toEqual([{ action: 'identity.bootstrap_created' }]);

      await app.close();
    });
  }, 120_000);

  it('runs for a support session and records the staff member as caller and the person as authority', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const app = await buildIdentityApp({
        runtime,
        externalUser: {
          externalAuthId: 'external-impersonated-user',
          email: 'person@example.com',
          emailVerified: true,
          updatedAt: NOW,
        },
        principalFor: impersonatedPrincipal,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer test-access-token' },
      });

      expect(response.statusCode, response.body).toBe(200);
      const { userId } = response.json<{ userId: string }>();
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select([
            'action',
            'actor_type',
            'actor_ref',
            'authority_user_id',
            'authentication_mode',
          ])
          .execute(),
      ).toEqual([
        {
          action: 'identity.bootstrap_created',
          actor_type: 'support',
          actor_ref: 'staff@example.com',
          authority_user_id: userId,
          authentication_mode: 'impersonated_user',
        },
      ]);

      await app.close();
    });
  }, 120_000);

  it('fails closed for unverified email and for a different subject claiming a retained email', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await userBuilder({
        externalAuthId: 'external-original-subject',
        email: 'person@example.com',
      }).insert(runtime.db);

      for (const [externalUser, expectedStatus, expectedCode] of [
        [
          {
            externalAuthId: 'external-unverified',
            email: 'unverified@example.com',
            emailVerified: false,
            updatedAt: NOW,
          },
          403,
          'EMAIL_NOT_VERIFIED',
        ],
        [
          {
            externalAuthId: 'external-different-subject',
            email: 'PERSON@example.com',
            emailVerified: true,
            updatedAt: NOW,
          },
          409,
          'IDENTITY_RECONCILIATION_REQUIRED',
        ],
      ] as const) {
        const app = await buildIdentityApp({ runtime, externalUser });
        const response = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: { authorization: 'Bearer test-access-token' },
        });
        expect(response.statusCode).toBe(expectedStatus);
        expect(response.json()).toMatchObject({ code: expectedCode });
        await app.close();
      }

      expect(
        await runtime.db
          .selectFrom('users')
          .select(({ fn }) => fn.countAll<string>().as('count'))
          .executeTakeFirstOrThrow(),
      ).toEqual({ count: '1' });
    });
  }, 120_000);

  it('persists email-drift restrictions, including an organization that would lose its final admin', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-drifted-user',
      });
      const app = await buildIdentityApp({
        runtime,
        externalUser: {
          externalAuthId: graph.user.external_auth_id,
          email: 'changed@example.com',
          emailVerified: true,
          updatedAt: NOW,
        },
      });

      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer test-access-token' },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'IDENTITY_RECONCILIATION_REQUIRED',
      });
      expect(
        await runtime.db
          .selectFrom('users')
          .select(['status', 'status_changed_at', 'status_changed_by'])
          .where('id', '=', graph.user.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status: 'disabled',
        status_changed_at: NOW,
        status_changed_by: null,
      });
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select(['status', 'status_changed_at', 'status_changed_by'])
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        status: 'disabled',
        status_changed_at: NOW,
        status_changed_by: null,
      });

      await app.close();
    });
  }, 120_000);

  it('does not disable an organization when another active admin remains, and never reactivates a disabled user', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-restricted-user',
      });
      const otherAdmin = await userBuilder().insert(runtime.db);
      await membershipBuilder({
        orgId: graph.organization.id,
        userId: otherAdmin.id,
        role: 'admin',
      }).insert(runtime.db);
      const driftApp = await buildIdentityApp({
        runtime,
        externalUser: {
          externalAuthId: graph.user.external_auth_id,
          email: 'changed@example.com',
          emailVerified: true,
          updatedAt: NOW,
        },
      });
      expect(
        (
          await driftApp.inject({
            method: 'POST',
            url: '/v1/auth/bootstrap',
            headers: { authorization: 'Bearer test-access-token' },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        await runtime.db
          .selectFrom('organizations')
          .select('status')
          .where('id', '=', graph.organization.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ status: 'active' });
      await driftApp.close();

      const disabled = await userBuilder({
        externalAuthId: 'external-disabled-user',
        email: 'disabled@example.com',
        status: 'disabled',
      }).insert(runtime.db);
      const disabledApp = await buildIdentityApp({
        runtime,
        externalUser: {
          externalAuthId: disabled.external_auth_id,
          email: disabled.email,
          emailVerified: true,
          updatedAt: NOW,
        },
      });
      const denied = await disabledApp.inject({
        method: 'POST',
        url: '/v1/auth/bootstrap',
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ code: 'FORBIDDEN' });
      await disabledApp.close();
    });
  }, 120_000);

  // The provider is asked before anything is written, and its answer is the
  // caller's to act on: sign in again, or try again later.
  it.each<[ExternalAuthErrorKind, number, string]>([
    ['not_found', 401, 'AUTHENTICATION_REQUIRED'],
    ['authentication_or_configuration', 502, 'UPSTREAM_REJECTED'],
    ['contract_mismatch', 502, 'UPSTREAM_REJECTED'],
    ['retryable_server', 503, 'UPSTREAM_UNAVAILABLE'],
    ['transport_outcome_unknown', 503, 'UPSTREAM_UNAVAILABLE'],
  ])('answers a %s lookup failure with %i', async (kind, status, code) => {
    const app = await buildApp({
      config,
      database: {
        db: {} as DatabaseRuntime['db'],
        poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
        close: () => Promise.resolve(),
      },
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve(principal('external-lookup-failure')),
        },
        externalAuth: createExternalAuthStub({
          getUser: () => Promise.reject(new ExternalAuthAdapterError(kind)),
        }),
        now: () => NOW,
      },
    });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/auth/bootstrap',
      headers: { authorization: 'Bearer test-access-token' },
    });

    expect(response.statusCode, response.body).toBe(status);
    expect(response.json()).toMatchObject({ code });
    await app.close();
  });
});
