import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../../src/app.js';
import { AuthenticationError } from '../../../src/errors/index.js';
import { createAuthSyncOperationRecoveryService } from '../../../src/modules/auth-sync-operations/recovery-service.js';
import {
  createLocalAuthService,
  createLocalIdentityDirectory,
  deriveLocalAuthKeys,
} from '../../../src/modules/local-auth/index.js';
import { hashPassword } from '../../../src/modules/local-auth/password.js';
import { ExternalAuthAdapterError } from '../../../src/ports/external-auth-error.js';
import { loadConfig } from '../../../src/plugins/config.js';
import type { InvitationNotification } from '../../../src/ports/invitation-notifier.js';
import type { LocalAuthMailer } from '../../../src/ports/local-auth-mailer.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

const WEB_ORIGIN = 'http://localhost:3000';
const SESSION_SECRET = 'a-private-session-secret-of-at-least-32-chars';
const MCP_HOST = 'mcp.test';

type App = Awaited<ReturnType<typeof buildApp>>;

interface Sent {
  readonly kind: 'verification' | 'reset' | 'invitation';
  readonly to: string;
  readonly url: string;
}

function recordingMailer(sent: Sent[]): LocalAuthMailer {
  return {
    sendEmailVerification: ({ to, verifyUrl }) => {
      sent.push({ kind: 'verification', to, url: verifyUrl });
      return Promise.resolve();
    },
    sendPasswordReset: ({ to, resetUrl }) => {
      sent.push({ kind: 'reset', to, url: resetUrl });
      return Promise.resolve();
    },
    sendInvitation: (notification: InvitationNotification) => {
      sent.push({
        kind: 'invitation',
        to: notification.recipientEmail,
        url: notification.acceptanceUrl,
      });
      return Promise.resolve();
    },
  };
}

/** Every line the API logs, at every level, to look for secrets in. */
function capturingLogger(lines: string[]) {
  return pino(
    { level: 'trace' },
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    }),
  );
}

async function localApp(
  runtime: DatabaseRuntime,
  sent: Sent[],
  logLines: string[],
  environment: Record<string, string> = {},
) {
  const config = loadConfig({
    APP_ENV: 'test',
    DATABASE_URL: 'postgresql://unused@localhost:5432/unused',
    DATABASE_POOL_MAX: '1',
    DATABASE_CONNECTION_TIMEOUT_MS: '1000',
    DATABASE_IDLE_TIMEOUT_MS: '1000',
    SIMULATION_RUN_TOKEN_SECRET: 'a-secret-long-enough-for-an-hmac-0123456789',
    SIMULATION_RUNNER_SECRET: 'another-secret-long-enough-for-an-hmac-0123',
    SIMULATION_GATEWAY_BASE_URL: 'http://gateway.test:3002',
    CORS_ALLOWED_ORIGINS: WEB_ORIGIN,
    AUTH_PROVIDER: 'local',
    SESSION_SECRET,
    WEB_APP_URL: WEB_ORIGIN,
    ...environment,
  });
  // Creating an organization asks for getting in after its commit.
  const inngestClient = new Inngest({ id: 'argus-local-auth-test' });
  vi.spyOn(inngestClient, 'send').mockResolvedValue({ ids: [] });
  return buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient,
    inngestFunctions: [],
    localAuthMailer: recordingMailer(sent),
    logger: capturingLogger(logLines),
  });
}

const tokenIn = (url: string, name = 'token') =>
  new URL(url).searchParams.get(name) ?? '';

const cookieOf = (setCookie: string | string[] | undefined) => {
  const header = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return (header ?? '').split(';')[0] ?? '';
};

interface Session {
  readonly accessToken: string;
  readonly csrfToken: string;
  readonly cookie: string;
  readonly organizationId: string | null;
}

async function signUpAndVerify(
  app: App,
  sent: Sent[],
  email: string,
  password: string,
): Promise<void> {
  const signedUp = await app.inject({
    method: 'POST',
    url: '/v1/auth/local/signup',
    payload: { email, password },
  });
  expect(signedUp.statusCode, signedUp.body).toBe(202);
  const mail = sent.findLast(
    (item) => item.kind === 'verification' && item.to === email,
  );
  expect(mail?.url.startsWith(`${WEB_ORIGIN}/verify-email?token=`)).toBe(true);
  const verified = await app.inject({
    method: 'POST',
    url: '/v1/auth/local/verify-email',
    payload: { token: tokenIn(mail?.url ?? '') },
  });
  expect(verified.statusCode, verified.body).toBe(202);
}

async function logIn(
  app: App,
  email: string,
  password: string,
): Promise<Session> {
  const response = await app.inject({
    method: 'POST',
    url: '/v1/auth/local/login',
    payload: { email, password },
  });
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json<{
    accessToken: string;
    csrfToken: string;
    organizationId: string | null;
  }>();
  return {
    ...body,
    cookie: cookieOf(response.headers['set-cookie']),
  };
}

function bearer(session: Session) {
  return { authorization: `Bearer ${session.accessToken}` };
}

describe('Core sign-in (AUTH_PROVIDER=local)', () => {
  // Fails if someone breaks any step a self-hosted team takes to get in
  // without WorkOS: signing up, verifying, signing in, setting up an
  // organization, refreshing into it, inviting and accepting a teammate,
  // signing out, or resetting a password; or logs a one-time token.
  it('signs people up, in and out, refreshes, resets, and invites, logging no token', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sent: Sent[] = [];
      const logLines: string[] = [];
      const app = await localApp(runtime, sent, logLines);
      try {
        // A session before verification signs in, but the account waits.
        const signedUp = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/signup',
          payload: { email: 'Admin@Example.com', password: 'first-password' },
        });
        expect(signedUp.statusCode, signedUp.body).toBe(202);
        const early = await logIn(app, 'admin@example.com', 'first-password');
        const unverified = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(early),
        });
        expect(unverified.statusCode, unverified.body).toBe(403);
        expect(unverified.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
        // Fails if an unverified password account can skip bootstrap and enter
        // product routes directly with its early session.
        const unverifiedOrg = await app.inject({
          method: 'POST',
          url: '/v1/organizations',
          headers: { ...bearer(early), 'idempotency-key': 'early-org' },
          payload: { initialWorkspace: { websiteUrl: 'early.example' } },
        });
        expect(unverifiedOrg.statusCode, unverifiedOrg.body).toBe(403);
        expect(unverifiedOrg.json()).toMatchObject({
          code: 'EMAIL_NOT_VERIFIED',
        });

        const verification = sent.find((item) => item.kind === 'verification');
        expect(verification?.to).toBe('admin@example.com');
        const verifyToken = tokenIn(verification?.url ?? '');
        const verified = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/verify-email',
          payload: { token: verifyToken },
        });
        expect(verified.statusCode, verified.body).toBe(202);
        const reused = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/verify-email',
          payload: { token: verifyToken },
        });
        expect(reused.statusCode).toBe(400);

        // A second sign-up for the address is answered the same, and sends
        // nothing: the form tells nobody who has an account.
        const taken = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/signup',
          payload: { email: 'admin@example.com', password: 'another-one' },
        });
        expect(taken.statusCode).toBe(202);
        expect(
          sent.filter((item) => item.kind === 'verification'),
        ).toHaveLength(1);

        const wrong = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/login',
          payload: { email: 'admin@example.com', password: 'not-it' },
        });
        expect(wrong.statusCode).toBe(401);

        const admin = await logIn(app, 'admin@example.com', 'first-password');
        expect(admin.cookie.startsWith('agentrail_session=')).toBe(true);
        const bootstrap = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(admin),
        });
        expect(bootstrap.statusCode, bootstrap.body).toBe(200);
        expect(bootstrap.json()).toMatchObject({ email: 'admin@example.com' });

        const created = await app.inject({
          method: 'POST',
          url: '/v1/organizations',
          headers: { ...bearer(admin), 'idempotency-key': 'local-auth-org' },
          payload: { initialWorkspace: { websiteUrl: 'local-auth.example' } },
        });
        expect(created.statusCode, created.body).toBe(201);
        const orgId = created.json<{ organization: { id: string } }>()
          .organization.id;
        const organization = await runtime.db
          .selectFrom('organizations')
          .innerJoin(
            'organization_memberships',
            'organization_memberships.org_id',
            'organizations.id',
          )
          .select([
            'organizations.external_auth_id as org_ref',
            'organization_memberships.external_auth_id as membership_ref',
            'organization_memberships.role',
          ])
          .where('organizations.id', '=', orgId)
          .executeTakeFirstOrThrow();
        expect(organization.org_ref).toBe(`lorg_${orgId.replaceAll('-', '')}`);
        expect(organization.membership_ref).toMatch(/^lmem_[0-9a-f]{32}$/u);
        expect(organization.role).toBe('admin');

        // Refreshing needs the cookie and the CSRF token together, rotates
        // both, and carries the organization once membership is checked.
        const noCsrf = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/refresh',
          headers: { cookie: admin.cookie, 'x-csrf-token': 'wrong' },
          payload: { organizationId: organization.org_ref },
        });
        expect(noCsrf.statusCode).toBe(401);
        const refreshed = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/refresh',
          headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
          payload: { organizationId: organization.org_ref },
        });
        expect(refreshed.statusCode, refreshed.body).toBe(200);
        let scoped: Session = {
          ...refreshed.json<Omit<Session, 'cookie'>>(),
          cookie: cookieOf(refreshed.headers['set-cookie']),
        };
        expect(scoped.organizationId).toBe(organization.org_ref);
        const replayed = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/refresh',
          headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrfToken },
        });
        expect(replayed.statusCode, replayed.body).toBe(401);
        // A replayed refresh token means it was copied: the whole session
        // ends, so its successor and its live access token stop too.
        const successor = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/refresh',
          headers: { cookie: scoped.cookie, 'x-csrf-token': scoped.csrfToken },
        });
        expect(successor.statusCode, successor.body).toBe(401);
        const afterReplay = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(scoped),
        });
        expect(afterReplay.statusCode).toBe(401);
        const again = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/login',
          payload: {
            email: 'admin@example.com',
            password: 'first-password',
            organizationId: organization.org_ref,
          },
        });
        expect(again.statusCode, again.body).toBe(200);
        scoped = {
          ...again.json<Omit<Session, 'cookie'>>(),
          cookie: cookieOf(again.headers['set-cookie']),
        };
        expect(scoped.organizationId).toBe(organization.org_ref);

        const workspace = await runtime.db
          .selectFrom('workspaces')
          .select('id')
          .where('org_id', '=', orgId)
          .executeTakeFirstOrThrow();
        const setup = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${workspace.id}/onboarding/advance`,
          headers: bearer(scoped),
          payload: {},
        });
        expect(setup.statusCode, setup.body).toBe(200);
        expect(setup.json()).toEqual({
          step: 'done',
          failed: false,
          readyNotice: false,
        });
        const research = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${workspace.id}/brand-vault/research`,
          headers: bearer(scoped),
        });
        expect(research.statusCode, research.body).toBe(409);
        expect(research.json()).toMatchObject({
          code: 'BRAND_RESEARCH_UNAVAILABLE',
        });
        expect(research.body).toContain('ANTHROPIC_API_KEY');
        const absent = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${randomUUID()}/brand-vault/research`,
          headers: bearer(scoped),
        });
        expect(absent.statusCode, absent.body).toBe(404);

        // An invitation, mailed with its acceptance link, accepted by a
        // teammate who signs up for it.
        const issued = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${orgId}/invitations`,
          headers: {
            ...bearer(scoped),
            'idempotency-key': 'local-auth-invite',
          },
          payload: { email: 'member@example.com', role: 'member' },
        });
        expect(issued.statusCode, issued.body).toBe(201);
        const invitation = sent.find((item) => item.kind === 'invitation');
        expect(invitation?.to).toBe('member@example.com');
        const invitationToken = tokenIn(
          invitation?.url ?? '',
          'invitation_token',
        );
        expect(invitationToken).toMatch(/^linv_[0-9a-f]{32}\./u);

        // Closing public signup must still admit the invited teammate and
        // let an existing account log in.
        const closed = await localApp(runtime, sent, logLines, {
          AGENTRAIL_ALLOW_SIGNUPS: 'false',
          MCP_RESOURCE: `https://${MCP_HOST}/mcp`,
        });
        try {
          const refused = await closed.inject({
            method: 'POST',
            url: '/v1/auth/local/signup',
            payload: {
              email: 'stranger@example.com',
              password: 'new-password',
            },
          });
          expect(refused.statusCode, refused.body).toBe(403);
          expect(refused.json()).toMatchObject({
            code: 'SIGNUP_INVITATION_REQUIRED',
          });
          expect(refused.body).toContain('invitation');
          const existing = await logIn(
            closed,
            'admin@example.com',
            'first-password',
          );
          const commands = await closed.inject({
            method: 'GET',
            url: '/v1/agent-setup',
            headers: bearer(existing),
          });
          expect(commands.json()).toMatchObject({
            cliServer: `https://${MCP_HOST}`,
            cliEnvironment: null,
          });
          await signUpAndVerify(
            closed,
            sent,
            'member@example.com',
            'member-pass',
          );
        } finally {
          await closed.close();
        }
        const member = await logIn(app, 'member@example.com', 'member-pass');
        const memberBootstrap = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(member),
        });
        expect(memberBootstrap.statusCode, memberBootstrap.body).toBe(200);
        // The directory projects a membership only from an invitation it
        // accepted: never from one still pending, never from one expired.
        const directory = createLocalIdentityDirectory({
          database: runtime.db,
          invitationKey: deriveLocalAuthKeys(SESSION_SECRET).invitation,
          webAppUrl: WEB_ORIGIN,
        });
        const invitationId = invitationToken.split('.')[0] ?? '';
        const memberRef = (
          await runtime.db
            .selectFrom('users')
            .select('external_auth_id')
            .where('email', '=', 'member@example.com')
            .executeTakeFirstOrThrow()
        ).external_auth_id;
        const membershipsOfMember = () =>
          directory.listMemberships({
            externalOrgId: organization.org_ref ?? '',
            externalUserId: memberRef,
            statuses: ['active', 'inactive', 'pending'],
          });
        await expect(membershipsOfMember()).resolves.toEqual([]);
        const issuedRow = await runtime.db
          .selectFrom('organization_invitations')
          .select(['expires_at', 'status_changed_at'])
          .where('external_auth_id', '=', invitationId)
          .executeTakeFirstOrThrow();
        // Issued 15 days ago: its 14 days have run out.
        const issuedLongAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
        await runtime.db
          .updateTable('organization_invitations')
          .set({
            status_changed_at: issuedLongAgo,
            expires_at: new Date(
              issuedLongAgo.getTime() + 14 * 24 * 60 * 60 * 1000,
            ),
          })
          .where('external_auth_id', '=', invitationId)
          .execute();
        await expect(directory.acceptInvitation(invitationId)).rejects.toThrow(
          ExternalAuthAdapterError,
        );
        await expect(membershipsOfMember()).resolves.toEqual([]);
        await runtime.db
          .updateTable('organization_invitations')
          .set({
            status_changed_at: issuedRow.status_changed_at,
            expires_at: issuedRow.expires_at,
          })
          .where('external_auth_id', '=', invitationId)
          .execute();
        const accepted = await app.inject({
          method: 'POST',
          url: '/v1/invitations/accept',
          headers: { ...bearer(member), 'idempotency-key': 'local-accept' },
          payload: { token: invitationToken },
        });
        expect(accepted.statusCode, accepted.body).toBe(200);
        const membership = await runtime.db
          .selectFrom('organization_memberships')
          .innerJoin('users', 'users.id', 'organization_memberships.user_id')
          .select(['organization_memberships.status', 'role'])
          .where('organization_memberships.org_id', '=', orgId)
          .where('users.email', '=', 'member@example.com')
          .executeTakeFirstOrThrow();
        expect(membership).toEqual({ status: 'active', role: 'member' });
        await expect(
          directory.getInvitation(invitationId),
        ).resolves.toMatchObject({
          status: 'accepted',
          acceptedExternalUserId: memberRef,
        });

        // An acceptance cut off after the directory accepted, before the
        // membership was written (as a crash leaves it): operation recovery
        // finds it accepted, the membership the directory reports, and
        // finishes it, without asking an operator.
        const second = await app.inject({
          method: 'POST',
          url: `/v1/organizations/${orgId}/invitations`,
          headers: {
            ...bearer(scoped),
            'idempotency-key': 'local-auth-invite-two',
          },
          payload: { email: 'second@example.com', role: 'member' },
        });
        expect(second.statusCode, second.body).toBe(201);
        await signUpAndVerify(app, sent, 'second@example.com', 'second-pass');
        const secondRow = await runtime.db
          .selectFrom('organization_invitations')
          .innerJoin('users', 'users.email', 'organization_invitations.email')
          .select([
            'organization_invitations.id',
            'organization_invitations.external_auth_id',
            'users.id as user_id',
            'users.external_auth_id as user_ref',
          ])
          .where('organization_invitations.email', '=', 'second@example.com')
          .executeTakeFirstOrThrow();
        await directory.acceptInvitation(secondRow.external_auth_id ?? '');
        const crashedAt = new Date(Date.now() - 60_000);
        const operation = await runtime.db
          .insertInto('auth_sync_operations')
          .values({
            org_id: orgId,
            action: 'invitation_accept',
            resource_type: 'invitation',
            resource_id: secondRow.id,
            initiator_type: 'user',
            initiator_user_id: secondRow.user_id,
            initiator_ref: null,
            authority_user_id: secondRow.user_id,
            idempotency_key: 'local-auth-crashed-accept',
            request_hash: Buffer.alloc(32, 7),
            status: 'in_progress',
            attempt_count: 1,
            next_attempt_at: crashedAt,
            lease_token: randomUUID(),
            lease_expires_at: crashedAt,
            status_changed_at: crashedAt,
            status_changed_by: secondRow.user_id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const recovery = createAuthSyncOperationRecoveryService({
          database: runtime.db,
          externalAuth: directory,
        });
        expect(await recovery.claimDueOperations('local-auth-run')).toContain(
          operation.id,
        );
        await expect(
          recovery.recover(operation.id, 'local-auth-run'),
        ).resolves.toMatchObject({ outcome: 'succeeded' });
        expect(
          await runtime.db
            .selectFrom('organization_memberships')
            .select(['status', 'role'])
            .where('org_id', '=', orgId)
            .where('user_id', '=', secondRow.user_id)
            .executeTakeFirstOrThrow(),
        ).toEqual({ status: 'active', role: 'member' });
        expect(
          (
            await runtime.db
              .selectFrom('organization_invitations')
              .select('status')
              .where('id', '=', secondRow.id)
              .executeTakeFirstOrThrow()
          ).status,
        ).toBe('accepted');

        // Signing out ends the session at once, not when its token expires.
        const loggedOut = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/logout',
          headers: { cookie: scoped.cookie, 'x-csrf-token': scoped.csrfToken },
        });
        expect(loggedOut.statusCode, loggedOut.body).toBe(202);
        const afterLogout = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(scoped),
        });
        expect(afterLogout.statusCode).toBe(401);

        // A reset for an unknown address answers the same and sends nothing.
        const unknown = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/password-reset',
          payload: { email: 'nobody@example.com' },
        });
        expect(unknown.statusCode).toBe(202);
        expect(sent.filter((item) => item.kind === 'reset')).toHaveLength(0);

        // A reset ends every session the old password opened.
        const beforeReset = await logIn(
          app,
          'admin@example.com',
          'first-password',
        );
        const requested = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/password-reset',
          payload: { email: 'admin@example.com' },
        });
        expect(requested.statusCode).toBe(202);
        const reset = sent.find((item) => item.kind === 'reset');
        expect(
          reset?.url.startsWith(`${WEB_ORIGIN}/reset-password?token=`),
        ).toBe(true);
        const resetToken = tokenIn(reset?.url ?? '');
        const confirmed = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/password-reset/confirm',
          payload: { token: resetToken, password: 'second-password' },
        });
        expect(confirmed.statusCode, confirmed.body).toBe(202);
        const staleSession = await app.inject({
          method: 'POST',
          url: '/v1/auth/bootstrap',
          headers: bearer(beforeReset),
        });
        expect(staleSession.statusCode).toBe(401);
        const oldPassword = await app.inject({
          method: 'POST',
          url: '/v1/auth/local/login',
          payload: { email: 'admin@example.com', password: 'first-password' },
        });
        expect(oldPassword.statusCode).toBe(401);
        await logIn(app, 'admin@example.com', 'second-password');

        // Stored only as hashes, and never written to a log line.
        const stored = await runtime.db
          .selectFrom('user_credentials')
          .selectAll()
          .execute();
        const secrets = [
          verifyToken,
          resetToken,
          invitationToken,
          admin.cookie.split('=')[1] ?? '',
          admin.csrfToken,
          'first-password',
          'second-password',
        ];
        for (const secret of secrets) {
          expect(secret.length).toBeGreaterThan(8);
          expect(JSON.stringify(stored)).not.toContain(secret);
          expect(logLines.join('\n')).not.toContain(secret);
        }
        expect(logLines.length).toBeGreaterThan(0);
      } finally {
        await app.close();
      }
    });
  }, 120_000);

  // Fails if someone writes the session outside the lock on the password it
  // verified: a reset landing between the Argon2id check and the insert
  // would then leave a session the reset never ended.
  it('refuses a sign-in whose password changed after it was verified', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const sent: Sent[] = [];
      const app = await localApp(runtime, sent, []);
      try {
        await signUpAndVerify(app, sent, 'racer@example.com', 'old-password');
      } finally {
        await app.close();
      }
      const db = runtime.db;
      const replacement = await hashPassword('reset-meanwhile');
      let resetLanded = false;
      // The reset commits just as the sign-in opens its transaction.
      const racing = new Proxy(db, {
        get(target, property) {
          if (property === 'transaction') {
            return () => ({
              execute: async (
                callback: Parameters<
                  ReturnType<typeof db.transaction>['execute']
                >[0],
              ) => {
                if (!resetLanded) {
                  resetLanded = true;
                  await target
                    .updateTable('user_credentials')
                    .set({
                      password_hash: replacement,
                      password_changed_at: new Date(),
                    })
                    .execute();
                }
                return target.transaction().execute(callback);
              },
            });
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
      const service = createLocalAuthService({
        database: racing,
        mailer: recordingMailer([]),
        sessionKey: deriveLocalAuthKeys(SESSION_SECRET).session,
        webAppUrl: WEB_ORIGIN,
        cookiePolicy: 'loopback_http',
        reportFailure: () => undefined,
      });
      await expect(
        service.logIn({
          email: 'racer@example.com',
          password: 'old-password',
          userAgent: null,
        }),
      ).rejects.toBeInstanceOf(AuthenticationError);
      expect(resetLanded).toBe(true);
      const sessions = await db
        .selectFrom('user_sessions')
        .innerJoin('users', 'users.id', 'user_sessions.user_id')
        .select('user_sessions.id')
        .where('users.email', '=', 'racer@example.com')
        .execute();
      expect(sessions).toEqual([]);
    });
  }, 60_000);

  // Fails if someone drops the default CLI client, or refuses the device
  // flow to a public client a CLI registers against a self-hosted server,
  // or lets a confidential client register for it.
  it('serves MCP hosts and the CLI from its own sign-in server with derived keys', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const app = await localApp(runtime, [], [], {
        MCP_RESOURCE: `https://${MCP_HOST}/mcp`,
      });
      try {
        const onMcpHost = (request: {
          method: 'GET' | 'POST';
          url: string;
          form?: Record<string, string>;
          json?: unknown;
        }) =>
          app.inject({
            method: request.method,
            url: request.url,
            headers: {
              host: MCP_HOST,
              'x-forwarded-proto': 'https',
              ...(request.form
                ? { 'content-type': 'application/x-www-form-urlencoded' }
                : request.json !== undefined
                  ? { 'content-type': 'application/json' }
                  : {}),
            },
            ...(request.form
              ? { payload: new URLSearchParams(request.form).toString() }
              : request.json !== undefined
                ? { payload: JSON.stringify(request.json) }
                : {}),
          });

        const metadata = await onMcpHost({
          method: 'GET',
          url: '/.well-known/oauth-authorization-server',
        });
        expect(metadata.statusCode, metadata.body).toBe(200);
        expect(metadata.json()).toMatchObject({
          issuer: `https://${MCP_HOST}`,
          registration_endpoint: `https://${MCP_HOST}/oauth/register`,
          device_authorization_endpoint: `https://${MCP_HOST}/oauth/device_authorization`,
        });

        const started = await onMcpHost({
          method: 'POST',
          url: '/oauth/device_authorization',
          form: {
            client_id: 'agentrail-cli',
            resource: `https://${MCP_HOST}/mcp`,
            scope: 'mcp offline_access',
          },
        });
        expect(started.statusCode, started.body).toBe(200);

        const registered = await onMcpHost({
          method: 'POST',
          url: '/oauth/register',
          json: {
            client_name: 'agentrail-cli on a laptop',
            grant_types: [
              'urn:ietf:params:oauth:grant-type:device_code',
              'refresh_token',
            ],
            response_types: [],
            redirect_uris: [],
            token_endpoint_auth_method: 'none',
          },
        });
        expect(registered.statusCode, registered.body).toBe(201);
        const clientId = registered.json<{ client_id: string }>().client_id;
        const registeredStart = await onMcpHost({
          method: 'POST',
          url: '/oauth/device_authorization',
          form: {
            client_id: clientId,
            resource: `https://${MCP_HOST}/mcp`,
            scope: 'mcp offline_access',
          },
        });
        expect(registeredStart.statusCode, registeredStart.body).toBe(200);

        const confidential = await onMcpHost({
          method: 'POST',
          url: '/oauth/register',
          json: {
            client_name: 'A device client with a secret',
            grant_types: ['urn:ietf:params:oauth:grant-type:device_code'],
            response_types: [],
            redirect_uris: [],
            token_endpoint_auth_method: 'client_secret_basic',
          },
        });
        expect(confidential.json()).toMatchObject({
          error: 'invalid_client_metadata',
        });
      } finally {
        await app.close();
      }
    });
  }, 60_000);
});
