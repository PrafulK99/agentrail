import {
  SAVED_SIGN_IN_STALE,
  type StoredBrowserState,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import type {
  GettingInRequestedEvent,
  SnapshotReader,
} from '../../src/modules/brand-vaults/index.js';
import { encryptToken } from '../../src/modules/integrations/token-cipher.js';
import {
  insertCredential,
  takeCredentialId,
} from '../../src/modules/simulation-credentials/repository.js';
import { TEST_KEY_UNUSABLE } from '../../src/modules/simulations/assignment-building.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import { buildWorkflowContent } from '../../src/modules/workflows/workflow-content.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  insertWorkflowVersion,
  reportedRecord,
} from '../support/simulation-builders.js';

/**
 * Runs start signed in (runtime-and-capture LLD A-D1 to A-D7), over a real
 * database: Mailer's web app `mailer.test`, where getting in signed up with
 * our address and saved the signed-in state. Getting in itself is replaced
 * by rows holding a login and a state, and by a publisher that records each
 * `getting-in.requested`.
 */

const CLAIMED_AT = new Date('2026-11-20T10:00:00.000Z');
const TEST_CREDENTIAL_KEY = Buffer.alloc(32, 7);

/** Mailer's dashboard as a web app surface (synthetic: no capture holds it). */
const MAILER_APP = { kind: 'web_app', key: 'mailer.test' } as const;

/**
 * A saved state in the shape getting in saves. The values are made up; the
 * session cookie is long enough to be replaced in the record, the
 * preference cookie is not.
 */
const STATE: StoredBrowserState = {
  signedInUrl: 'https://mailer.test/emails',
  cookies: [
    {
      name: 'mailer_session',
      value: 'rs_sess_4Fq9Lw2Zx7Kp1Vb8Nt3M',
      domain: '.mailer.test',
      path: '/',
      expires: 1_795_000_000,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    },
    {
      name: 'theme',
      value: 'dark',
      domain: 'mailer.test',
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
    },
    {
      name: 'consent',
      value: '',
      domain: 'mailer.test',
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
    },
  ],
  origins: [
    {
      origin: 'https://mailer.test',
      localStorage: [
        { name: 'team', value: 'team_8Hq2LmVwXc4RtYb' },
        { name: 'sidebar', value: 'open' },
      ],
    },
  ],
  savedAt: '2026-11-19T22:00:00.000Z',
};

const OUR_LOGIN = 'agentrail-dev+ws_mailer@agentmail.to';

/**
 * Mailer's snapshot with its web app (`mailer.test`, or the dashboard at
 * `app.mailer.test`), and the key variable its API takes.
 */
function snapshotsWith(webApp: {
  readonly kind: 'web_app';
  readonly key: string;
}): SnapshotReader {
  return {
    currentVersionId: () => Promise.resolve(undefined),
    readVaultSnapshot: (_scope, versionId) =>
      Promise.resolve(
        mailerSnapshot(
          [
            ...mailerFacts(),
            vaultFact(
              vaultFactId(0x60),
              webApp,
              'belongs_to',
              {},
              MAILER.product,
            ),
            vaultFact(vaultFactId(0x61), webApp, 'host', {
              host: webApp.key,
            }),
            vaultFact(
              vaultFactId(0x62),
              MAILER.sdk,
              'key_variable',
              { name: 'MAILER_API_KEY' },
              MAILER.api,
            ),
          ],
          [{ id: '0194a1d8-2b3c-7d4e-8f50-000000000201', ...webApp }],
          versionId,
        ),
      ),
  };
}
const snapshots = snapshotsWith(MAILER_APP);

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

/** A queued run of "Send an email" from a test account, browser on. */
async function signedInRun(
  executor: DatabaseExecutor,
  graph: Graph,
  input: {
    readonly keyed?: boolean;
    readonly productStart?: 'test_account' | 'sign_up';
  } = {},
) {
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const { content } = buildWorkflowContent(mailerSnapshot(), {
    title: 'Send an email',
    steps: [{ title: 'Send the email', facts: [MAILER_FACT.sendApi] }],
    results: [
      {
        title: 'An email was accepted',
        confirmsStep: 1,
        confirmedBy: MAILER_FACT.sendApi,
        readBack: null,
        repoFile: null,
      },
    ],
    seeds: [],
    starter: 'nextjs',
    personFirst: [],
    overlayFiles: [],
  });
  const links = await insertWorkflowVersion(executor, { ...scope, content });
  await executor
    .updateTable('workflow_versions')
    .set({
      product_start: input.productStart ?? 'test_account',
      browser_setup: 'playwright_mcp',
    })
    .where('id', '=', links.workflowVersionId)
    .execute();
  const { run } = await insertQueuedRun(executor, {
    ...scope,
    createdBy: graph.user.id,
  });
  await executor
    .updateTable('simulation_runs')
    .set({
      // A gate's known-good run: the kind the run table lets link to a
      // workflow version without a scenario.
      run_kind: 'gate',
      gate_run: 'known_good',
      product_key: MAILER.product.key,
      workflow_version_id: links.workflowVersionId,
      brand_vault_version_id: links.brandVaultVersionId,
      ...(input.keyed ? { key_placement: 'proxy_swap' as const } : {}),
    })
    .where('id', '=', run.id)
    .execute();
  return run;
}

/** A brand discovery attempt that saved what `saved` lists. */
async function attemptThatSaved(
  executor: DatabaseExecutor,
  graph: Graph,
  saved: readonly unknown[],
) {
  const attempt = await executor
    .insertInto('brand_attempts')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      kind: 'getting_in',
      model: 'claude-sonnet-5-5',
      started_at: new Date('2026-11-19T21:50:00.000Z'),
      ended_at: new Date('2026-11-19T22:00:00.000Z'),
      result: 'done',
      report: JSON.stringify({ saved }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return attempt.id;
}

async function surface(
  executor: DatabaseExecutor,
  graph: Graph,
  entity: {
    readonly kind: 'web_app' | 'sign_up' | 'api' | 'product';
    readonly key: string;
  },
) {
  const row = await executor
    .insertInto('brand_entities')
    .values({
      org_id: graph.organization.id,
      workspace_id: graph.workspace.id,
      ...entity,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/**
 * A web app login, Mailer's unless named: ours (made by an attempt) or a
 * person's. Its web app belongs to the product named, in the vault's live
 * facts, as research writes it.
 */
async function storeLogin(
  executor: DatabaseExecutor,
  graph: Graph,
  input: {
    readonly ours: boolean;
    readonly state?: StoredBrowserState;
    readonly at?: Date;
    readonly webApp?: { readonly key: string; readonly product: string };
    /** The surface kind the login is on; a web app unless named. */
    readonly on?: 'web_app' | 'sign_up';
  },
) {
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const webApp = input.webApp ?? {
    key: MAILER_APP.key,
    product: MAILER.product.key,
  };
  const surfaceEntityId = await surface(executor, graph, {
    kind: input.on ?? 'web_app',
    key: webApp.key,
  });
  const product = await surface(executor, graph, {
    kind: 'product',
    key: webApp.product,
  });
  await executor
    .insertInto('brand_facts')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      entity_id: surfaceEntityId,
      attribute: 'belongs_to',
      value: JSON.stringify({}),
      value_entity_id: product,
      status: 'live',
      status_changed_at: new Date('2026-11-19T21:00:00.000Z'),
    })
    .execute();
  const id = await takeCredentialId(executor);
  await insertCredential(executor, {
    ...scope,
    id,
    surfaceEntityId,
    values: {
      kind: 'login',
      secret: encryptToken('a-made-up-password-9', TEST_CREDENTIAL_KEY, id),
      login: input.ours ? OUR_LOGIN : 'priya@mailer.test',
      signInUrl: 'https://mailer.test/login',
    },
    maker: input.ours
      ? {
          madeInAttemptId: await attemptThatSaved(executor, graph, [
            { surfaceEntityId, kind: 'login', howSupplied: null },
          ]),
        }
      : { createdBy: graph.user.id },
    now: input.at ?? new Date('2026-11-19T22:00:00.000Z'),
  });
  if (input.state) await saveState(executor, id, input.state, input.at ?? null);
  return { id, surfaceEntityId };
}

/** Writes a state as getting in's save does; `at` moves `updated_at`. */
async function saveState(
  executor: DatabaseExecutor,
  id: string,
  state: StoredBrowserState,
  at: Date | null,
) {
  await executor
    .updateTable('simulation_test_credentials')
    .set({
      browser_state: encryptToken(
        JSON.stringify(state),
        TEST_CREDENTIAL_KEY,
        id,
      ),
      ...(at === null ? {} : { updated_at: at }),
    })
    .where('id', '=', id)
    .execute();
}

function serviceFor(
  database: DatabaseRuntime['db'],
  now: () => Date,
  /** Undefined builds the service with no getting-in publisher. */
  sent: GettingInRequestedEvent[] | undefined,
  reader: SnapshotReader = snapshots,
) {
  const reported: Error[] = [];
  const service = createSimulationExecutionService({
    judging: { request: () => Promise.resolve() },
    ...(sent === undefined
      ? {}
      : {
          gettingIn: {
            publish: (event: GettingInRequestedEvent) => {
              sent.push(event);
              return Promise.resolve();
            },
          },
        }),
    snapshots: reader,
    testCredentialKey: TEST_CREDENTIAL_KEY,
    reportFailure: (error) => reported.push(error),
    database,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
    gatewayBaseUrl: 'http://gateway.test:3002',
    now,
  });
  return { service, reported };
}

function staleReport(executionId: string) {
  return {
    runnerId: 'runner-a/boot-1',
    executionId,
    ending: 'could_not_start' as const,
    endingCause: SAVED_SIGN_IN_STALE,
    endedAt: '2026-11-20T10:00:20.000Z',
    stages: [],
    artifacts: [],
    ...reportedRecord,
  };
}

async function startedSignedIn(
  database: DatabaseRuntime['db'],
  executionId: string,
) {
  const row = await database
    .selectFrom('simulation_executions')
    .select('started_signed_in')
    .where('id', '=', executionId)
    .executeTakeFirstOrThrow();
  return row.started_signed_in;
}

describe('how a run on a test account gets in', () => {
  // Fails if someone hands the saved state and the password both, drops the
  // state, puts a short or empty value on the record's replace list (it
  // would rewrite unrelated text in every file, or fail the assignment's
  // contract), or forgets the execution's "started signed in".
  it("starts Mailer's run from the state getting in saved, never by its password", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, { ours: true, state: STATE });

      const { service, reported } = serviceFor(db, () => CLAIMED_AT, []);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      if (!assignment) throw new Error('expected a claim');
      expect(assignment.proxy.signIn).toBeUndefined();
      expect(assignment.proxy.browserState).toEqual({
        login: OUR_LOGIN,
        signedInUrl: STATE.signedInUrl,
        cookies: STATE.cookies,
        origins: STATE.origins,
      });
      expect(assignment.secretValues).toEqual(
        expect.arrayContaining([
          'rs_sess_4Fq9Lw2Zx7Kp1Vb8Nt3M',
          'team_8Hq2LmVwXc4RtYb',
        ]),
      );
      expect(assignment.secretValues).not.toContain('dark');
      expect(assignment.secretValues).not.toContain('open');
      expect(assignment.secretValues).not.toContain('');
      expect(assignment.secretValues).not.toContain('a-made-up-password-9');
      expect(await startedSignedIn(db, assignment.executionId)).toBe(true);
    });
  }, 120_000);

  // Getting in signs one account in per site: our sign-up saved the login
  // and its state on `sign_up:mailer.test`, and research found the dashboard
  // at `app.mailer.test`, which holds no login of its own. Fails if someone
  // reads the web apps' own logins only: the run would start signed out
  // while an attempt on the same dashboard is signed in.
  it("starts a dashboard's run from the login on its site", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, {
        ours: true,
        state: STATE,
        on: 'sign_up',
      });

      const { service, reported } = serviceFor(
        db,
        () => CLAIMED_AT,
        [],
        snapshotsWith({ kind: 'web_app', key: 'app.mailer.test' }),
      );
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      if (!assignment) throw new Error('expected a claim');
      expect(assignment.proxy.browserState?.login).toBe(OUR_LOGIN);
      expect(await startedSignedIn(db, assignment.executionId)).toBe(true);
    });
  }, 120_000);

  // Fails if someone makes a person's login wait for a state getting in has
  // not saved yet: a newly shared login would hold every run.
  it("signs in to a person's login with no state the one-page way", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, { ours: false });

      const { service } = serviceFor(db, () => CLAIMED_AT, []);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      expect(assignment.proxy.browserState).toBeUndefined();
      expect(assignment.proxy.signIn).toEqual({
        url: 'https://mailer.test/login',
        login: 'priya@mailer.test',
        password: 'a-made-up-password-9',
      });
      expect(await startedSignedIn(db, assignment.executionId)).toBe(true);
    });
  }, 120_000);

  // A person shared their Mailer login on `sign_up:mailer.test`, and the
  // dashboard is at `app.mailer.test`. Fails if someone skips every site's
  // login with no state, a person's too: the run would start not signed in
  // though the person's password signs it in the one-page way.
  it("signs a dashboard in with a person's login on its site, with no state", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, { ours: false, on: 'sign_up' });

      const { service } = serviceFor(
        db,
        () => CLAIMED_AT,
        [],
        snapshotsWith({ kind: 'web_app', key: 'app.mailer.test' }),
      );
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      expect(assignment.proxy.signIn?.login).toBe('priya@mailer.test');
    });
  }, 120_000);

  // Fails if someone brings back the build failure "it signs in to a web app
  // the product does not have" for a product with no web login: every
  // test-account workflow would fail once the browser is on by default.
  it('starts a run whose product holds no web login not signed in', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);

      const { service, reported } = serviceFor(db, () => CLAIMED_AT, []);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      if (!assignment) throw new Error('expected a claim');
      expect(assignment.browserSetup).toBe('playwright_mcp');
      expect(assignment.proxy.signIn).toBeUndefined();
      expect(assignment.proxy.browserState).toBeUndefined();
      expect(await startedSignedIn(db, assignment.executionId)).toBe(false);
    });
  }, 120_000);

  // Fails if someone drops the claim's wait: a run would be handed out to
  // sign in with our password, which getting in alone does, or fail.
  it('holds a run while our login has no state, and hands it out once one is saved', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      const login = await storeLogin(db, graph, { ours: true });

      const { service } = serviceFor(db, () => CLAIMED_AT, []);
      expect(
        await service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
      ).toEqual([]);

      await saveState(db, login.id, STATE, CLAIMED_AT);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(assignment?.proxy.browserState?.login).toBe(OUR_LOGIN);
    });
  }, 120_000);

  // 2026-11-30: every sign-up run made a new account on the product (88 on
  // one product in a month). Fails if someone sends a sign-up run out without
  // getting in's login again, or stops it waiting while that login renews.
  it('holds a sign-up run while our login has no state, then starts it signed in', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph, { productStart: 'sign_up' });
      const login = await storeLogin(db, graph, { ours: true });

      const { service } = serviceFor(db, () => CLAIMED_AT, []);
      expect(
        await service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
      ).toEqual([]);

      await saveState(db, login.id, STATE, CLAIMED_AT);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(assignment?.proxy.browserState?.login).toBe(OUR_LOGIN);
      expect(
        assignment && (await startedSignedIn(db, assignment.executionId)),
      ).toBe(true);
    });
  }, 120_000);

  // Fails if someone widens the wait to the whole workspace again: a login
  // of ours another product's getting in left with no state (a second
  // factor, a refusal) would hold every product's runs until it is renewed.
  // On Mailer's own site the login is its one account, and with no state
  // the run starts not signed in rather than failing its build.
  it("does not hold Mailer's run for another product's login with no state", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, {
        ours: true,
        webApp: { key: 'broadcasts.mailer.test', product: 'mailer-broadcasts' },
      });

      const { service } = serviceFor(db, () => CLAIMED_AT, []);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      // Handed out; the login on Mailer's site is ours with no state, so it
      // starts not signed in.
      if (!assignment) throw new Error('expected the run to be claimed');
      expect(assignment.proxy.browserState).toBeUndefined();
      expect(assignment.proxy.signIn).toBeUndefined();
    });
  }, 120_000);

  // Fails if someone reads only a workflow version's browser: a scenario
  // with no workflow (a topic's, a head-to-head's) would run with no
  // browser, though its toggle is on.
  it("gives a run with no workflow its scenario's browser", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const scope = {
        org_id: graph.organization.id,
        workspace_id: graph.workspace.id,
      };
      const topic = await db
        .insertInto('topics')
        .values({
          ...scope,
          name: 'Transactional email',
          created_by: graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const scenario = await db
        .insertInto('scenarios')
        .values({
          ...scope,
          topic_id: topic.id,
          product_key: MAILER.product.key,
          kind: 'not_named',
          browser_setup: 'playwright_mcp',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const ask = await db
        .insertInto('scenario_versions')
        .values({
          ...scope,
          scenario_id: scenario.id,
          version: 1,
          ask_text: 'Send a welcome email to new sign-ups from my Next.js app.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const vault = await db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      const { run } = await insertQueuedRun(db, {
        orgId: scope.org_id,
        workspaceId: scope.workspace_id,
        createdBy: graph.user.id,
      });
      await db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'scenario',
          scenario_kind: 'not_named',
          scenario_version_id: ask.id,
          product_key: MAILER.product.key,
          brand_vault_version_id: vault.id,
        })
        .where('id', '=', run.id)
        .execute();

      const { service, reported } = serviceFor(db, () => CLAIMED_AT, []);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      expect(assignment?.browserSetup).toBe('playwright_mcp');
    });
  }, 120_000);
});

describe('a run that finds its saved sign-in stale', () => {
  // Fails if someone clears or retries a sign-in that was saved just before the claim.
  it('ends on stale recently saved state without clearing it or requesting renewal', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const run = await signedInRun(db, graph);
      const login = await storeLogin(db, graph, {
        ours: true,
        state: STATE,
        at: new Date('2026-11-20T09:57:00.000Z'),
      });
      const sent: GettingInRequestedEvent[] = [];
      const { service } = serviceFor(db, () => CLAIMED_AT, sent);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      expect(await service.report(staleReport(assignment.executionId))).toEqual(
        { kind: 'recorded' },
      );

      const credential = await db
        .selectFrom('simulation_test_credentials')
        .select('browser_state')
        .where('id', '=', login.id)
        .executeTakeFirstOrThrow();
      expect(credential.browser_state).not.toBeNull();
      expect(sent).toEqual([]);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select(['state', 'ending', 'ending_cause'])
          .where('id', '=', run.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        state: 'ended',
        ending: 'could_not_start',
        ending_cause: SAVED_SIGN_IN_STALE,
      });
    });
  }, 120_000);

  // Fails if someone stops an older state from renewing or omits the stored stale attempt from disposition.
  it('requeues an older stale sign-in and preserves all three normal attempts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const run = await signedInRun(db, graph);
      const login = await storeLogin(db, graph, {
        ours: true,
        state: STATE,
        at: new Date('2026-11-20T09:55:00.000Z'),
      });
      const sent: GettingInRequestedEvent[] = [];
      let now = CLAIMED_AT;
      const { service } = serviceFor(db, () => now, sent);
      const runner = { runnerId: 'runner-a/boot-1', capacity: 1 };
      const [assignment] = await service.claim(runner);
      if (!assignment) throw new Error('expected a claim');
      const stale = staleReport(assignment.executionId);
      now = new Date(stale.endedAt);
      expect(await service.report(stale)).toEqual({ kind: 'recorded' });
      const readRun = () =>
        db
          .selectFrom('simulation_runs')
          .select(['state', 'ending', 'ending_cause'])
          .where('id', '=', run.id)
          .executeTakeFirstOrThrow();
      expect(await readRun()).toMatchObject({ state: 'queued' });
      expect(sent.map(({ data }) => data.reason)).toEqual(['state_stale']);
      await saveState(
        db,
        login.id,
        { ...STATE, savedAt: now.toISOString() },
        now,
      );

      const endingCause = 'repository clone failed';
      for (const expected of ['queued', 'queued', 'ended']) {
        // Each claim requires the preceding report to have requeued the run.
        const [retry] = await service.claim(runner);
        if (!retry) throw new Error('expected a retry');
        now = new Date(now.getTime() + 20_000);
        expect(
          await service.report({
            ...staleReport(retry.executionId),
            endingCause,
            endedAt: now.toISOString(),
          }),
        ).toEqual({ kind: 'recorded' });
        expect(await readRun()).toMatchObject({ state: expected });
      }
      expect(await readRun()).toMatchObject({
        ending: 'could_not_start',
        ending_cause: endingCause,
      });
    });
  }, 120_000);

  // Fails if someone clears outside the ending's transaction (the requeued
  // run would be claimed again on the stale state), moves `updated_at` on
  // the clear (getting in's save under way would read it as the login
  // replaced), or sends a renewal per run instead of per state.
  it('clears the state once, asks for one renewal, and holds the requeued runs', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await signedInRun(db, graph);
      const login = await storeLogin(db, graph, { ours: true, state: STATE });
      const before = await db
        .selectFrom('simulation_test_credentials')
        .select('updated_at')
        .where('id', '=', login.id)
        .executeTakeFirstOrThrow();

      const sent: GettingInRequestedEvent[] = [];
      const { service, reported } = serviceFor(db, () => CLAIMED_AT, sent);
      const claimed = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 2,
      });
      expect(claimed).toHaveLength(2);
      for (const assignment of claimed) {
        // One after another: the second finds the state already gone.
        expect(
          await service.report(staleReport(assignment.executionId)),
        ).toEqual({ kind: 'recorded' });
      }
      expect(reported).toEqual([]);

      const after = await db
        .selectFrom('simulation_test_credentials')
        .select(['browser_state', 'updated_at'])
        .where('id', '=', login.id)
        .executeTakeFirstOrThrow();
      expect(after.browser_state).toBeNull();
      expect(after.updated_at).toEqual(before.updated_at);
      expect(sent).toEqual([
        {
          name: 'brand-vault/getting-in.requested',
          data: {
            schemaVersion: 1,
            orgId: graph.organization.id,
            workspaceId: graph.workspace.id,
            reason: 'state_stale',
            canSignUp: false,
            surfaceEntityId: login.surfaceEntityId,
          },
        },
      ]);
      // Both runs are queued for another attempt, and held there: not
      // handed to a runner, their budget not started.
      expect(
        await service.claim({ runnerId: 'runner-a/boot-1', capacity: 2 }),
      ).toEqual([]);
      expect(
        await db.selectFrom('simulation_runs').select('state').execute(),
      ).toEqual([{ state: 'queued' }, { state: 'queued' }]);
    });
  }, 120_000);

  // Fails if someone puts the publisher's wiring check back inside the
  // send's catch: a service built without the publisher would then report
  // a renewal that failed to send, and nothing would say it was never wired.
  it('throws, not reports a failed renewal, when the service has no getting-in publisher', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      await storeLogin(db, graph, { ours: true, state: STATE });

      const { service, reported } = serviceFor(db, () => CLAIMED_AT, undefined);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');

      await expect(
        service.report(staleReport(assignment.executionId)),
      ).rejects.toMatchObject({ name: 'InvariantViolationError' });
      expect(reported).toEqual([]);
    });
  }, 120_000);

  // The dashboard at `app.mailer.test` signs in with the login on
  // `sign_up:mailer.test`. Fails if someone looks for the stale state on the
  // web apps' own logins only (the state would stay, and no renewal would be
  // asked for the surface that holds it), or hands the cleared login to the
  // requeued run (its build would fail on every claim).
  it("clears a dashboard's stale state on the login on its site", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      const login = await storeLogin(db, graph, {
        ours: true,
        state: STATE,
        on: 'sign_up',
      });

      const sent: GettingInRequestedEvent[] = [];
      const { service, reported } = serviceFor(
        db,
        () => CLAIMED_AT,
        sent,
        snapshotsWith({ kind: 'web_app', key: 'app.mailer.test' }),
      );
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      expect(await service.report(staleReport(assignment.executionId))).toEqual(
        { kind: 'recorded' },
      );
      expect(reported).toEqual([]);
      const after = await db
        .selectFrom('simulation_test_credentials')
        .select('browser_state')
        .where('id', '=', login.id)
        .executeTakeFirstOrThrow();
      expect(after.browser_state).toBeNull();
      expect(sent.map(({ data }) => data.surfaceEntityId)).toEqual([
        login.surfaceEntityId,
      ]);
      // While getting in renews it, the requeued run starts not signed in;
      // it never fails its build on our login with no state.
      const [again] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      if (!again) throw new Error('expected the requeued run to be claimed');
      expect(again.proxy.browserState).toBeUndefined();
    });
  }, 120_000);

  // Two keyed runs on the dashboard at `app.mailer.test`, signed in from our
  // login on `sign_up:mailer.test`, whose sign-in also made the API token.
  // Fails if someone lets the second stale report, finding the site's login
  // already cleared, fall through to the token's renewal: a second getting
  // in for the same login, a paid attempt and another sign-in on the site.
  it("asks once for a dashboard's site login when two runs find it stale", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph, { keyed: true });
      await signedInRun(db, graph, { keyed: true });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const login = await storeLogin(db, graph, {
        ours: true,
        state: STATE,
        on: 'sign_up',
      });
      const api = await surface(db, graph, MAILER.api);
      const madeInAttemptId = await attemptThatSaved(db, graph, [
        {
          surfaceEntityId: login.surfaceEntityId,
          kind: 'login',
          howSupplied: null,
        },
        {
          surfaceEntityId: api,
          kind: 'api_key',
          howSupplied: {
            as: 'header',
            name: 'authorization',
            scheme: 'Bearer',
            hosts: ['api.mailer.test'],
            signInToken: true,
            check: { method: 'GET', url: 'https://api.mailer.test/domains' },
          },
        },
      ]);
      const id = await takeCredentialId(db);
      await insertCredential(db, {
        ...scope,
        id,
        surfaceEntityId: api,
        values: {
          kind: 'api_key',
          secret: encryptToken(
            'eyJhbGciOiJIUzI1NiJ9.made-up.signature-0456',
            TEST_CREDENTIAL_KEY,
            id,
          ),
          login: null,
          signInUrl: null,
        },
        maker: { madeInAttemptId },
        now: new Date('2026-11-19T22:00:00.000Z'),
      });

      const sent: GettingInRequestedEvent[] = [];
      const { service, reported } = serviceFor(
        db,
        () => CLAIMED_AT,
        sent,
        snapshotsWith({ kind: 'web_app', key: 'app.mailer.test' }),
      );
      const claimed = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 2,
      });
      expect(claimed).toHaveLength(2);
      for (const assignment of claimed)
        await service.report(staleReport(assignment.executionId));
      expect(reported).toEqual([]);
      expect(sent.map(({ data }) => data.surfaceEntityId)).toEqual([
        login.surfaceEntityId,
      ]);
    });
  }, 120_000);

  // An account made through the product's API never has a state: our login
  // on `sign_up:mailer.test` holds none, and the API token its sign-in made is
  // how a keyed run on the dashboard gets in. Fails if someone takes a site's
  // login of ours with no state for one another run already cleared: the
  // stale token would never be renewed.
  it('renews a stale token whose site login never had a state', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph, { keyed: true });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const login = await storeLogin(db, graph, { ours: true, on: 'sign_up' });
      const api = await surface(db, graph, MAILER.api);
      const madeInAttemptId = await attemptThatSaved(db, graph, [
        {
          surfaceEntityId: login.surfaceEntityId,
          kind: 'login',
          howSupplied: null,
        },
        {
          surfaceEntityId: api,
          kind: 'api_key',
          howSupplied: {
            as: 'header',
            name: 'authorization',
            scheme: 'Bearer',
            hosts: ['api.mailer.test'],
            signInToken: true,
            check: { method: 'GET', url: 'https://api.mailer.test/domains' },
          },
        },
      ]);
      const id = await takeCredentialId(db);
      await insertCredential(db, {
        ...scope,
        id,
        surfaceEntityId: api,
        values: {
          kind: 'api_key',
          secret: encryptToken(
            'eyJhbGciOiJIUzI1NiJ9.made-up.signature-0789',
            TEST_CREDENTIAL_KEY,
            id,
          ),
          login: null,
          signInUrl: null,
        },
        maker: { madeInAttemptId },
        now: new Date('2026-11-19T22:00:00.000Z'),
      });

      const sent: GettingInRequestedEvent[] = [];
      const { service, reported } = serviceFor(
        db,
        () => CLAIMED_AT,
        sent,
        snapshotsWith({ kind: 'web_app', key: 'app.mailer.test' }),
      );
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      await service.report(staleReport(assignment.executionId));
      expect(reported).toEqual([]);
      expect(sent.map(({ data }) => data.surfaceEntityId)).toEqual([
        login.surfaceEntityId,
      ]);
    });
  }, 120_000);

  // Fails if someone clears whatever state the login holds at the ending: a
  // state getting in renewed while the run was failing would be thrown away.
  it('leaves a state saved after the run was claimed alone', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph);
      const login = await storeLogin(db, graph, { ours: true, state: STATE });

      const sent: GettingInRequestedEvent[] = [];
      const { service } = serviceFor(db, () => CLAIMED_AT, sent);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      if (!assignment) throw new Error('expected a claim');
      await saveState(
        db,
        login.id,
        { ...STATE, savedAt: '2026-11-20T10:00:10.000Z' },
        new Date('2026-11-20T10:00:10.000Z'),
      );

      await service.report(staleReport(assignment.executionId));
      const after = await db
        .selectFrom('simulation_test_credentials')
        .select('browser_state')
        .where('id', '=', login.id)
        .executeTakeFirstOrThrow();
      expect(after.browser_state).not.toBeNull();
      expect(sent).toEqual([]);
    });
  }, 120_000);
});

describe('a key that is a sign-in token', () => {
  // Fails if someone drops the check, sends it with the key itself instead
  // of the placeholder the proxy swaps, or renews the API surface (which
  // getting in never signs in to) instead of the login the token came from.
  it('is checked at setup, and a refused check renews its login once', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      await signedInRun(db, graph, { keyed: true });
      const scope = {
        orgId: graph.organization.id,
        workspaceId: graph.workspace.id,
      };
      const signUp = await surface(db, graph, {
        kind: 'web_app',
        key: 'mailer.test/signup',
      });
      const api = await surface(db, graph, MAILER.api);
      const madeInAttemptId = await attemptThatSaved(db, graph, [
        { surfaceEntityId: signUp, kind: 'emailed_code', howSupplied: null },
        {
          surfaceEntityId: api,
          kind: 'api_key',
          howSupplied: {
            as: 'header',
            name: 'authorization',
            scheme: 'Bearer',
            hosts: ['api.mailer.test'],
            signInToken: true,
            check: { method: 'GET', url: 'https://api.mailer.test/domains' },
          },
        },
      ]);
      const id = await takeCredentialId(db);
      // Synthetic: a token in the shape a sign-in returns.
      const token = 'eyJhbGciOiJIUzI1NiJ9.made-up.signature-0123';
      await insertCredential(db, {
        ...scope,
        id,
        surfaceEntityId: api,
        values: {
          kind: 'api_key',
          secret: encryptToken(token, TEST_CREDENTIAL_KEY, id),
          login: null,
          signInUrl: null,
        },
        maker: { madeInAttemptId },
        now: new Date('2026-11-19T22:00:00.000Z'),
      });

      const sent: GettingInRequestedEvent[] = [];
      const { service, reported } = serviceFor(db, () => CLAIMED_AT, sent);
      const [assignment] = await service.claim({
        runnerId: 'runner-a/boot-1',
        capacity: 1,
      });
      expect(reported).toEqual([]);
      if (!assignment) throw new Error('expected a claim');
      const placeholder = assignment.proxy.keySwap?.placeholder;
      expect(placeholder).toBeDefined();
      expect(assignment.proxy.tokenCheck).toEqual({
        method: 'GET',
        url: 'https://api.mailer.test/domains',
        headers: { authorization: `Bearer ${String(placeholder)}` },
      });

      await service.report(staleReport(assignment.executionId));
      expect(sent).toEqual([
        {
          name: 'brand-vault/getting-in.requested',
          data: {
            schemaVersion: 1,
            ...scope,
            reason: 'state_stale',
            canSignUp: false,
            surfaceEntityId: signUp,
          },
          id: `state-stale-${id}-${String(new Date('2026-11-19T22:00:00.000Z').getTime())}`,
        },
      ]);
    });
  }, 120_000);
});

describe('a keyed run whose API has no live test key', () => {
  // Fails if someone stores the build's internal reason, or our generic
  // sentence, for a run the customer can fix by adding a test key.
  it('ends could_not_start with the test key sentence', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const run = await signedInRun(db, graph, { keyed: true });

      const { service, reported } = serviceFor(db, () => CLAIMED_AT, []);
      expect(
        await service.claim({ runnerId: 'runner-a/boot-1', capacity: 1 }),
      ).toEqual([]);

      expect(reported).toMatchObject([
        {
          message:
            "Building a run's assignment failed: its API surface has no live test key",
        },
      ]);
      expect(
        await db
          .selectFrom('simulation_runs')
          .select(['ending', 'ending_cause'])
          .where('id', '=', run.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ ending: 'could_not_start', ending_cause: TEST_KEY_UNUSABLE });
    });
  }, 120_000);
});
