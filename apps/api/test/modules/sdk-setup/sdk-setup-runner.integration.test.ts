import type { SdkSetupRunnerReport } from '@agentrail/contracts';
import { type DatabaseRuntime, sql } from '@agentrail/db';
import {
  mintSimulationRunnerStamp,
  verifySimulationRunToken,
} from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../../src/app.js';
import {
  createSdkSetupRunner,
  SDK_SETUP_CAPS,
  type SdkSetupSwitch,
} from '../../../src/modules/sdk-setup/index.js';
import type { ApiConfig } from '../../../src/plugins/config.js';
import {
  type GithubRefusalReason,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
} from '../../../src/ports/integration-vendor.js';
import {
  type Correlation,
  currentCorrelation,
} from '../../../src/observability/correlation.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createExternalAuthStub } from '../../support/external-auth.js';
import {
  addPlanRepository,
  ensureSetupAgent,
  insertAttempt,
  readAttempt,
  recordedEvents,
  type SeededWorkspace,
  seedWorkspace,
} from './attempt-fixtures.js';
import {
  CLONE_TOKEN_PREFIX,
  fakeGithub,
  type FakeGithub,
  githubRepository,
} from './fake-github.js';

/**
 * The setup pool's claim, heartbeat and report against PostgreSQL, with
 * GitHub's port faked.
 */

const NOW = new Date('2026-11-29T12:00:00.000Z');
const ON: SdkSetupSwitch = { enabled: true, organizationIds: null };
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const RUNNER_SECRET = 'another-secret-long-enough-for-an-hmac-0123';
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

function runnerOf(
  runtime: DatabaseRuntime,
  github: FakeGithub,
  setup: SdkSetupSwitch = ON,
  /** Null: `API_PUBLIC_URL` unset. */
  collectorOrigin: string | null = 'https://api.example.com',
) {
  const recorded = recordedEvents();
  // Each failure with the ids it was reported under.
  const failures: { error: Error; correlation: Correlation | undefined }[] = [];
  const runner = createSdkSetupRunner({
    database: runtime.db,
    setup,
    github: github.setup,
    caps: SDK_SETUP_CAPS,
    instructionPackVersion: '0.5.1-test',
    collectorOrigin: collectorOrigin ?? undefined,
    events: recorded.events,
    runTokenSecret: RUN_TOKEN_SECRET,
    gatewayBaseUrl: 'http://gateway.test:3002',
    reportFailure: (error) =>
      failures.push({ error, correlation: currentCorrelation() }),
    now: () => NOW,
  });
  return { runner, sent: recorded.sent, failures };
}

/** A repository the fake installation holds, in the seeded plan. */
async function repositoryIn(
  runtime: DatabaseRuntime,
  github: FakeGithub,
  seeded: SeededWorkspace,
  githubRepositoryId: number,
  refuse?: GithubRefusalReason,
) {
  const fullName = `example-org/repository-${String(githubRepositoryId)}`;
  github.repositories.set(githubRepositoryId, {
    repository: githubRepository(githubRepositoryId, fullName),
    head: 'a'.repeat(40),
    files: {},
    ...(refuse === undefined ? {} : { refuse }),
  });
  return addPlanRepository(runtime.db, seeded, {
    githubRepositoryId,
    fullName,
  });
}

describe('the claim', () => {
  // Fails if someone takes the newest attempt first, hands the clone token
  // to the agent's environment, or mints the run token for another id.
  it('hands out the oldest queued attempt with a one-repository read token and a run token naming it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await ensureSetupAgent(runtime.db);
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db);
      const older = await repositoryIn(runtime, github, seeded, 3001);
      const newer = await repositoryIn(runtime, github, seeded, 3002);
      const first = await insertAttempt(runtime.db, seeded, older, {
        status: 'queued',
        createdAt: minutes(-10),
      });
      await insertAttempt(runtime.db, seeded, newer, {
        status: 'queued',
        createdAt: minutes(-5),
      });
      const { runner } = runnerOf(runtime, github);

      const { assignment } = await runner.claim({ runnerId: 'runner-a' });

      expect(assignment?.attemptId).toBe(first);
      expect(assignment?.clone.token).toBe(`${CLONE_TOKEN_PREFIX}3001`);
      expect(assignment?.clone.ref).toBe('main');
      expect(JSON.stringify(assignment?.environment)).not.toContain(
        CLONE_TOKEN_PREFIX,
      );
      const verified = verifySimulationRunToken({
        secret: RUN_TOKEN_SECRET,
        token: assignment?.environment.ANTHROPIC_API_KEY ?? '',
        now: NOW,
      });
      expect(verified).toMatchObject({
        kind: 'valid',
        claims: { executionId: first, provider: 'anthropic' },
      });
      expect(assignment).toMatchObject({
        instructionPackVersion: '0.5.1-test',
        image: `registry.example.com/agents/claude-code@sha256:${'d'.repeat(64)}`,
        timeBudgetSeconds: 900,
        recordPrefix: `setup-records/${first}/`,
        leaseExpiresAt: minutes(1.5).toISOString(),
        snapshot: { planRepositoryId: older, githubRepositoryId: '3001' },
      });
      expect(await readAttempt(runtime.db, first)).toMatchObject({
        status: 'running',
        runner_id: 'runner-a',
        lease_expires_at: minutes(1.5),
      });
      // And if someone builds the agent's instructions from another
      // snapshot, or points the SDKs at another collector than the API's.
      expect(assignment?.instructions).toContain(
        'one repository, example-org/repository-3001.',
      );
      expect(assignment?.instructions).toContain(
        "endpoint: 'https://api.example.com/ingest/otlp'",
      );
    });
  });

  // Fails if someone drops one of the claim's filters, so a runner takes an
  // attempt setup is not available to, of a connection that is not
  // connected, of a deleted workspace or a disabled organization, or a local
  // attempt nothing in the pool runs.
  it.each([
    ['setup is off', { setup: { enabled: false, organizationIds: null } }],
    [
      'its organization is outside the allowlist',
      {
        setup: {
          enabled: true,
          organizationIds: new Set(['01a1f000-0000-7000-8000-00000000dead']),
        },
      },
    ],
    ['its connection is paused', { connection: 'paused' as const }],
    ['its connection ended', { connection: 'disconnected' as const }],
    ['it is a local attempt', { mode: 'local' as const }],
    ['its organization is disabled', { organization: 'disabled' as const }],
    ['its workspace was deleted', { workspaceDeleted: true }],
  ])('claims nothing when %s', async (_, input) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await ensureSetupAgent(runtime.db);
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db, {
        ...('connection' in input ? { connection: input.connection } : {}),
      });
      const repository = await repositoryIn(runtime, github, seeded, 3001);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
        ...('mode' in input ? { mode: input.mode } : {}),
      });
      if ('organization' in input)
        await runtime.db
          .updateTable('organizations')
          .set({ status: input.organization })
          .where('id', '=', seeded.orgId)
          .execute();
      if ('workspaceDeleted' in input)
        await runtime.db
          .updateTable('workspaces')
          .set({ deleted_at: NOW, deleted_by: seeded.userId })
          .where('id', '=', seeded.workspaceId)
          .execute();
      const { runner } = runnerOf(
        runtime,
        github,
        'setup' in input ? input.setup : ON,
      );

      expect(await runner.claim({ runnerId: 'runner-a' })).toEqual({
        assignment: null,
      });
      expect((await readAttempt(runtime.db, attempt)).status).toBe('queued');
    });
  });

  // Fails if someone lets a sixth attempt of one workspace run, or lets a
  // full workspace's queue hide another workspace's work (HLD §11).
  it("leaves a sixth attempt queued while five of its workspace run, and takes another workspace's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await ensureSetupAgent(runtime.db);
      const github = fakeGithub();
      const full = await seedWorkspace(runtime.db);
      for (let index = 0; index < 5; index += 1) {
        const repository = await repositoryIn(
          runtime,
          github,
          full,
          4000 + index,
        );
        await insertAttempt(runtime.db, full, repository, {
          status: 'running',
          leaseExpiresAt: minutes(1),
        });
      }
      // More waiting than one claim reads, all older than the other
      // workspace's one.
      const waiting: string[] = [];
      for (let index = 0; index < 51; index += 1)
        waiting.push(
          await insertAttempt(
            runtime.db,
            full,
            await repositoryIn(runtime, github, full, 4100 + index),
            { status: 'queued', createdAt: minutes(-60 + index / 100) },
          ),
        );
      const [sixth = ''] = waiting;
      const other = await seedWorkspace(runtime.db);
      const elsewhere = await insertAttempt(
        runtime.db,
        other,
        await repositoryIn(runtime, github, other, 5000),
        { status: 'queued', createdAt: minutes(-1) },
      );
      const { runner } = runnerOf(runtime, github);

      const first = await runner.claim({ runnerId: 'runner-a' });
      const second = await runner.claim({ runnerId: 'runner-b' });

      expect(first.assignment?.attemptId).toBe(elsewhere);
      expect(second.assignment).toBeNull();
      expect((await readAttempt(runtime.db, sixth)).status).toBe('queued');
    });
  });

  // Fails if someone leaves an attempt running when GitHub will not mint
  // its clone token, or calls a removed app anything but the connection
  // ending (HLD §13; the adapter's refusal reasons).
  it.each([
    ['installation_gone', 'connection_ended'],
    ['installation_paused', 'github_refused'],
    ['permissions_missing', 'github_refused'],
    ['repository_gone', 'github_refused'],
    ['other', 'github_refused'],
  ] as const)(
    'ends an attempt whose clone token GitHub refuses (%s) %s',
    async (reason, failure) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await ensureSetupAgent(runtime.db);
        const github = fakeGithub();
        const seeded = await seedWorkspace(runtime.db);
        const repository = await repositoryIn(
          runtime,
          github,
          seeded,
          3001,
          reason,
        );
        const attempt = await insertAttempt(runtime.db, seeded, repository, {
          status: 'queued',
        });
        const { runner, sent, failures } = runnerOf(runtime, github);

        expect(await runner.claim({ runnerId: 'runner-a' })).toEqual({
          assignment: null,
        });
        expect(await readAttempt(runtime.db, attempt)).toMatchObject({
          status: 'failed',
          failure,
          runner_id: null,
          lease_expires_at: null,
        });
        expect(sent).toEqual([{ name: 'work.available' }]);
        // Reported under the attempt's tenant, which the claim names none of.
        expect(
          failures.map(({ error, correlation }) => ({
            name: error.name,
            attemptId: (error as { attemptId?: string }).attemptId,
            orgId: correlation?.orgId,
            workspaceId: correlation?.workspaceId,
          })),
        ).toEqual([
          {
            name: 'SdkSetupCloneTokenError',
            attemptId: attempt,
            orgId: seeded.orgId,
            workspaceId: seeded.workspaceId,
          },
        ]);
      });
    },
  );
});

describe('a claim without the API origin', () => {
  // Fails if someone checks for API_PUBLIC_URL only after an attempt is
  // taken: it would go running, a clone token would be minted, and the
  // attempt end as one that could not start, for a setting of ours (W6-N7).
  it('takes no attempt and mints no token', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await ensureSetupAgent(runtime.db);
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db);
      const repository = await repositoryIn(runtime, github, seeded, 3001);
      const attempt = await insertAttempt(runtime.db, seeded, repository, {
        status: 'queued',
      });
      const { runner } = runnerOf(runtime, github, ON, null);

      await expect(runner.claim({ runnerId: 'runner-a' })).rejects.toThrow(
        'API_PUBLIC_URL',
      );

      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'queued',
        runner_id: null,
      });
      expect(github.calls).not.toContain('mintCloneToken');
    });
  });
});

describe('a clone token GitHub does not give', () => {
  // Fails if someone leaves an attempt running when the mint for its clone
  // token fails, so the sweep later calls it `lease_expired`, a cause it
  // never had: GitHub not answering is a failed copy, and anything else is
  // an attempt that could not start (HLD §13).
  it.each([
    [
      'GitHub does not answer',
      new IntegrationReadUnavailableError(
        'github',
        'Minting a GitHub token failed: GitHub answered 502',
        { status: 502 },
      ),
      'clone_failed',
      'resolves',
    ],
    [
      'the mint fails some other way',
      new IntegrationReadRejectedError(
        'github',
        'Minting a GitHub token failed: GitHub answered 401',
        { status: 401 },
      ),
      'could_not_start',
      'rejects',
    ],
  ] as const)(
    'ends the attempt when %s',
    async (_, failWith, failure, answered) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        await ensureSetupAgent(runtime.db);
        const github = fakeGithub();
        const seeded = await seedWorkspace(runtime.db);
        const repository = await repositoryIn(runtime, github, seeded, 3001);
        const one = github.repositories.get(3001);
        if (one !== undefined) one.failWith = failWith;
        const attempt = await insertAttempt(runtime.db, seeded, repository, {
          status: 'queued',
        });
        const { runner, sent } = runnerOf(runtime, github);

        const claimed = runner.claim({ runnerId: 'runner-a' });
        if (answered === 'resolves')
          await expect(claimed).resolves.toEqual({ assignment: null });
        else await expect(claimed).rejects.toBe(failWith);
        expect(await readAttempt(runtime.db, attempt)).toMatchObject({
          status: 'failed',
          failure,
          runner_id: null,
        });
        expect(sent).toEqual([{ name: 'work.available' }]);
      });
    },
  );
});

/** Connections waiting on a lock: how a test knows a claim is blocked there. */
async function lockWaiters(runtime: DatabaseRuntime): Promise<number> {
  const result = await sql<{ n: number }>`
    select count(*)::int as n from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'
  `.execute(runtime.db);
  return result.rows[0]?.n ?? 0;
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await condition()) return;

    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the condition never held');
}

describe('two claims at once', () => {
  // Fails if someone drops the workspace's claim lock: both claims count
  // four running and each takes one, so six run (database design §2.6).
  it("cannot both take a workspace's fifth slot", async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        await ensureSetupAgent(runtime.db);
        const github = fakeGithub();
        const seeded = await seedWorkspace(runtime.db);
        for (let index = 0; index < 4; index += 1)
          await insertAttempt(
            runtime.db,
            seeded,
            await repositoryIn(runtime, github, seeded, 4000 + index),
            { status: 'running', leaseExpiresAt: minutes(1) },
          );
        const oldest = await insertAttempt(
          runtime.db,
          seeded,
          await repositoryIn(runtime, github, seeded, 4010),
          { status: 'queued', createdAt: minutes(-20) },
        );
        await insertAttempt(
          runtime.db,
          seeded,
          await repositoryIn(runtime, github, seeded, 4011),
          { status: 'queued', createdAt: minutes(-10) },
        );
        const { runner } = runnerOf(runtime, github);

        // Holds the oldest attempt's row, so the first claim stops at its
        // update, after it counted and while it holds the workspace's lock.
        let release = () => undefined as void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const holder = runtime.db.transaction().execute(async (trx) => {
          await trx
            .selectFrom('sdk_setup_attempts')
            .select('id')
            .where('id', '=', oldest)
            .forUpdate()
            .execute();
          await released;
        });
        await until(
          async () =>
            (
              await runtime.db
                .selectFrom('sdk_setup_attempts')
                .select('id')
                .where('id', '=', oldest)
                .forUpdate()
                .skipLocked()
                .execute()
            ).length === 0,
        );
        const first = runner.claim({ runnerId: 'runner-a' });
        await until(async () => (await lockWaiters(runtime)) >= 1);
        const second = runner.claim({ runnerId: 'runner-b' });
        // The second either answers at once (it skipped the workspace) or
        // waits on the same row; either way, then the row is let go.
        await Promise.race([
          second,
          until(async () => (await lockWaiters(runtime)) >= 2),
        ]);
        release();
        await holder;
        const answers = await Promise.all([first, second]);

        const running = await runtime.db
          .selectFrom('sdk_setup_attempts')
          .select(sql<number>`count(*)::int`.as('n'))
          .where('workspace_id', '=', seeded.workspaceId)
          .where('status', '=', 'running')
          .executeTakeFirstOrThrow();
        expect(running.n).toBe(5);
        expect(answers.filter((one) => one.assignment !== null)).toHaveLength(
          1,
        );
      },
      { maxConnections: 4 },
    );
  });
});

describe('the heartbeat', () => {
  // Fails if someone renews the lease for a runner that does not hold it,
  // or stops renewing for the one that does.
  it('renews the lease of the runner that holds it, and answers lost to any other', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db);
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryIn(runtime, github, seeded, 3001),
        {
          status: 'running',
          runnerId: 'runner-a',
          leaseExpiresAt: minutes(0.2),
        },
      );
      const { runner } = runnerOf(runtime, github);

      expect(
        await runner.heartbeat({ runnerId: 'runner-b', attemptId: attempt }),
      ).toEqual({ kind: 'lost' });
      expect(
        await runner.heartbeat({ runnerId: 'runner-a', attemptId: attempt }),
      ).toEqual({ kind: 'held', leaseExpiresAt: minutes(1.5).toISOString() });
      expect((await readAttempt(runtime.db, attempt)).lease_expires_at).toEqual(
        minutes(1.5),
      );
    });
  });

  // Fails if someone keeps a running attempt alive after its connection
  // ended, so its runner works on and the sweep later calls it
  // `lease_expired` (HLD §13).
  it('ends a running attempt whose connection ended, and answers lost', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db, {
        connection: 'disconnected',
      });
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryIn(runtime, github, seeded, 3001),
        { status: 'running', runnerId: 'runner-a' },
      );
      const { runner, sent } = runnerOf(runtime, github);

      expect(
        await runner.heartbeat({ runnerId: 'runner-a', attemptId: attempt }),
      ).toEqual({ kind: 'lost' });
      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'failed',
        failure: 'connection_ended',
      });
      expect(sent).toEqual([{ name: 'work.available' }]);
    });
  });

  // Fails if someone makes the heartbeat ask whether setup is available,
  // so switching it off strands what is running instead of letting it
  // drain (HLD §14).
  it('keeps renewing with setup switched off', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const github = fakeGithub();
      const seeded = await seedWorkspace(runtime.db);
      const attempt = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryIn(runtime, github, seeded, 3001),
        { status: 'running', runnerId: 'runner-a' },
      );
      const { runner } = runnerOf(runtime, github, {
        enabled: false,
        organizationIds: null,
      });

      expect(
        await runner.heartbeat({ runnerId: 'runner-a', attemptId: attempt }),
      ).toMatchObject({ kind: 'held' });
    });
  });
});

const SOURCE = `ajs_${'x'.repeat(43)}`;
const GITHUB = `ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;

/**
 * `text` with one character of `plain` written as a JSON escape: its first
 * that is no digit, since a digit's escape (`\u0036` for `6`) ends in the
 * digit itself and would leave `plain` whole in the text.
 */
function escapedOnce(text: string, plain: string): string {
  const at = plain.search(/\D/u);
  if (at === -1 || !text.includes(plain)) throw new Error('nothing to escape');
  const code = plain.charCodeAt(at).toString(16).padStart(4, '0');
  const escaped = `${plain.slice(0, at)}\\u${code}${plain.slice(at + 1)}`;
  return text.replace(plain, () => escaped);
}

const REPORT = {
  services: [
    {
      appPath: '.',
      kind: 'server',
      outcome: 'set_up',
      summary: 'Added agentrail-node with traces and Pino logs.',
    },
  ],
  checks: [{ command: 'pnpm test', result: 'passed' }],
  variables: [{ name: 'AGENTRAIL_SECRET', where: 'The API host' }],
  followUps: ['Call identify() where the user signs in.'],
};

/**
 * `REPORT` with `inner` under a `note` key the schema drops, nested `depth`
 * times in `open` and `close`, written out as text: `JSON.parse` takes it,
 * where `JSON.stringify` of a value that deep would overflow first.
 */
function nestedReport(
  shape: { readonly open: string; readonly close: string },
  depth: number,
  inner: string,
): string {
  const report = JSON.stringify(REPORT).slice(0, -1);
  return `${report},"note":${shape.open.repeat(depth)}${inner}${shape.close.repeat(depth)}}`;
}

const OBJECTS = { open: '{"a":', close: '}' };
const ARRAYS = { open: '[', close: ']' };

function finished(
  attemptId: string,
  report: string | null,
  runnerId = 'runner-a',
): SdkSetupRunnerReport {
  return {
    runnerId,
    attemptId,
    endedAt: NOW.toISOString(),
    ending: 'finished',
    baseCommit: 'e'.repeat(40),
    report,
  };
}

async function runningAttempt(runtime: DatabaseRuntime, runnerId = 'runner-a') {
  const github = fakeGithub();
  const seeded = await seedWorkspace(runtime.db);
  const attempt = await insertAttempt(
    runtime.db,
    seeded,
    await repositoryIn(runtime, github, seeded, 3001),
    { status: 'running', runnerId },
  );
  return { github, seeded, attempt, ...runnerOf(runtime, github) };
}

describe('the report', () => {
  // Fails if someone leaves a finished attempt running, drops its report
  // or cloned commit, or never hands it to the publish (HLD §4.4).
  it('moves a finished attempt to publishing with its report and the commit it cloned, then hands it to the publish', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, sent } = await runningAttempt(runtime);

      expect(
        await runner.report(finished(attempt, JSON.stringify(REPORT))),
      ).toEqual({ kind: 'recorded' });
      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'publishing',
        runner_id: null,
        lease_expires_at: null,
        base_commit: 'e'.repeat(40),
        report: REPORT,
      });
      expect(sent).toEqual([
        { name: 'attempt.reported', attemptId: attempt },
        { name: 'work.available' },
      ]);
    });
  });

  // Fails if someone looks a publishing attempt up by its runner too, whose
  // id the move to publishing cleared, so a report whose answer was lost
  // never hands the attempt on again (database design §2.1, N6).
  it('finds a publishing attempt by its id alone and hands it on again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, sent } = await runningAttempt(runtime);
      await runner.report(finished(attempt, JSON.stringify(REPORT)));

      expect(
        await runner.report(finished(attempt, JSON.stringify(REPORT))),
      ).toEqual({ kind: 'replayed' });
      expect(sent.filter((one) => one.name === 'attempt.reported')).toEqual([
        { name: 'attempt.reported', attemptId: attempt },
        { name: 'attempt.reported', attemptId: attempt },
      ]);
    });
  });

  // Fails if someone answers a repeat that overlapped the first report,
  // both scanning before either wrote, with `lost`: the second to reach
  // the attempt finds it publishing and hands it on again, as a repeat
  // after the first does.
  it('answers a repeat that overlapped the first report replayed, and hands it on again', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const { attempt, runner, sent } = await runningAttempt(runtime);
        // Holds both reports between their first read and their write: each
        // reads the workspace's hash key, after its first read, before its
        // scan, and waits on this lock there.
        let release = () => undefined as void;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked = () => undefined as void;
        const lockedOnce = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const holder = runtime.db.transaction().execute(async (trx) => {
          await sql`lock table workspaces in access exclusive mode`.execute(
            trx,
          );
          locked();
          await released;
        });
        await lockedOnce;

        const reports = Promise.all([
          runner.report(finished(attempt, JSON.stringify(REPORT))),
          runner.report(finished(attempt, JSON.stringify(REPORT))),
        ]);
        await until(async () => (await lockWaiters(runtime)) >= 2);
        release();
        await holder;
        const answers = await reports;

        expect(answers.map((answer) => answer.kind).sort()).toEqual([
          'recorded',
          'replayed',
        ]);
        expect((await readAttempt(runtime.db, attempt)).status).toBe(
          'publishing',
        );
        expect(
          sent.filter((one) => one.name === 'attempt.reported'),
        ).toHaveLength(2);
      },
      { maxConnections: 4 },
    );
  });

  // Fails if someone takes a report from a runner that does not hold the
  // attempt, or one for an attempt the sweep already ended.
  it('answers lost to a runner that no longer holds the attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, seeded, github } = await runningAttempt(
        runtime,
        'runner-b',
      );
      const ended = await insertAttempt(
        runtime.db,
        seeded,
        await repositoryIn(runtime, github, seeded, 3002),
        { status: 'failed', failure: 'lease_expired' },
      );

      expect(
        await runner.report(finished(attempt, JSON.stringify(REPORT))),
      ).toEqual({ kind: 'lost' });
      expect(
        await runner.report(finished(ended, JSON.stringify(REPORT))),
      ).toEqual({ kind: 'lost' });
      expect((await readAttempt(runtime.db, attempt)).status).toBe('running');
    });
  });

  // Fails if someone records a runner's ending as another, so the page
  // tells the customer the wrong cause (HLD §13).
  it.each([
    'could_not_start',
    'clone_failed',
    'agent_ended',
    'interrupted',
  ] as const)('ends the attempt %s when the runner says so', async (ending) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, sent } = await runningAttempt(runtime);

      expect(
        await runner.report({
          runnerId: 'runner-a',
          attemptId: attempt,
          endedAt: NOW.toISOString(),
          ending,
        }),
      ).toEqual({ kind: 'recorded' });
      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'failed',
        failure: ending,
        runner_id: null,
      });
      expect(sent).toEqual([{ name: 'work.available' }]);
    });
  });

  // Fails if someone parses report.json before scanning it, so a secret
  // under a key the schema drops is dropped unseen, or drops one of the
  // scan's checks (HLD §9).
  it.each([
    ['a found secret', `ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3`],
    ['the run token prefix', 'sk-argus-v1.body.signature'],
    ['the secret marker', '[argus-secret-----]'],
    ['a source secret', `ajs_${'x'.repeat(43)}`],
    // base64url's `-` is a non-word character: a secret can end in one.
    ['a source secret ending in -', `ajs_${'x'.repeat(42)}-`],
  ])(
    'ends secret_found for %s under any key of report.json',
    async (_, secret) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { attempt, runner } = await runningAttempt(runtime);

        expect(
          await runner.report(
            finished(attempt, JSON.stringify({ ...REPORT, note: secret })),
          ),
        ).toEqual({ kind: 'recorded' });
        expect(await readAttempt(runtime.db, attempt)).toMatchObject({
          status: 'failed',
          failure: 'secret_found',
          report: null,
        });
      });
    },
  );

  // Fails if someone looks for the source secret's prefix alone, so a
  // report naming the variable with a placeholder, as a pull request's
  // instructions do, is refused as a secret, on its own line too.
  it.each([
    [
      'a placeholder',
      'Set AGENTRAIL_SECRET=ajs_your_secret_here on the API host.',
    ],
    ['an ellipsis', 'AGENTRAIL_SECRET holds the source secret (ajs_...).'],
    [
      'a placeholder on a new line',
      'Set it on the API host:\najs_your_secret_here',
    ],
    ['an ellipsis on a new line', 'It holds the source secret:\najs_...'],
  ])(
    'publishes a report.json that names %s for the source secret',
    async (_, note) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { attempt, runner } = await runningAttempt(runtime);

        await runner.report(
          finished(attempt, JSON.stringify({ ...REPORT, followUps: [note] })),
        );
        expect((await readAttempt(runtime.db, attempt)).status).toBe(
          'publishing',
        );
      });
    },
  );

  // Fails if someone stops looking for the workspace's own hash key, which
  // the API holds although the sandbox never had it.
  it("ends secret_found for the workspace's hash key in report.json", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, seeded } = await runningAttempt(runtime);
      const { hash_key: hashKey } = await runtime.db
        .selectFrom('workspaces')
        .select('hash_key')
        .where('id', '=', seeded.workspaceId)
        .executeTakeFirstOrThrow();

      await runner.report(
        finished(
          attempt,
          JSON.stringify({ ...REPORT, followUps: [`Set it to ${hashKey}`] }),
        ),
      );
      expect((await readAttempt(runtime.db, attempt)).failure).toBe(
        'secret_found',
      );
    });
  });

  // Fails if someone scans report.json's raw text alone (W6-N2): a secret
  // right after an escaped line break has `n` before it and no word
  // boundary, and one behind a JSON escape reads plainly only once
  // decoded, then is stored and published into a pull request.
  it.each([
    [
      'a source secret on a new line of a summary',
      () =>
        JSON.stringify({
          ...REPORT,
          services: [{ ...REPORT.services[0], summary: `Done.\n${SOURCE}` }],
        }),
    ],
    [
      'a found secret on a new line of a follow-up',
      () => JSON.stringify({ ...REPORT, followUps: [`Set it.\n${GITHUB}`] }),
    ],
    [
      'an escaped source secret under a known key',
      () =>
        escapedOnce(JSON.stringify({ ...REPORT, followUps: [SOURCE] }), SOURCE),
    ],
    [
      'an escaped source secret under an unknown key',
      () => escapedOnce(JSON.stringify({ ...REPORT, note: SOURCE }), SOURCE),
    ],
    [
      'an escaped run token',
      () =>
        escapedOnce(
          JSON.stringify({ ...REPORT, note: 'sk-argus-v1.body.signature' }),
          'sk-argus-',
        ),
    ],
    [
      'an escaped secret marker',
      () =>
        escapedOnce(
          JSON.stringify({ ...REPORT, note: '[argus-secret-----]' }),
          '[argus-secret',
        ),
    ],
    [
      'the hash key with one character escaped',
      (hashKey: string) =>
        escapedOnce(
          JSON.stringify({ ...REPORT, followUps: [`Set it to ${hashKey}`] }),
          hashKey,
        ),
    ],
    // Fails if someone walks the decoded values alone, not their keys.
    [
      'an escaped source secret as a key',
      () => escapedOnce(JSON.stringify({ ...REPORT, [SOURCE]: 'ok' }), SOURCE),
    ],
    // Fails if someone walks the decoded value by recursion again, which
    // overflows the stack this deep and answers the runner a 500, or stops
    // the walk short of the bottom.
    [
      'an escaped source secret 2,500 objects deep',
      () =>
        nestedReport(
          OBJECTS,
          2500,
          escapedOnce(JSON.stringify(SOURCE), SOURCE),
        ),
    ],
    [
      'an escaped source secret 5,000 arrays deep',
      () =>
        nestedReport(ARRAYS, 5000, escapedOnce(JSON.stringify(SOURCE), SOURCE)),
    ],
  ])('ends secret_found for %s', async (_, textOf) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, seeded } = await runningAttempt(runtime);
      const { hash_key: hashKey } = await runtime.db
        .selectFrom('workspaces')
        .select('hash_key')
        .where('id', '=', seeded.workspaceId)
        .executeTakeFirstOrThrow();

      await runner.report(finished(attempt, textOf(hashKey)));
      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'failed',
        failure: 'secret_found',
        report: null,
      });
    });
  });

  // Fails if someone walks the decoded value by recursion again: a clean
  // report nested this deep under a key the schema drops would overflow the
  // stack, answer the runner a 500 and leave the attempt running.
  it.each([
    ['2,500 objects', OBJECTS, 2500],
    ['5,000 arrays', ARRAYS, 5000],
  ])(
    'publishes a clean report.json nested %s deep',
    async (_, shape, depth) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { attempt, runner } = await runningAttempt(runtime);

        expect(
          await runner.report(
            finished(attempt, nestedReport(shape, depth, '"Nothing here."')),
          ),
        ).toEqual({ kind: 'recorded' });
        expect((await readAttempt(runtime.db, attempt)).status).toBe(
          'publishing',
        );
      });
    },
  );

  // Fails if someone publishes from a report that is missing, not JSON,
  // not the report's shape, past its size, or holds text jsonb refuses, a
  // lone surrogate, which would answer the runner a 500 (HLD §13:
  // `no_result`).
  it.each([
    ['missing', null],
    ['not JSON', '{"services": ['],
    ['not a report', JSON.stringify({ services: 'all of them' })],
    [
      'over 4 MiB',
      JSON.stringify({ ...REPORT, note: 'x'.repeat(4 * 1024 * 1024) }),
    ],
    [
      'holding a lone surrogate',
      JSON.stringify({ ...REPORT, followUps: ['Check \ud800 here.'] }),
    ],
  ])('ends no_result for a report.json that is %s', async (_, text) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { attempt, runner, sent } = await runningAttempt(runtime);

      expect(await runner.report(finished(attempt, text))).toEqual({
        kind: 'recorded',
      });
      expect(await readAttempt(runtime.db, attempt)).toMatchObject({
        status: 'failed',
        failure: 'no_result',
      });
      expect(sent).toEqual([{ name: 'work.available' }]);
    });
  });
});

const SETUP_RUNNER_SECRET = 'a-setup-pool-secret-long-enough-0123456789';

/** The application as the runner hosts reach it, with the setup pool's secret or none. */
async function internalOf(
  runtime: DatabaseRuntime,
  setupRunnerSecret: string | undefined,
) {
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
    sdkSetup: ON,
    sdkSetupAttempts: {
      caps: SDK_SETUP_CAPS,
      ...(setupRunnerSecret === undefined
        ? {}
        : { runnerSecret: setupRunnerSecret }),
    },
    simulations: {
      timeBudgetSeconds: 1800,
      leaseSeconds: 60,
      maxAttempts: 3,
      runTokenSecret: RUN_TOKEN_SECRET,
      runnerSecret: RUNNER_SECRET,
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://gateway.test:3002',
      recordRoot: '/tmp/argus/records-unused-by-this-test',
      recordStorageProfile: 'local',
    },
    // Where a setup attempt's instructions point the SDKs (W6-N7).
    publicUrl: 'https://api.example.com',
  };
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    sdkSetupGithub: fakeGithub(),
    // The product's routes, the setup pool's among them, are served where
    // people sign in.
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () =>
          Promise.reject(new Error('no person signs in here')),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
  const call = (url: string, payload: object, secret?: string) =>
    app.inject({
      method: 'POST',
      url,
      headers:
        secret === undefined
          ? {}
          : {
              'x-argus-runner-stamp': mintSimulationRunnerStamp({
                secret,
                runnerId: 'runner-a',
                issuedAt: new Date(),
              }),
            },
      payload,
    });
  return { app, call };
}

const ATTEMPT_ID = '01a1f000-0000-7000-8000-00000000beef';
const SETUP_CALLS = [
  ['/internal/sdk-setup/claim', { runnerId: 'runner-a' }],
  [
    '/internal/sdk-setup/heartbeat',
    { runnerId: 'runner-a', attemptId: ATTEMPT_ID },
  ],
  [
    '/internal/sdk-setup/report',
    {
      runnerId: 'runner-a',
      attemptId: ATTEMPT_ID,
      endedAt: NOW.toISOString(),
      ending: 'agent_ended',
    },
  ],
] as const;

describe('the internal routes', () => {
  // Fails if someone registers the setup pool's routes without the runner
  // stamp, lets them accept the simulation runners' secret, or lets the
  // simulation routes accept the setup pool's: a process that escaped one
  // pool's container could then take the other's work, a clone token or a
  // run token (HLD §8).
  it("refuses a call with no stamp, or with the other pool's secret, each way", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await ensureSetupAgent(runtime.db);
      const { app, call } = await internalOf(runtime, SETUP_RUNNER_SECRET);

      for (const [url, payload] of SETUP_CALLS) {
        const unstamped = await call(url, payload);
        expect(unstamped.statusCode, url).toBe(401);

        const simulation = await call(url, payload, RUNNER_SECRET);
        expect(simulation.statusCode, url).toBe(401);
      }
      const setupOnSimulations = await call(
        '/internal/simulations/claim',
        { runnerId: 'runner-a', capacity: 1 },
        SETUP_RUNNER_SECRET,
      );
      expect(setupOnSimulations.statusCode).toBe(401);
      const simulationsOwn = await call(
        '/internal/simulations/claim',
        { runnerId: 'runner-a', capacity: 1 },
        RUNNER_SECRET,
      );
      expect(simulationsOwn.statusCode, simulationsOwn.body).toBe(200);
      const claimed = await call(
        '/internal/sdk-setup/claim',
        { runnerId: 'runner-a' },
        SETUP_RUNNER_SECRET,
      );
      expect(claimed.statusCode, claimed.body).toBe(200);
      expect(claimed.json()).toEqual({ assignment: null });
      await app.close();
    });
  });

  // Fails if someone serves the setup pool's routes without the setup
  // pool's own secret, falling back to the simulation runners' or to none.
  it("serves no setup route without the setup pool's own secret", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, call } = await internalOf(runtime, undefined);

      for (const [url, payload] of SETUP_CALLS)
        for (const secret of [undefined, RUNNER_SECRET]) {
          const refused = await call(url, payload, secret);
          expect(refused.statusCode, url).toBe(404);
          expect(refused.json()).toMatchObject({ code: 'NOT_FOUND' });
        }
      await app.close();
    });
  });
});
