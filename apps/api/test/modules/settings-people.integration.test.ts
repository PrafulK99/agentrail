import { randomUUID } from 'node:crypto';
import { organizationPeopleResponseSchema } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  invitationBuilder,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const now = new Date('2026-08-16T09:00:00.000Z');
const expiresAt = new Date('2026-09-01T00:00:00.000Z');
const expiresInHistory = new Date('2026-08-15T00:00:00.000Z');
const headers = { authorization: 'Bearer settings-session' };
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

async function settingsPeople(runtime: DatabaseRuntime) {
  const { db } = runtime;
  const admin = await insertActiveOrganizationGraph(db, {
    userEmail: 'zoe@example.com',
  });
  const other = await insertActiveOrganizationGraph(db, {
    userEmail: 'other@example.com',
  });
  const member = await userBuilder({ email: 'avery@example.com' }).insert(db);
  const inactive = await userBuilder({ email: 'drew@example.com' }).insert(db);
  const membership = await membershipBuilder({
    orgId: admin.organization.id,
    userId: member.id,
    role: 'member',
  }).insert(db);
  const inactiveMembership = await membershipBuilder({
    orgId: admin.organization.id,
    userId: inactive.id,
    role: 'member',
    status: 'inactive',
  }).insert(db);
  await db
    .updateTable('organization_memberships')
    .set({ created_at: new Date('2026-08-14T00:00:00.000Z') })
    .where('org_id', '=', admin.organization.id)
    .execute();

  function invite(
    email: string,
    expiry: Date,
    status: 'pending' | 'revoked' = 'pending',
    owner = admin,
  ) {
    return db
      .insertInto('organization_invitations')
      .values({
        ...invitationBuilder({
          orgId: owner.organization.id,
          invitedBy: owner.user.id,
          email,
          statusChangedAt: new Date(
            expiry.getTime() - 14 * 24 * 60 * 60 * 1_000,
          ),
        }).build(),
        expires_at: expiry,
        status,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  }
  const pending = await invite('avery@example.com', expiresAt);
  const expired = await invite('beta@example.com', expiresInHistory);
  const revoked = await invite('casey@example.com', expiresAt, 'revoked');
  const foreign = await invite(
    'foreign@example.com',
    expiresAt,
    'pending',
    other,
  );
  const url = 'https://example.com/accept-invitation';
  const getInvitation = vi.fn((externalAuthId: string) =>
    Promise.resolve({
      externalAuthId,
      externalOrgId: admin.organization.external_auth_id,
      email: pending.email,
      role: 'member',
      status: 'pending' as const,
      issuedAt: now,
      expiresAt,
      inviterExternalUserId: admin.user.external_auth_id,
      acceptedExternalUserId: null,
      updatedAt: now,
      acceptanceUrl: url,
    }),
  );

  const session = {
    externalAuthOrgId: admin.organization.external_auth_id!,
    tokenId: 'settings-token',
    issuedAt: now,
    expiresAt,
  };
  const human = (externalAuthUserId: string): AuthenticatedPrincipal => ({
    ...session,
    mode: 'direct_user',
    externalAuthSessionId: 'settings-session',
    authority: { externalAuthUserId },
    caller: { type: 'user', externalAuthUserId },
  });
  let principal = human(admin.user.external_auth_id);
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(principal),
      },
      agentCredentialValidator: {
        validateCredential: () =>
          Promise.resolve({
            credentialStatus: 'valid',
            registrationStatus: 'verified',
            registrationId: 'settings-agent',
            externalAuthOrgId: session.externalAuthOrgId,
          }),
      },
      externalAuth: createExternalAuthStub({ getInvitation }),
      now: () => now,
    },
  });
  return {
    app,
    admin,
    other,
    membership,
    inactiveMembership,
    pending,
    expired,
    revoked,
    foreign,
    url,
    getInvitation,
    signInMember() {
      principal = human(member.external_auth_id);
    },
    signInAgent() {
      principal = {
        ...session,
        mode: 'claimed_agent',
        caller: { type: 'agent', ref: 'settings-agent' },
        authority: { externalAuthUserId: admin.user.external_auth_id },
        scopes: ['product:access'],
      };
    },
  };
}

// Fails if the link lookup ignores its organization, expiry, status, or human-session guard.
it('copies only a live scoped invitation link for a human Admin', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const f = await settingsPeople(runtime);
    const link = (id: string, orgId = f.admin.organization.id) =>
      f.app.inject({
        url: `/v1/organizations/${orgId}/invitations/${id}/link`,
        headers,
      });
    try {
      const response = await link(f.pending.id);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toEqual({ url: f.url });

      for (const id of [
        f.expired.id,
        f.revoked.id,
        f.foreign.id,
        randomUUID(),
      ]) {
        expect((await link(id)).statusCode, id).toBe(404);
      }
      expect(
        (await link(f.pending.id, f.other.organization.id)).statusCode,
      ).toBe(404);

      f.signInAgent();
      expect((await link(f.pending.id)).statusCode).toBe(403);
      f.signInMember();
      expect((await link(f.pending.id)).statusCode).toBe(403);
      expect(f.getInvitation.mock.calls).toEqual([
        [f.pending.external_auth_id],
      ]);
    } finally {
      await f.app.close();
    }
  });
});

// Fails if People includes invites for Members, classifies elapsed pending invites as current,
// or does not reverse the complete keyset order when following a previous cursor.
it('counts and pages search-matched people within role and organization scope', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const f = await settingsPeople(runtime);
    const base = `/v1/organizations/${f.admin.organization.id}/people`;
    const page = async (query: string, cursor?: string | null) => {
      const params = new URLSearchParams(query);
      if (cursor) params.set('cursor', cursor);
      const response = await f.app.inject({
        url: `${base}?${params.toString()}`,
        headers,
      });
      expect(response.statusCode, response.body).toBe(200);
      return organizationPeopleResponseSchema.parse(response.json());
    };
    const ids = (results: Awaited<ReturnType<typeof page>>) =>
      results.items.map(({ entity }) => entity.id);
    try {
      const {
        admin,
        membership,
        inactiveMembership,
        pending,
        expired,
        revoked,
      } = f;
      const current = await page('');
      expect(ids(current)).toEqual([
        pending.id,
        membership.id,
        admin.membership.id,
      ]);
      expect(current.counts).toEqual({
        all: 6,
        current: 3,
        active: 2,
        inactive: 1,
        pending: 1,
        history: 2,
      });
      expect(ids(await page('status=active'))).toEqual([
        membership.id,
        admin.membership.id,
      ]);
      expect(ids(await page('status=inactive'))).toEqual([
        inactiveMembership.id,
      ]);
      expect(ids(await page('status=pending'))).toEqual([pending.id]);
      const history = await page('status=history');
      expect(ids(history)).toEqual([expired.id, revoked.id]);
      expect(history.items[0]?.entity.status).toBe('expired');
      const search = await page('status=all&q=+AvERy+');
      expect(ids(search)).toEqual([pending.id, membership.id]);
      expect(search.counts).toEqual({
        all: 2,
        current: 2,
        active: 1,
        inactive: 0,
        pending: 1,
        history: 0,
      });
      expect(ids(await page('status=all&q=%25'))).toEqual([]);
      expect(
        (
          await f.app.inject({
            url: `/v1/organizations/${f.other.organization.id}/people`,
            headers,
          })
        ).statusCode,
      ).toBe(404);

      for (const [sort, ordered] of [
        [
          'name',
          [
            pending.id,
            membership.id,
            expired.id,
            revoked.id,
            inactiveMembership.id,
            admin.membership.id,
          ],
        ],
        [
          'newest',
          [
            pending.id,
            revoked.id,
            expired.id,
            membership.id,
            inactiveMembership.id,
            admin.membership.id,
          ],
        ],
      ] as const) {
        const query = `status=all&sort=${sort}&limit=2`;
        const first = await page(query);
        expect(first.previousCursor).toBeNull();
        expect(first.nextCursor).toBeTypeOf('string');
        const second = await page(query, first.nextCursor);
        expect(second.nextCursor).toBeTypeOf('string');
        const third = await page(query, second.nextCursor);
        expect(third.nextCursor).toBeNull();
        expect([...ids(first), ...ids(second), ...ids(third)]).toEqual(ordered);
        expect(ids(await page(query, third.previousCursor))).toEqual(
          ids(second),
        );
        expect(ids(await page(query, second.previousCursor))).toEqual(
          ids(first),
        );
      }

      f.signInMember();
      const visible = await page('status=all');
      expect(ids(visible)).toEqual([
        membership.id,
        inactiveMembership.id,
        admin.membership.id,
      ]);
      expect(visible.counts).toEqual({
        all: 3,
        current: 2,
        active: 2,
        inactive: 1,
      });
      for (const status of ['pending', 'history']) {
        expect(ids(await page(`status=${status}`))).toEqual([]);
      }
    } finally {
      await f.app.close();
    }
  });
});
