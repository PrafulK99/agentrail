import { InngestTestEngine } from '@inngest/test';
import { sql, type DatabaseRuntime } from '@agentrail/db';
import { Inngest, StepError } from 'inngest';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

import { createBrandVaultGettingInFunction } from '../../../../src/inngest/functions/brand-vaults/getting-in.js';
import type { AttemptService } from '../../../../src/modules/brand-vaults/attempts/attempt-service.js';
import type { SimulationInbox } from '../../../../src/ports/simulation-inbox.js';
import { insertActiveOrganizationGraph } from '../../../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../../../support/database.js';

/**
 * brand-vault-getting-in on PostgreSQL: what it opens from the rows, how it
 * waits on a held row, and that it deletes the mail an attempt used. The
 * attempt service's `open` and the invoked attempt are stand-ins that write
 * the rows the real ones would; their own rules are proven in the attempt
 * service's tests. Mailer's website was just typed at entry.
 */

type Opened = Awaited<ReturnType<AttemptService['open']>>;

const DONE = {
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
};

async function setUp(
  runtime: DatabaseRuntime,
  opens: ('opened' | 'held')[],
  options: {
    readonly noInbox?: boolean;
    readonly attemptFails?: boolean;
    /** The step whose read of the rows PostgreSQL refuses. */
    readonly refuseReadIn?: 'open' | 'delete-mail' | 'ended';
    /** The event's reason and canSignUp; website entry by default. */
    readonly reason?: 'website_saved' | 'discovery';
    readonly canSignUp?: boolean;
    /** The org's creator signed up with our inbox's address for this workspace. */
    readonly creatorIsOurAgent?: boolean;
  } = {},
) {
  // Renames the attempts table once, so the next read of the rows fails.
  let refused = false;
  const refuseReads = async (at: 'open' | 'delete-mail' | 'ended') => {
    if (options.refuseReadIn !== at || refused) return;
    refused = true;
    await sql`alter table brand_attempts rename to brand_attempts_gone`.execute(
      runtime.db,
    );
  };
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const calls = {
    opens: [] as { surface: string | null; role: string }[],
    invokes: [] as string[],
    invokeData: [] as unknown[],
    waits: [] as string[],
    deletes: [] as { address: string; since: Date }[],
  };
  const holder = await runtime.db
    .insertInto('brand_attempts')
    .values({
      ...{ org_id: scope.orgId, workspace_id: scope.workspaceId },
      kind: 'keys',
      started_at: new Date('2026-11-20T11:00:00Z'),
      ended_at: new Date('2026-11-20T11:05:00Z'),
      result: 'done',
      model: 'anthropic:claude-sonnet-5-5',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const attempts = {
    open: async (
      _scope: unknown,
      attempt: { surface: string | null; role: string },
    ): Promise<Opened> => {
      calls.opens.push({ surface: attempt.surface, role: attempt.role });
      if (opens.shift() === 'held') return { kind: 'held', by: holder.id };
      const row = await runtime.db
        .insertInto('brand_attempts')
        .values({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          kind: 'getting_in',
          surface: 'website',
          started_at: new Date('2026-11-20T12:00:00Z'),
          model: 'anthropic:claude-sonnet-5-5',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { kind: 'opened', attemptId: row.id };
    },
  } as unknown as AttemptService;
  const inbox: SimulationInbox = {
    addressOf: (id) => `agentrail-test+${id.replaceAll('-', '')}@agentmail.to`,
    messagesSince: () => Promise.resolve([]),
    newestMessage: () => Promise.reject(new Error('not read here')),
    deleteMessages: async (address, since) => {
      calls.deletes.push({ address, since });
      await refuseReads('ended');
    },
  };
  const client = new Inngest({
    id: 'getting-in-test',
    logger: pino({ enabled: false }),
  });
  const attemptFunction = client.createFunction(
    {
      id: 'brand-vault-attempt',
      triggers: [{ event: 'brand-vault/attempt.requested' }],
    },
    () => null,
  );
  const engine = () =>
    new InngestTestEngine({
      function: createBrandVaultGettingInFunction(client, {
        database: runtime.db,
        attempts,
        inbox: options.noInbox ? undefined : inbox,
        attemptFunction,
        heldWaitMs: 1_500_000,
      }),
      steps: [
        {
          // The invoked attempt ends its row done, as a sign-up that worked.
          id: 'attempt-0',
          handler: async () => {
            const row = await runtime.db
              .selectFrom('brand_attempts')
              .select('id')
              .where('org_id', '=', scope.orgId)
              .where('workspace_id', '=', scope.workspaceId)
              .where('kind', '=', 'getting_in')
              .where('ended_at', 'is', null)
              .executeTakeFirstOrThrow();
            calls.invokes.push(row.id);
            await runtime.db
              .updateTable('brand_attempts')
              .set({
                ended_at: new Date('2026-11-20T12:08:00Z'),
                result: 'done',
                report: { agent: DONE },
              })
              .where('id', '=', row.id)
              .execute();
            await refuseReads('delete-mail');
            return { attemptId: row.id, ended: 'reported' };
          },
        },
      ],
      transformCtx: (ctx) => ({
        ...ctx,
        step: {
          ...ctx.step,
          // A mocked wait's event fails Inngest's own validation in the test
          // engine, so the wait is answered here: at its timeout.
          ...(options.attemptFails
            ? {
                // The attempt's run failed for good: its onFailure ended the
                // row as ours, and Inngest rejects the invoke with a StepError.
                invoke: vi.fn(async () => {
                  await runtime.db
                    .updateTable('brand_attempts')
                    .set({
                      ended_at: new Date('2026-11-20T12:08:00Z'),
                      failure_cause: "The attempt's function failed.",
                    })
                    .where('org_id', '=', scope.orgId)
                    .where('workspace_id', '=', scope.workspaceId)
                    .where('kind', '=', 'getting_in')
                    .where('ended_at', 'is', null)
                    .execute();
                  throw new StepError('attempt-0', {
                    name: 'AttemptModelNotSetError',
                    message: "The attempt's model route needs a key.",
                  });
                }),
              }
            : {
                // Records what the attempt is asked with, then lets the
                // mocked step answer.
                invoke: vi.fn(
                  (id: string, opts: Parameters<typeof ctx.step.invoke>[1]) => {
                    calls.invokeData.push(opts.data);
                    return ctx.step.invoke(id, opts);
                  },
                ) as unknown as typeof ctx.step.invoke,
              }),
          waitForEvent: vi.fn(async (_id: string, waited: { if: string }) => {
            calls.waits.push(waited.if);
            await refuseReads('open');
            return null;
          }) as unknown as typeof ctx.step.waitForEvent,
        },
      }),
    });
  if (options.creatorIsOurAgent)
    await runtime.db
      .updateTable('users')
      .set({ email: inbox.addressOf(scope.workspaceId) })
      .where('id', '=', graph.user.id)
      .execute();
  const run = () =>
    engine().execute({
      events: [
        {
          name: 'brand-vault/getting-in.requested',
          data: {
            schemaVersion: 1,
            ...scope,
            reason: options.reason ?? 'website_saved',
            canSignUp: options.canSignUp ?? true,
          },
        },
      ],
    });
  return { scope, calls, run, holder, inbox, db: runtime.db };
}

describe('brand-vault-getting-in', () => {
  // 2026-11-30: a weekly refresh signed up wherever no login was held.
  // Fails if someone drops canSignUp from the function's open.
  it('opens nothing where no login is held and it may not make an account', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened'], {
        reason: 'discovery',
        canSignUp: false,
      });
      await h.run();
      expect(h.calls.opens).toEqual([]);
      expect(h.calls.invokes).toEqual([]);
    });
  });

  // The loop of 2026-11-30: our agent's account on Agentrail made an
  // organization whose workspace's getting in signed up again, 56 times in
  // an hour. Fails if someone removes the own-agent guard.
  it('never makes an account for an organization our agent account made', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened'], { creatorIsOurAgent: true });
      await h.run();
      expect(h.calls.opens).toEqual([]);
    });
  });

  // Fails if someone skips the mail delete, or deletes from another address
  // or window than the attempt read, or drops the reason from the invoke.
  it('signs up once at website entry and deletes the mail the attempt used', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened']);
      const { result } = await h.run();
      expect(h.calls.opens).toEqual([
        { surface: 'website', role: 'signUpAgent' },
      ]);
      expect(h.calls.invokes).toHaveLength(1);
      // The attempt's task reads why getting in ran (an invitation is read
      // from the mail): fails if someone drops the reason from the invoke.
      expect(h.calls.invokeData.at(-1)).toMatchObject({
        gettingIn: { reason: 'website_saved', canSignUp: true },
      });
      expect(h.calls.deletes).toEqual([
        {
          address: h.inbox.addressOf(h.scope.workspaceId),
          since: new Date('2026-11-20T11:59:00Z'),
        },
      ]);
      expect(result).toEqual({
        state: 'signed_in',
        attemptIds: h.calls.invokes,
        surfaces: [],
      });
    });
  });

  // A retried create request. Fails if someone opens a second sandbox for
  // website entry once the workspace has a getting-in row.
  it('opens nothing for a second website entry', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened']);
      await h.run();
      await h.run();
      expect(h.calls.opens).toHaveLength(1);
    });
  });

  // Fails if someone gives up on a held row, or opens without looking at the
  // rows again after it ended.
  it('waits for the row that holds it, then looks again and opens', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['held', 'opened']);
      await h.run();
      // The engine replays the handler around each new step, and the wait is
      // answered outside it, so it is seen once per replay.
      expect([...new Set(h.calls.waits)]).toEqual([
        `async.data.attemptId == '${h.holder.id}'`,
      ]);
      expect(h.calls.opens).toHaveLength(2);
      expect(h.calls.invokes).toHaveLength(1);
    });
  });

  // Fails if someone lets getting in skip silently where no AgentMail key is
  // set: every run must fail by name, and open nothing.
  it('fails by name and opens nothing when no inbox is set', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened'], { noInbox: true });
      const { error } = await h.run();
      expect(
        String((error as { message?: string } | undefined)?.message),
      ).toContain('AGENTMAIL_API_KEY');
      // Fails if someone throws Inngest's own class again: Sentry would
      // title it "NonRetriableError".
      expect(error).toMatchObject({ name: 'GettingInInboxUnavailableError' });
      expect(h.calls.opens).toEqual([]);
    });
  });

  // Fails if someone reads the rows in one of these steps without the
  // database translator: PostgreSQL's own error, which can carry the
  // values, would reach Sentry.
  it.each(['open', 'delete-mail', 'ended'] as const)(
    'translates a refused read of the rows in the %s step',
    async (step) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const h = await setUp(
          runtime,
          step === 'open' ? ['held', 'opened'] : ['opened'],
          { refuseReadIn: step },
        );
        const { error } = await h.run();
        expect(error).toMatchObject({ name: 'DatabaseQueryError' });
      });
    },
  );

  // S4. Fails if someone lets a failed attempt's run end getting in: its
  // mail would stay in the inbox and the remaining targets would not run.
  it('still deletes the mail when the invoked attempt fails', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const h = await setUp(runtime, ['opened'], { attemptFails: true });
      const { result, error } = await h.run();
      expect(error).toBeUndefined();
      expect(h.calls.deletes.length).toBeGreaterThan(0);
      // Ended as ours: nothing tries again by itself.
      expect(result).toMatchObject({ state: 'could_not_check' });
    });
  });
});
