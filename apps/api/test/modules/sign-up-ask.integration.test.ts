import { Inngest } from 'inngest';
import { describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createOnboardingService } from '../../src/modules/onboarding/index.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * The sign-up ask's dismissal (access LLD D11, 6.5): an Admin closes it, the
 * answer is the access read with the ask off, and it comes back only after a
 * refusal newer than the newest close. Patchy runs a beta waitlist, so our
 * agent's sign-up was refused with `invite_or_waitlist`.
 */

const AUTHORIZATION = { authorization: 'Bearer test-access-token' };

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
  simulations: {
    timeBudgetSeconds: 1800,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
    runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
};

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-sign-up-ask',
    tokenId: 'token-sign-up-ask',
    issuedAt: new Date('2026-11-20T09:00:00.000Z'),
    expiresAt: new Date('2026-11-20T13:00:00.000Z'),
  };
}

function refusal(endedAt: string) {
  return {
    kind: 'getting_in' as const,
    surface: 'web_app' as const,
    started_at: new Date(new Date(endedAt).getTime() - 10 * 60_000),
    ended_at: new Date(endedAt),
    result: 'stopped' as const,
    stopped_by: "You're on the list. We'll email you when a spot opens.",
    report: {
      agent: {
        result: 'stopped',
        mode: null,
        stoppedReason: 'invite_or_waitlist',
        notMadeReason: null,
        stoppedBy: "You're on the list. We'll email you when a spot opens.",
        signedIn: null,
        signUpUrl: null,
        signInUrl: null,
        method: null,
        steps: [],
        leftBehind: [],
        waitUntil: null,
      },
    },
    model: 'anthropic:claude-sonnet-5-5',
  };
}

describe('sign-up ask dismissal', () => {
  it('lets an Admin close it, moves the time on every close, and refuses a member', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const patchy = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-patchy-priya',
        orgExternalAuthId: 'external-patchy-org',
      });
      const sam = await userBuilder({
        externalAuthId: 'external-patchy-sam',
        email: 'sam@patchy.test',
      }).insert(runtime.db);
      await membershipBuilder({
        orgId: patchy.organization.id,
        userId: sam.id,
        role: 'member',
      }).insert(runtime.db);
      const scope = {
        org_id: patchy.organization.id,
        workspace_id: patchy.workspace.id,
      };
      await runtime.db
        .insertInto('onboarding')
        .values({ ...scope, step: 'done', started_by: patchy.user.id })
        .execute();
      // The record states the web app (getting in targets only a surface
      // with a live fact or a live credential).
      const webApp = await runtime.db
        .insertInto('brand_entities')
        .values({ ...scope, kind: 'web_app', key: 'app.patchy.test' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('brand_facts')
        .values({
          ...scope,
          entity_id: webApp.id,
          attribute: 'host',
          value: JSON.stringify({ host: 'app.patchy.test' }),
          status: 'live',
          status_changed_at: new Date('2026-11-20T09:00:00.000Z'),
        })
        .execute();
      await runtime.db
        .insertInto('brand_attempts')
        .values({ ...scope, ...refusal('2026-11-20T09:10:00.000Z') })
        .execute();

      let clock = new Date('2026-11-20T10:00:00.000Z');
      let caller = sam;
      const client = new Inngest({ id: 'argus-api-test' });
      vi.spyOn(client, 'send').mockResolvedValue({ ids: [] });
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        inngestClient: client,
        inngestFunctions: [],
        onboarding: createOnboardingService({
          database: runtime.db,
          now: () => clock,
        }),
        authTenant: {
          accessTokenVerifier: {
            verifyAccessToken: () =>
              Promise.resolve(
                principal({
                  externalAuthUserId: caller.external_auth_id,
                  externalAuthOrgId: patchy.organization.external_auth_id ?? '',
                }),
              ),
          },
          externalAuth: createExternalAuthStub(),
          now: () => clock,
        },
      });
      const workspace = `/v1/workspaces/${patchy.workspace.id}`;
      const dismiss = () =>
        app.inject({
          method: 'POST',
          url: `${workspace}/onboarding/sign-up-ask/dismiss`,
          headers: AUTHORIZATION,
        });
      const read = async () =>
        (
          await app.inject({
            method: 'GET',
            url: `${workspace}/access`,
            headers: AUTHORIZATION,
          })
        ).json<{ showAsk: boolean }>();
      const dismissedAt = async () =>
        (
          await runtime.db
            .selectFrom('onboarding')
            .select('sign_up_ask_dismissed_at')
            .where('org_id', '=', scope.org_id)
            .where('workspace_id', '=', scope.workspace_id)
            .executeTakeFirstOrThrow()
        ).sign_up_ask_dismissed_at;

      // Fails if someone lets a member close the ask: only an Admin can act
      // on it, and the close is the workspace's.
      const refused = await dismiss();
      expect(refused.statusCode, refused.body).toBe(403);
      expect(await dismissedAt()).toBeNull();

      // Priya closes it. The answer is the access read with the ask off.
      caller = patchy.user;
      expect((await read()).showAsk).toBe(true);
      const closed = await dismiss();
      expect(closed.statusCode, closed.body).toBe(200);
      expect(closed.json()).toMatchObject({
        state: 'refused',
        reason: 'invite_or_waitlist',
        waysIn: ['share_login', 'invite_address'],
        showAsk: false,
      });
      expect(await dismissedAt()).toEqual(clock);
      expect(
        await runtime.db
          .selectFrom('audit_events')
          .select(['action', 'actor_user_id'])
          .where('org_id', '=', scope.org_id)
          .where('action', '=', 'onboarding.sign_up_ask_dismissed')
          .execute(),
      ).toEqual([
        {
          action: 'onboarding.sign_up_ask_dismissed',
          actor_user_id: patchy.user.id,
        },
      ]);

      // A second refusal after the close shows it again; closing it again
      // must move the time past that refusal. Fails if someone keeps the
      // ready notice's "only once" guard on this column.
      await runtime.db
        .insertInto('brand_attempts')
        .values({ ...scope, ...refusal('2026-11-20T10:30:00.000Z') })
        .execute();
      expect((await read()).showAsk).toBe(true);
      clock = new Date('2026-11-20T11:00:00.000Z');
      const again = await dismiss();
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json()).toMatchObject({ showAsk: false });
      expect(await dismissedAt()).toEqual(clock);

      await app.close();
    });
  }, 120_000);
});
