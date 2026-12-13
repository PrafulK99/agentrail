import { InngestTestEngine } from '@inngest/test';
import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createBrandVaultKeysFunction } from '../../../../src/inngest/functions/brand-vaults/keys.js';
import type { AttemptService } from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import { saveCredentialFromAttempt } from '../../../../src/modules/simulation-credentials/attempt-credentials.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';

/**
 * brand-vault-keys on PostgreSQL: Mailer is signed in on its web app, and
 * has an API and an MCP server signed in to by a header, both filed under
 * the product. The attempt service's `open` and the invoked attempt are
 * stand-ins that write the rows the real ones would; their own rules are
 * proven in the attempt service's tests.
 */

type Opened = Awaited<ReturnType<AttemptService['open']>>;
const STARTED = new Date('2026-11-20T12:00:00Z');

async function surface(
  runtime: DatabaseRuntime,
  scope: { orgId: string; workspaceId: string },
  kind: 'product' | 'web_app' | 'api' | 'mcp_server',
  key: string,
) {
  const row = await runtime.db
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind,
      key,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function fact(
  runtime: DatabaseRuntime,
  scope: { orgId: string; workspaceId: string },
  entityId: string,
  attribute: 'belongs_to' | 'sign_in',
  value: object,
  valueEntityId: string | null = null,
) {
  await runtime.db
    .insertInto('brand_facts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      entity_id: entityId,
      attribute,
      value: JSON.stringify(value),
      value_entity_id: valueEntityId,
      status: 'live',
      status_changed_at: STARTED,
    })
    .execute();
}

async function setUp(
  runtime: DatabaseRuntime,
  opens: ('opened' | 'held')[],
  options: { readonly session?: boolean; readonly login?: boolean } = {},
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const product = await surface(runtime, scope, 'product', 'mailer');
  let webApp = '';
  for (const [kind, key] of [
    ['web_app', 'mailer.test'],
    ['api', 'api.mailer.test'],
    ['mcp_server', 'mcp.mailer.test/mcp'],
  ] as const) {
    const id = await surface(runtime, scope, kind, key);
    if (kind === 'web_app') webApp = id;
    await fact(runtime, scope, id, 'belongs_to', {}, product);
    if (kind === 'mcp_server')
      await fact(runtime, scope, id, 'sign_in', {
        method: 'header',
        name: 'Authorization',
      });
  }
  // Getting in signed in on the web app, and saved its login.
  const gettingIn = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'getting_in',
      surface: 'web_app',
      product_key: 'mailer',
      started_at: new Date('2026-11-20T11:00:00Z'),
      ended_at: new Date('2026-11-20T11:05:00Z'),
      result: 'done',
      model: 'anthropic:claude-sonnet-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (options.login !== false)
    await saveCredentialFromAttempt(runtime.db, Buffer.alloc(32, 9), {
      ...scope,
      attemptId: gettingIn.id,
      surfaceEntityId: webApp,
      surfaceKind: 'web_app',
      credential: {
        kind: 'login',
        login: 'agentrail-test+0195b2aa@agentmail.to',
        secret: 'a-password-0195b2aa',
        signInUrl: 'https://mailer.test/login',
      },
      now: STARTED,
    });
  // The state's contents are the task builder's, which these stand-ins
  // never run; only whether one is kept is read here.
  if (options.session !== false)
    await runtime.db
      .updateTable('simulation_test_credentials')
      .set({ browser_state: 'a-stored-state' })
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('surface_entity_id', '=', webApp)
      .execute();
  const holder = await runtime.db
    .insertInto('brand_attempts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'explore',
      surface: 'web_app',
      started_at: new Date('2026-11-20T11:30:00Z'),
      ended_at: new Date('2026-11-20T11:40:00Z'),
      result: 'done',
      model: 'anthropic:claude-opus-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const calls = {
    opens: [] as (string | null)[],
    unendedAtOpen: [] as number[],
    waits: [] as string[],
    invokes: 0,
    ended: [] as string[],
  };
  const attempts = {
    open: async (
      _scope: unknown,
      attempt: { surface: string | null; productKey: string | null },
    ): Promise<Opened> => {
      calls.opens.push(attempt.surface);
      const unended = await runtime.db
        .selectFrom('brand_attempts')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('ended_at', 'is', null)
        .execute();
      calls.unendedAtOpen.push(unended.length);
      if (opens.shift() === 'held') return { kind: 'held', by: holder.id };
      const row = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'keys',
          surface: attempt.surface as 'api' | 'mcp_server',
          product_key: attempt.productKey,
          started_at: STARTED,
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { kind: 'opened', attemptId: row.id };
    },
    end: async (_scope: unknown, attemptId: string, cause: string) => {
      calls.ended.push(cause);
      await runtime.db
        .updateTable('brand_attempts')
        .set({
          ended_at: new Date('2026-11-20T12:01:00Z'),
          failure_cause: cause,
        })
        .where('id', '=', attemptId)
        .execute();
      return true;
    },
  } as unknown as AttemptService;
  const client = new Inngest({
    id: 'keys-test',
    logger: pino({ enabled: false }),
  });
  const attemptFunction = client.createFunction(
    {
      id: 'brand-vault-attempt',
      triggers: [{ event: 'brand-vault/attempt.requested' }],
    },
    () => null,
  );
  // The invoked attempt ends the open keys row: the API's key is made, the
  // MCP server's needs a paid plan.
  const endOpenRow = (result: 'done' | 'stopped') => async () => {
    calls.invokes += 1;
    await runtime.db
      .updateTable('brand_attempts')
      .set({ ended_at: new Date('2026-11-20T12:08:00Z'), result })
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('kind', '=', 'keys')
      .where('ended_at', 'is', null)
      .execute();
    return null;
  };
  const run = () =>
    new InngestTestEngine({
      function: createBrandVaultKeysFunction(client, {
        database: runtime.db,
        attempts,
        attemptFunction,
        tokenKey: Buffer.alloc(32, 9),
        heldWaitMs: 1_500_000,
      }),
      steps: [
        { id: 'attempt-0', handler: endOpenRow('done') },
        { id: 'attempt-1', handler: endOpenRow('stopped') },
      ],
      transformCtx: (ctx) => ({
        ...ctx,
        step: {
          ...ctx.step,
          // A mocked wait's event fails Inngest's own validation in the test
          // engine, so the wait is answered here: at its timeout.
          waitForEvent: vi.fn((_id: string, options: { if: string }) => {
            calls.waits.push(options.if);
            return Promise.resolve(null);
          }) as unknown as typeof ctx.step.waitForEvent,
        },
      }),
    }).execute({
      events: [
        {
          name: 'brand-vault/keys.requested',
          data: { schemaVersion: 1, ...scope, parentRunId: 'run-discovery' },
        },
      ],
    });
  return { calls, run, holder };
}

describe('brand-vault-keys', () => {
  // Fails if someone opens the second surface's attempt while the first is
  // still running: both start from the one signed-in browser.
  it('makes keys one surface at a time and says what each row ended with', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened', 'opened']);
      const { result } = await h.run();
      expect([...new Set(h.calls.opens)]).toEqual(['api', 'mcp_server']);
      expect(Math.max(...h.calls.unendedAtOpen)).toBe(0);
      expect(result).toMatchObject({
        surfaces: [{ state: 'has_key' }, { state: 'no_key' }],
      });
    });
  });

  // Fails if someone gives up on a held row, or opens again without waiting
  // for it to report.
  it('waits for the row that holds the browser, then opens again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['held', 'opened', 'opened']);
      await h.run();
      expect([...new Set(h.calls.waits)]).toEqual([
        `async.data.attemptId == '${h.holder.id}'`,
      ]);
      expect(h.calls.opens.filter((one) => one === 'api')).toHaveLength(2);
    });
  });
  // Fails if someone starts a sandbox for a login with no signed-in state
  // and no key of ours (an account made over HTTP): the key maker would read
  // the docs and report the product refusing, as JobBoard's attempt did.
  it('ends a surface with nothing to make a key from as ours, with no sandbox', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened', 'opened'], {
        session: false,
        login: false,
      });
      const { result } = await h.run();
      expect(h.calls.invokes).toBe(0);
      expect([...new Set(h.calls.ended)]).toEqual([
        'No signed-in session or saved login to make a key from.',
      ]);
      expect(result).toMatchObject({
        surfaces: [{ state: 'still_trying' }, { state: 'still_trying' }],
      });
    });
  });

  // Fails if someone keeps an account made through the product's API (a
  // saved login, no browser session) from a keys attempt.
  it('starts an attempt from a saved login with no browser session', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened', 'opened'], { session: false });
      await h.run();
      expect(h.calls.invokes).toBe(2);
      expect(h.calls.ended).toEqual([]);
    });
  });
});
