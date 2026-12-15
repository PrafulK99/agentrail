import { readFileSync } from 'node:fs';

import type { BrowserState } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { mintAttemptToken } from '@agentrail/simulation-tokens';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { errorHandlerPlugin } from '../../../src/errors/error-handler.js';
import { gettingInInternalRoutes } from '../../../src/modules/brand-vaults/attempts/getting-in-internal-routes.js';
import { createGettingInService } from '../../../src/modules/brand-vaults/attempts/getting-in-service.js';
import {
  checkGettingInReport,
  readGettingInRecord,
} from '../../../src/modules/brand-vaults/attempts/getting-in-task.js';
import { readBrowserState } from '../../../src/modules/simulation-credentials/index.js';
import type { Telemetry } from '../../../src/observability/reporter.js';
import { requestContextPlugin } from '../../../src/plugins/request-context.js';
import {
  AgentMailError,
  type MailMessage,
  type SimulationInbox,
} from '../../../src/ports/simulation-inbox.js';
import { insertActiveOrganizationGraph } from '../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';

/**
 * Getting in's sandbox routes on PostgreSQL (access LLD §6.4): mail only for
 * the attempt's own workspace and window, a person's credential always wins
 * its surface, and the signed-in state is kept only on the login the
 * attempt signed in with. Mailer is the example; its web app was written by
 * research as `mailer.test/login` before getting in ran.
 */

const SECRET = 'the-attempt-token-secret-for-these-tests-only';
const TOKEN_KEY = Buffer.alloc(32, 7);
/** What the routes reported to Sentry, as the error handler does. */
const reported: unknown[] = [];
const telemetry: Telemetry = {
  captureException: (error: unknown) => {
    reported.push(error);
  },
  startCheckIn: () => 'check-in',
  checkIn: () => undefined,
  flush: () => Promise.resolve(true),
};

function recordingInbox(messages: MailMessage[], failure?: Error) {
  const reads: { address: string; since: Date }[] = [];
  const inbox: SimulationInbox = {
    addressOf: (id) => `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
    messagesSince: (address, since) => {
      reads.push({ address, since });
      return failure === undefined
        ? Promise.resolve(messages)
        : Promise.reject(failure);
    },
    newestMessage: () => Promise.reject(new Error('not read here')),
    deleteMessages: () => Promise.resolve(),
  };
  return { inbox, reads };
}

async function setUp(
  runtime: DatabaseRuntime,
  messages: MailMessage[] = [],
  failure?: Error,
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const { inbox, reads } = recordingInbox(messages, failure);
  const gettingIn = createGettingInService({
    database: runtime.db,
    tokenKey: TOKEN_KEY,
    inbox,
    publisher: { publish: () => Promise.resolve() },
  });
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  await app.register(gettingInInternalRoutes, {
    gettingIn,
    tokenSecret: SECRET,
  });
  const attempt = async (
    kind: 'getting_in' | 'keys',
    startedAt: Date,
    surface: 'website' | 'web_app' = 'website',
    ended?: { readonly at: Date; readonly result: 'done' },
  ) => {
    const row = await runtime.db
      .insertInto('brand_attempts')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        kind,
        surface,
        started_at: startedAt,
        record_prefix: 'attempts/x/',
        model: 'anthropic:claude-sonnet-5-5',
        ...(ended ? { ended_at: ended.at, result: ended.result } : {}),
      })
      .returning(['id', 'started_at'])
      .executeTakeFirstOrThrow();
    return row;
  };
  const call = (
    attemptId: string,
    method: 'POST' | 'PUT',
    path: string,
    payload: unknown,
  ) =>
    app.inject({
      method,
      url: `/internal/brand-attempts/${attemptId}/${path}`,
      payload: payload as Record<string, unknown>,
      headers: {
        authorization: `Bearer ${mintAttemptToken({
          secret: SECRET,
          attemptId,
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          expiresAt: new Date(Date.now() + 60 * 60_000),
        })}`,
      },
    });
  const entity = (kind: 'web_app' | 'api' | 'mcp_server', key: string) =>
    runtime.db
      .insertInto('brand_entities')
      .values({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        kind,
        key,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  return { graph, scope, inbox, reads, attempt, call, entity, db: runtime.db };
}

const OUR_LOGIN = (address: string) => ({
  kind: 'login',
  surface: { kind: 'web_app', url: 'https://mailer.test/emails' },
  login: address,
  secret: 'Gx7!kq2…not-a-real-password',
  signInUrl: 'https://mailer.test/login',
});

const STATE: BrowserState = {
  signedInUrl: 'https://mailer.test/emails',
  cookies: [
    {
      name: 'session',
      value: 'made-up-session-value',
      domain: 'mailer.test',
      path: '/',
      expires: 1_900_000_000,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
  ],
  origins: [],
};

describe('getting in: read my mail', () => {
  // I1. Patchy's Admin invited our address before this attempt's agent
  // started. Fails if someone reads from the agent's start (the invitation
  // is never handed over) or takes the address from the request.
  it('reads first from the attempt’s window, then from the newest mail handed over', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, [
        {
          id: 'msg-confirm',
          received: '2026-11-20T11:59:30.000Z',
          from: 'Mailer <noreply@mailer.test>',
          subject: 'Confirm your email',
          text: 'Confirm: https://mailer.test/confirm?token=made-up',
        },
      ]);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const first = await h.call(row.id, 'POST', 'mail', { seen: [] });
      expect(first.statusCode).toBe(200);
      expect(first.json<{ messages: unknown[] }>().messages).toHaveLength(1);
      await h.call(row.id, 'POST', 'mail', {
        after: '2026-11-20T11:59:30.000Z',
        seen: ['msg-confirm'],
      });
      expect(h.reads).toEqual([
        {
          address: h.inbox.addressOf(h.scope.workspaceId),
          since: new Date('2026-11-20T11:59:00Z'),
        },
        {
          address: h.inbox.addressOf(h.scope.workspaceId),
          since: new Date('2026-11-20T11:59:30Z'),
        },
      ]);
    });
  });

  // Fails if someone lets `after` reach before the attempt's window (the
  // agent can call this route itself): an older attempt's used code would be
  // handed over again.
  it('never reads from before the attempt’s window', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      await h.call(row.id, 'POST', 'mail', {
        after: '2026-11-20T11:00:00.000Z',
        seen: [],
      });
      expect(h.reads.map(({ since }) => since)).toEqual([
        new Date('2026-11-20T11:59:00Z'),
      ]);
    });
  });

  // I2. A welcome and a confirmation in the same whole second: fails if
  // someone stops leaving out by id the mail already handed over. (The
  // adapter's keeping of mail stamped at `after` is AgentMail's own replay.)
  it('hands over a second mail stamped in the same second, and not the first again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const stamp = '2026-11-20T12:00:05.000Z';
      const h = await setUp(runtime, [
        {
          id: 'msg-welcome',
          received: stamp,
          from: 'a@mailer.test',
          subject: 'Welcome',
          text: 'Welcome',
        },
        {
          id: 'msg-confirm',
          received: stamp,
          from: 'a@mailer.test',
          subject: 'Confirm',
          text: 'Your code is 482913',
        },
      ]);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const later = await h.call(row.id, 'POST', 'mail', {
        after: stamp,
        seen: ['msg-welcome'],
      });
      expect(
        later
          .json<{ messages: { id: string }[] }>()
          .messages.map(({ id }) => id),
      ).toEqual(['msg-confirm']);
    });
  });

  // A keys attempt reads mail since the decision of 2026-11-20 (the
  // keys tests prove it); a sign-in on a person's login still never does.
  it('refuses a sign-in on a person’s login', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const app = await h.entity('web_app', 'mailer.test');
      await h.db
        .insertInto('simulation_test_credentials')
        .values({
          org_id: h.scope.orgId,
          workspace_id: h.scope.workspaceId,
          surface_entity_id: app.id,
          kind: 'login',
          secret: 'cipher',
          login: 'ops@mailer.test',
          sign_in_url: 'https://mailer.test/login',
          created_by: h.graph.user.id,
        })
        .execute();
      const signIn = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:10:00Z'),
        'web_app',
      );
      expect(
        (await h.call(signIn.id, 'POST', 'mail', { seen: [] })).statusCode,
      ).toBe(403);
      expect(h.reads).toEqual([]);
    });
  });
});

describe('getting in: save credential and the signed-in state', () => {
  // Fails if someone makes a second entity for research's web app on the
  // same host, or lets discovery overwrite a person's login.
  it('saves onto research’s web app, and never over a person’s login', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const research = await h.entity('web_app', 'mailer.test/login');
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const address = h.inbox.addressOf(h.scope.workspaceId);

      const saved = await h.call(
        row.id,
        'POST',
        'credentials',
        OUR_LOGIN(address),
      );
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual({
        saved: true,
        surfaceEntityId: research.id,
      });

      // An Admin takes the surface over with their own login.
      await h.db
        .updateTable('simulation_test_credentials')
        .set({
          login: 'ops@mailer.test',
          created_by: h.graph.user.id,
          made_in_attempt_id: null,
        })
        .where('surface_entity_id', '=', research.id)
        .execute();
      const refused = await h.call(
        row.id,
        'POST',
        'credentials',
        OUR_LOGIN(address),
      );
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ code: string }>().code).toBe(
        'SURFACE_HELD_BY_CUSTOMER',
      );
      const live = await h.db
        .selectFrom('simulation_test_credentials')
        .select(['login', 'created_by'])
        .where('surface_entity_id', '=', research.id)
        .where('deleted_at', 'is', null)
        .executeTakeFirstOrThrow();
      expect(live).toEqual({
        login: 'ops@mailer.test',
        created_by: h.graph.user.id,
      });
    });
  });

  // Fails if someone accepts a kind the surface does not take.
  it('refuses an emailed-code login on an API surface', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const response = await h.call(row.id, 'POST', 'credentials', {
        kind: 'emailed_code',
        surface: { kind: 'api', url: 'https://acmebot.test/api' },
        login: h.inbox.addressOf(h.scope.workspaceId),
        signInUrl: 'https://acmebot.test/api/verify',
      });
      expect(response.statusCode).toBe(400);
    });
  });

  // Fails if saveCredentialRequestSchema lets emailed_code carry a secret or
  // api_key carry login/signInUrl, which violates simulation_test_credentials_values_check
  // (SQLSTATE 23514) and returns 500 instead of 400.
  it('refuses kind-incompatible credential fields with 400 instead of hitting check constraint 23514', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const emailedWithSecret = await h.call(row.id, 'POST', 'credentials', {
        kind: 'emailed_code',
        surface: { kind: 'web_app', url: 'https://app.example.com/dashboard' },
        login: h.inbox.addressOf(h.scope.workspaceId),
        secret: 'should-not-be-sent',
        signInUrl: 'https://app.example.com/login',
      });
      expect(emailedWithSecret.statusCode).toBe(400);

      const apiKeyWithLogin = await h.call(row.id, 'POST', 'credentials', {
        kind: 'api_key',
        surface: { kind: 'api', url: 'https://api.example.com/v1' },
        login: h.inbox.addressOf(h.scope.workspaceId),
        secret: 'sk_test_123456',
        signInUrl: 'https://app.example.com/login',
        howSupplied: {
          via: 'header',
          name: 'Authorization',
          prefix: 'Bearer ',
        },
      });
      expect(apiKeyWithLogin.statusCode).toBe(400);
    });
  });

  // Fails if someone stores a state for a login a person replaced while the
  // attempt ran: the state would sign runs in as the wrong account.
  it('keeps the state on the login it signed in with, and refuses it once replaced', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const saved = await h.call(
        row.id,
        'POST',
        'credentials',
        OUR_LOGIN(h.inbox.addressOf(h.scope.workspaceId)),
      );
      const { surfaceEntityId } = saved.json<{ surfaceEntityId: string }>();
      const stored = await h.call(row.id, 'PUT', 'browser-state', {
        ...STATE,
        surfaceEntityId,
      });
      expect(stored.statusCode).toBe(200);
      expect(
        await readBrowserState(h.db, TOKEN_KEY, {
          ...h.scope,
          surfaceEntityId,
        }),
      ).toMatchObject({
        signedInUrl: STATE.signedInUrl,
        cookies: STATE.cookies,
      });

      // A later sign-in step (it did not make the row) after a person
      // replaced the login while it ran.
      await h.db
        .updateTable('brand_attempts')
        .set({ ended_at: new Date('2026-11-20T12:30:00Z'), result: 'done' })
        .where('id', '=', row.id)
        .execute();
      const later = await h.attempt(
        'getting_in',
        new Date('2026-11-20T13:00:00Z'),
        'web_app',
      );
      await h.db
        .updateTable('simulation_test_credentials')
        .set({
          login: 'ops@mailer.test',
          created_by: h.graph.user.id,
          made_in_attempt_id: null,
          browser_state: null,
          updated_at: new Date('2026-11-20T13:05:00Z'),
        })
        .where('surface_entity_id', '=', surfaceEntityId)
        .execute();
      const refused = await h.call(later.id, 'PUT', 'browser-state', {
        ...STATE,
        surfaceEntityId,
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ code: string }>().code).toBe('LOGIN_CHANGED');
    });
  });
});

describe('getting in: AgentMail failing', () => {
  // Fails if someone answers a full AgentMail account as an outage: the
  // recorder would ask again for the whole wait on what cannot change.
  it('answers a full mail account with a refusal, and an outage with a 503', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const full = await setUp(
        runtime,
        [],
        new AgentMailError(
          'Creating the shared inbox',
          403,
          'limit_exceeded',
          'answered 403 LimitExceededError: Inbox limit exceeded',
        ),
      );
      const row = await full.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const refused = await full.call(row.id, 'POST', 'mail', { seen: [] });
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ code: string }>().code).toBe('INBOX_UNAVAILABLE');
      // Fails if someone drops the report: a 409 is not logged as an error,
      // and only a person can free an inbox.
      expect(reported).toContainEqual(
        expect.objectContaining({ code: 'limit_exceeded' }),
      );
    });
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const down = await setUp(
        runtime,
        [],
        new AgentMailError(
          "Reading the workspace's mail",
          502,
          null,
          'answered 502',
        ),
      );
      const row = await down.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      expect(
        (await down.call(row.id, 'POST', 'mail', { seen: [] })).statusCode,
      ).toBe(503);
    });
  });

  // Fails if someone answers a refusal no retry fixes (a revoked key, an
  // inbox gone) as an outage the recorder asks again on, or a rate limit as
  // final.
  it.each([
    [401, 'unauthorized', 502, 'UPSTREAM_REJECTED'],
    [404, 'not_found', 502, 'UPSTREAM_REJECTED'],
    [429, 'rate_limited', 503, 'UPSTREAM_UNAVAILABLE'],
  ])(
    'answers AgentMail %i (%s) as %i',
    async (status, code, statusCode, answerCode) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const refusing = await setUp(
          runtime,
          [],
          new AgentMailError(
            "Reading the workspace's mail",
            status,
            code,
            `answered ${String(status)}`,
          ),
        );
        const row = await refusing.attempt(
          'getting_in',
          new Date('2026-11-20T12:00:00Z'),
        );
        const answer = await refusing.call(row.id, 'POST', 'mail', {
          seen: [],
        });
        expect(answer.statusCode).toBe(statusCode);
        expect(answer.json<{ code: string }>().code).toBe(answerCode);
      });
    },
  );
});

describe('getting in: an MCP server keyed by its address', () => {
  // D2's review. Fails if someone matches only host-keyed entities: a key
  // saved for research's `https://mcp.mailer.test/mcp` would land on a new
  // entity, and keys would be made twice.
  it('saves onto the MCP server research keyed by its full address', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const research = await h.entity(
        'mcp_server',
        'https://mcp.mailer.test/mcp',
      );
      const withPort = await h.entity(
        'mcp_server',
        'https://mcp.tailspin-dev.test:8443/mcp',
      );
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const saved = await h.call(row.id, 'POST', 'credentials', {
        kind: 'api_key',
        surface: { kind: 'mcp_server', url: 'https://mcp.mailer.test/mcp' },
        secret: 're_made_up_for_this_test',
        howSupplied: {
          as: 'header',
          name: 'Authorization',
          scheme: 'Bearer',
          hosts: ['mcp.mailer.test'],
        },
      });
      expect(saved.json()).toEqual({
        saved: true,
        surfaceEntityId: research.id,
      });
      // One on a port: the saved surface's key drops it.
      const onPort = await h.call(row.id, 'POST', 'credentials', {
        kind: 'api_key',
        surface: {
          kind: 'mcp_server',
          url: 'https://mcp.tailspin-dev.test:8443/mcp',
        },
        secret: 'made_up_for_this_test_2',
        howSupplied: {
          as: 'header',
          name: 'Authorization',
          scheme: 'Bearer',
          hosts: ['mcp.tailspin-dev.test'],
        },
      });
      expect(onPort.json()).toEqual({
        saved: true,
        surfaceEntityId: withPort.id,
      });
    });
  });
});

describe('getting in: a surface address with no scheme', () => {
  // Fails if someone answers a bare host as "this surface takes no
  // credential": the agent would give up and the account would be lost.
  it('tells the agent to send the full address', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const response = await h.call(row.id, 'POST', 'credentials', {
        ...OUR_LOGIN(h.inbox.addressOf(h.scope.workspaceId)),
        surface: { kind: 'web_app', url: 'mailer.test' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ message: string }>().message).toContain(
        'https://mailer.example.com/emails',
      );
    });
  });
});

describe('getting in: what the access read stands on', () => {
  // I4. Fails if someone counts only web apps and sign-up surfaces: an API
  // sold through sales, with no key, would read "nothing to sign in to".
  it('finds an API surface with no key', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const api = await h.entity('api', 'api.salesonly.test');
      // The record states it: a surface research retired no longer counts.
      await h.db
        .insertInto('brand_facts')
        .values({
          org_id: h.scope.orgId,
          workspace_id: h.scope.workspaceId,
          entity_id: api.id,
          attribute: 'host',
          value: JSON.stringify({ host: 'api.salesonly.test' }),
          status: 'live',
          status_changed_at: new Date('2026-11-20T12:00:00Z'),
        })
        .execute();
      const record = await readGettingInRecord(h.db, h.scope);
      expect(record.surfaces).toEqual([]);
      expect(record.surfaceWithoutCredential).toBe(true);
    });
  });
});

describe('getting in: the report’s own checks', () => {
  // Decisions B. Fails if someone lets AgentMail's outage reach the
  // customer as "the mail did not arrive".
  it('ends a mail_not_arrived as ours when the inbox could not be read', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const attemptRow = await h.db
        .selectFrom('brand_attempts')
        .selectAll()
        .where('id', '=', row.id)
        .executeTakeFirstOrThrow();
      const notArrived = {
        result: 'stopped' as const,
        mode: null,
        stoppedReason: 'mail_not_arrived' as const,
        notMadeReason: null,
        stoppedBy: 'We sent you a confirmation email.',
        signedIn: null,
        signUpUrl: null,
        signInUrl: null,
        method: null,
        steps: [],
        leftBehind: [],
        waitUntil: null,
      };
      const at = new Date('2026-11-20T12:10:00Z');
      expect(
        await checkGettingInReport(attemptRow, notArrived, h.db, at, {
          mailUnreadable: true,
          pages: '',
          network: '',
        }),
      ).toBe('The inbox could not be read.');
      expect(
        await checkGettingInReport(attemptRow, notArrived, h.db, at, {
          mailUnreadable: false,
          pages: '',
          network: '',
        }),
      ).toBeNull();
      // Fails if someone keys it on the agent's wording: an agent that stops
      // with "other" after our failed read would read as the product's.
      expect(
        await checkGettingInReport(
          attemptRow,
          {
            ...notArrived,
            stoppedReason: 'other',
            stoppedBy: 'Agentrail answered 409',
          },
          h.db,
          at,
          { mailUnreadable: true, pages: '', network: '' },
        ),
      ).toBe('The inbox could not be read.');
      // The real run's unreached website (larder.test): ours, never the
      // product's refusal. Fails if someone stops calling the check.
      const unreached = (name: string) =>
        readFileSync(
          new URL(
            `../../fixtures/brand-discovery/getting-in/unreachable/${name}`,
            import.meta.url,
          ),
          'utf8',
        );
      expect(
        await checkGettingInReport(
          attemptRow,
          JSON.parse(unreached('agent-report.json')) as typeof notArrived,
          h.db,
          at,
          {
            mailUnreadable: false,
            pages: unreached('pages.jsonl'),
            network: '',
          },
        ),
      ).toBe('The website could not be reached.');
      // The same unreached site read as "no account to make" (parent's
      // decision): a refusal is the product's only with its own answer.
      // Fails if someone gates the check on stopped alone: discovery would
      // stop trying the website.
      expect(
        await checkGettingInReport(
          attemptRow,
          {
            ...(JSON.parse(
              unreached('agent-report.json'),
            ) as typeof notArrived),
            result: 'not_made',
            stoppedReason: null,
            stoppedBy: null,
            notMadeReason: 'no_sign_up',
          },
          h.db,
          at,
          {
            mailUnreadable: false,
            pages: unreached('pages.jsonl'),
            network: '',
          },
        ),
      ).toBe('The website could not be reached.');
    });
  });

  // E22. Fails if someone accepts "signed up" when no login was saved: runs
  // would wait for an account nobody can sign in to.
  it('ends a done signed_up with no saved login as ours', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const row = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
      );
      const attemptRow = await h.db
        .selectFrom('brand_attempts')
        .selectAll()
        .where('id', '=', row.id)
        .executeTakeFirstOrThrow();
      const cause = await checkGettingInReport(
        attemptRow,
        {
          result: 'done',
          mode: 'signed_up',
          stoppedReason: null,
          notMadeReason: null,
          stoppedBy: null,
          signedIn: {
            surface: 'web_app',
            url: 'https://mailer.test/emails',
            event: { file: 'pages', seq: 12 },
          },
          signUpUrl: 'https://mailer.test/signup',
          signInUrl: 'https://mailer.test/login',
          method: 'email_link',
          steps: [],
          leftBehind: [],
          waitUntil: null,
        },
        h.db,
        new Date('2026-11-20T12:10:00Z'),
        { mailUnreadable: false, pages: '', network: '' },
      );
      expect(cause).toBe('Reported signed in without saving a login.');
    });
  });

  // E7. Fails if someone deletes a customer's login when the product says
  // the account is gone, or keeps handing runs our dead one.
  it('deletes our login when our account is gone, never a person’s', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime);
      const app = await h.entity('web_app', 'mailer.test');
      const first = await h.attempt(
        'getting_in',
        new Date('2026-11-20T11:00:00Z'),
        'website',
        { at: new Date('2026-11-20T11:10:00Z'), result: 'done' },
      );
      await h.db
        .insertInto('simulation_test_credentials')
        .values({
          org_id: h.scope.orgId,
          workspace_id: h.scope.workspaceId,
          surface_entity_id: app.id,
          kind: 'login',
          secret: 'cipher',
          login: h.inbox.addressOf(h.scope.workspaceId),
          sign_in_url: 'https://mailer.test/login',
          made_in_attempt_id: first.id,
          // A delete must clear it too: the table keeps no state on a
          // deleted row.
          browser_state: 'state-cipher',
        })
        .execute();
      const signIn = await h.attempt(
        'getting_in',
        new Date('2026-11-20T12:00:00Z'),
        'web_app',
      );
      const signInRow = await h.db
        .selectFrom('brand_attempts')
        .selectAll()
        .where('id', '=', signIn.id)
        .executeTakeFirstOrThrow();
      const gone = {
        result: 'stopped' as const,
        mode: null,
        stoppedReason: 'account_gone' as const,
        notMadeReason: null,
        stoppedBy: 'No account exists for this address.',
        signedIn: null,
        signUpUrl: null,
        signInUrl: null,
        method: null,
        steps: [],
        leftBehind: [],
        waitUntil: null,
      };
      expect(
        await checkGettingInReport(
          signInRow,
          gone,
          h.db,
          new Date('2026-11-20T12:05:00Z'),
          { mailUnreadable: false, pages: '', network: '' },
        ),
      ).toBeNull();
      const live = () =>
        h.db
          .selectFrom('simulation_test_credentials')
          .select('id')
          .where('surface_entity_id', '=', app.id)
          .where('deleted_at', 'is', null)
          .execute();
      expect(await live()).toEqual([]);

      await h.db
        .insertInto('simulation_test_credentials')
        .values({
          org_id: h.scope.orgId,
          workspace_id: h.scope.workspaceId,
          surface_entity_id: app.id,
          kind: 'login',
          secret: 'cipher',
          login: 'ops@mailer.test',
          sign_in_url: 'https://mailer.test/login',
          created_by: h.graph.user.id,
        })
        .execute();
      await checkGettingInReport(
        signInRow,
        gone,
        h.db,
        new Date('2026-11-20T12:06:00Z'),
        { mailUnreadable: false, pages: '', network: '' },
      );
      expect(await live()).toHaveLength(1);
    });
  });
});
