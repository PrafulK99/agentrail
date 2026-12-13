import { describe, expect, it, vi } from 'vitest';

import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import {
  createPrCheckService,
  prKeyOf,
  type PrChangedData,
  type PrCheckTarget,
} from '../../src/modules/pr-checks/index.js';
import { settleTest, testedStage } from '../../src/modules/pr-checks/report.js';
import { addBaseRuns } from '../../src/modules/pr-checks/start-test.js';
import type { SimulationTestsService } from '../../src/modules/simulation-tests/index.js';
import type {
  GithubPullRequestAction,
  GithubPullRequests,
} from '../../src/ports/integration-vendor.js';
import type { PrCheckWeb } from '../../src/ports/pr-check-web.js';
import {
  organizationBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import {
  chose,
  ids,
  insertEndedRun,
  insertPair,
  insertMailer,
  insertScenario,
} from '../support/analytics-builders.js';
import { mailerSnapshot } from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

/**
 * Opening and closing PR checks over a real database:
 * Mailer's mailer-node #1193, opened ready, pushed to, marked ready again,
 * then merged.
 */

const HEAD_A = '1e4377d0000000000000000000000000000000aa';
const HEAD_B = '7b0e2d40000000000000000000000000000000bb';
const HEAD_C = '9ab12cd0000000000000000000000000000000cc';
const MERGE_BASE = '71df7e70000000000000000000000000000000dd';

/** Mailer's check file (product doc section 4). */
const CHECK_FILE =
  'checks:\n  - workflow: verify-a-sending-domain\n    agent: claude-code\n    runs: 2\n';

/**
 * GitHub as it answers the open step for an installation that grants
 * Checks write, as the dev app does: the PR's head and state now, the merge
 * base, and `agentrail.yml` at the head (or none).
 */
function github(pull: {
  headSha: string;
  open: boolean;
  file?: string;
}): GithubPullRequests {
  return {
    openInstallation: () =>
      Promise.resolve({
        grantsChecksWrite: () => Promise.resolve(true),
        readPullRequest: () =>
          Promise.resolve({ headSha: pull.headSha, open: pull.open }),
        mergeBase: () => Promise.resolve({ sha: MERGE_BASE, behindBy: 5 }),
        readFileAt: () =>
          Promise.resolve(
            pull.file === undefined
              ? { kind: 'not_found' as const }
              : { kind: 'read' as const, text: pull.file },
          ),
      } as unknown as Awaited<
        ReturnType<GithubPullRequests['openInstallation']>
      >),
  };
}

function service(
  db: Parameters<typeof createPrCheckService>[0]['database'],
  pull: { headSha: string; open: boolean; file?: string } | GithubPullRequests,
  tests: Partial<SimulationTestsService> = {},
) {
  return createPrCheckService({
    database: db,
    github: 'openInstallation' in pull ? pull : github(pull),
    web: {} as PrCheckWeb,
    snapshots: {} as SnapshotReader,
    records: { database: db, store: {} as never, storageProfile: 'local' },
    tests: tests as SimulationTestsService,
    webAppUrl: 'https://app.agentrail.co',
  });
}

async function mailerWorkspace(
  db: Parameters<typeof createPrCheckService>[0]['database'],
) {
  const user = await userBuilder().insert(db);
  const organization = await organizationBuilder({
    createdBy: user.id,
  }).insert(db);
  const workspace = await workspaceBuilder({
    orgId: organization.id,
    createdBy: user.id,
  }).insert(db);
  const event = (
    headSha: string,
    action: GithubPullRequestAction,
  ): Extract<PrChangedData, { trigger: 'pull_request' }> => ({
    schemaVersion: 1,
    orgId: organization.id,
    workspaceId: workspace.id,
    installationId: '61234567',
    prKey: prKeyOf('61234567', 650221443, 1193),
    repository: {
      id: 650221443,
      owner: 'mailer',
      name: 'mailer-node',
      fullName: 'mailer/mailer-node',
      defaultBranch: 'canary',
    },
    trigger: 'pull_request',
    action,
    pullRequest: {
      number: 1193,
      headSha,
      baseRef: 'canary',
      title: 'feat(domains): add forge activation methods',
    },
  });
  return { organization, workspace, event };
}

describe('opening and closing PR checks', () => {
  // Fails if someone lets a push supersede the tested check (its runs would
  // be cancelled on every push), inserts a check that tests without
  // its entries (a look started by a build signal would end it as a push
  // check), keeps a push check open beside a check that tests on its own
  // head, or ends on close only one of the PR's open checks.
  it('keeps the tested check through a push, supersedes on ready, and ends every open check on close', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { organization, event } = await mailerWorkspace(db);
      const rows = () =>
        db
          .selectFrom('pr_checks')
          .select(['head_sha', 'state', 'conclusion', 'reason', 'entries'])
          .where('org_id', '=', organization.id)
          .orderBy('created_at')
          .orderBy('id')
          .execute();
      const shape = async () =>
        (await rows()).map((row) => [
          row.head_sha.slice(0, 7),
          row.state,
          row.reason,
          row.entries === null ? 'push' : 'tests',
        ]);

      // Opened ready: a check that tests, inserted with its entries (no
      // workflow resolves in this workspace, but the entries are there).
      const opened = await service(db, {
        headSha: HEAD_A,
        open: true,
        file: CHECK_FILE,
      }).open(event(HEAD_A, 'opened'));
      expect(opened).toMatchObject({ kind: 'opened', tests: true });
      // A later push: a push check beside it; the tested check is untouched.
      const pushed = await service(db, {
        headSha: HEAD_B,
        open: true,
        file: CHECK_FILE,
      }).open(event(HEAD_B, 'synchronize'));
      expect(pushed).toMatchObject({
        kind: 'opened',
        tests: false,
        superseded: [],
      });
      expect(await shape()).toEqual([
        ['1e4377d', 'finding_builds', null, 'tests'],
        ['7b0e2d4', 'finding_builds', null, 'push'],
      ]);

      // Marked ready on the push's commit: it tests, and ends both.
      const ready = await service(db, {
        headSha: HEAD_B,
        open: true,
        file: CHECK_FILE,
      }).open(event(HEAD_B, 'ready_for_review'));
      if (ready.kind !== 'opened') throw new Error('ready opens a check');
      expect(ready.superseded.map((one) => one.conclusion).sort()).toEqual([
        'neutral',
        'skipped',
      ]);
      expect(await shape()).toEqual([
        ['1e4377d', 'ended', 'superseded', 'tests'],
        ['7b0e2d4', 'ended', 'superseded', 'push'],
        ['7b0e2d4', 'finding_builds', null, 'tests'],
      ]);

      // A push to a commit with no file: inserted ended, skipped.
      const noFile = await service(db, { headSha: HEAD_C, open: true }).open(
        event(HEAD_C, 'synchronize'),
      );
      expect(noFile).toMatchObject({ kind: 'opened', endedAtOpen: true });
      expect((await shape()).at(-1)).toEqual([
        '9ab12cd',
        'ended',
        'no_check_file',
        'push',
      ]);

      // Another push opens a push check beside the testing check; the PR
      // closes with both open, and both end.
      await service(db, {
        headSha: HEAD_C,
        open: true,
        file: CHECK_FILE,
      }).open(event(HEAD_C, 'synchronize'));
      const closed = await service(db, { headSha: HEAD_C, open: false }).close({
        ...event(HEAD_C, 'synchronize'),
        trigger: 'closed',
        pullRequest: { number: 1193, headSha: HEAD_C, baseRef: 'canary' },
      });
      expect(closed.checkIds).toHaveLength(2);
      expect(
        (await rows())
          .filter((row) => row.reason === 'pr_closed')
          .map((row) => [row.head_sha.slice(0, 7), row.conclusion]),
      ).toEqual([
        ['7b0e2d4', 'neutral'],
        ['9ab12cd', 'skipped'],
      ]);
    });
  }, 120_000);

  // Fails if someone opens a PR check in an installation that does not
  // grant Checks write (the prod app today), on a PR action or a Re-run:
  // its row would show on the PR
  // checks page, and its check run would fail on GitHub's 403, one Sentry
  // event per pull request; or reads GitHub before the rows on close, so
  // each closed pull request there costs two calls for nothing.
  it('opens nothing and asks GitHub nothing more where the installation does not grant Checks write', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { organization, event } = await mailerWorkspace(db);
      const asked: string[] = [];
      // Any call on the installation is recorded: none may be made.
      const installation = new Proxy(
        {},
        {
          get(_target, name) {
            if (name === 'grantsChecksWrite')
              return () => Promise.resolve(false);
            if (name === 'then') return undefined;
            return () => {
              asked.push(String(name));
              return Promise.reject(
                new Error(`GitHub was asked to ${String(name)}`),
              );
            };
          },
        },
      ) as Awaited<ReturnType<GithubPullRequests['openInstallation']>>;
      const openInstallation = vi.fn(() => Promise.resolve(installation));
      const checks = service(db, { openInstallation });

      for (const action of [
        'opened',
        'reopened',
        'synchronize',
        'ready_for_review',
      ] as const) {
        await expect(checks.open(event(HEAD_A, action))).resolves.toEqual({
          kind: 'checks_not_granted',
        });
      }
      // Re-run, too, which names a check run rather than a PR action.
      const pr = event(HEAD_A, 'opened');
      await expect(
        checks.open({
          schemaVersion: 1,
          orgId: pr.orgId,
          workspaceId: pr.workspaceId,
          installationId: pr.installationId,
          prKey: pr.prKey,
          repository: pr.repository,
          trigger: 'rerun',
          checkRunId: 131400000001,
          pullRequest: { number: 1193, headSha: HEAD_A, baseRef: 'canary' },
        }),
      ).resolves.toEqual({ kind: 'checks_not_granted' });
      await expect(
        checks.close({
          ...event(HEAD_A, 'opened'),
          trigger: 'closed',
          pullRequest: { number: 1193, headSha: HEAD_A, baseRef: 'canary' },
        }),
      ).resolves.toEqual({ checkIds: [] });

      expect(asked).toEqual([]);
      // One mint per opening, whose answer says what it grants; none on close.
      expect(openInstallation).toHaveBeenCalledTimes(5);
      expect(
        await db
          .selectFrom('pr_checks')
          .select('id')
          .where('org_id', '=', organization.id)
          .execute(),
      ).toEqual([]);
    });
  }, 120_000);

  // Fails if someone lets a build signal look at a check whose GitHub check
  // run is not stored yet: a look that ended it (nothing changed) before the
  // open step created the run would leave GitHub with no check.
  it('gives a build signal no check until its check run is stored', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { organization, workspace, event } = await mailerWorkspace(db);
      const checks = service(db, {
        headSha: HEAD_A,
        open: true,
        file: CHECK_FILE,
      });
      const opened = await checks.open(event(HEAD_A, 'opened'));
      if (opened.kind !== 'opened')
        throw new Error('opened ready opens a check');
      const signal = {
        schemaVersion: 1 as const,
        orgId: organization.id,
        workspaceId: workspace.id,
        installationId: '61234567',
        prKey: `61234567-650221443-${HEAD_A}`,
        repositoryId: 650221443,
        sha: HEAD_A,
      };
      expect(await checks.checksAwaitingBuild(signal)).toEqual([]);

      await db
        .updateTable('pr_checks')
        .set({ github_check_run_id: '28012345678' })
        .where('org_id', '=', organization.id)
        .where('workspace_id', '=', workspace.id)
        .where('id', '=', opened.checkId)
        .execute();
      expect(
        (await checks.checksAwaitingBuild(signal)).map((one) => one.id),
      ).toEqual([opened.checkId]);
    });
  }, 120_000);

  // Fails if someone adds base runs without the check row's lock and its
  // state: a test end arriving after a Re-run superseded the check would
  // queue base runs nothing ever cancels (HLD 3.5).
  it('adds no base runs once the check has ended', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { organization, workspace, event } = await mailerWorkspace(db);
      const checks = service(db, {
        headSha: HEAD_A,
        open: true,
        file: CHECK_FILE,
      });
      const opened = await checks.open(event(HEAD_A, 'opened'));
      if (opened.kind !== 'opened') throw new Error('opened ready opens');
      await db
        .updateTable('pr_checks')
        .set({
          state: 'ended',
          conclusion: 'neutral',
          reason: 'superseded',
          ended_at: new Date(),
        })
        .where('id', '=', opened.checkId)
        .execute();
      const addRuns = vi.fn();
      const tests: Partial<SimulationTestsService> = {
        prepare: (scope) =>
          Promise.resolve({
            scope,
            vaultVersionId: '01900000-0000-7000-8000-0000000000f0',
            asks: new Map(),
            runsPerSide: 2,
          }),
        addRuns,
      };
      const target: PrCheckTarget = {
        orgId: organization.id,
        workspaceId: workspace.id,
        installationId: '61234567',
        owner: 'mailer',
        repo: 'mailer-node',
        repository: 'mailer/mailer-node',
        repositoryId: 650221443,
        prNumber: 1193,
        headSha: HEAD_A,
        baseRef: 'canary',
        baseSha: MERGE_BASE,
        checkId: opened.checkId,
        githubCheckRunId: null,
      };
      const added = await addBaseRuns(
        {
          database: db,
          github: github({ headSha: HEAD_A, open: true }),
          web: {} as PrCheckWeb,
          snapshots: {} as SnapshotReader,
          records: {
            database: db,
            store: {} as never,
            storageProfile: 'local',
          },
          tests: tests as SimulationTestsService,
          webAppUrl: 'https://app.agentrail.co',
          now: () => new Date(),
        },
        target,
        {
          testId: '01900000-0000-7000-8000-0000000000e1',
          scenarioVersionId: '01900000-0000-7000-8000-0000000000a1',
        },
      );
      expect(added).toEqual({ kind: 'ended' });
      expect(addRuns).not.toHaveBeenCalled();
    });
  }, 120_000);

  // Fails if someone lets each test end write the conclusion again, or
  // answers a settle that finds the check concluded with "ended": a lost
  // answer, or a test that committed after the one that concluded, would
  // leave the check run in progress on the PR for good (HLD 3.5).
  it('concludes once, and every later settle reports that conclusion', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { organization, workspace } = await mailerWorkspace(db);
      const scope = { org_id: organization.id, workspace_id: workspace.id };
      const uuid = (n: number) =>
        `01900000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
      const passed = (agentModelId: string, runs: string[]) => ({
        overall: null,
        worsePairs: [],
        note: '',
        pending: 0,
        pairs: [
          {
            agentModelId,
            result: 'too_few_reached',
            reached: { a: 0, b: runs.length },
            judged: { a: 0, b: runs.length },
            leftOut: { a: 0, b: 0 },
            didNotApply: { a: 0, b: 0 },
            runIds: { a: [], b: runs },
            finish: null,
            steps: null,
            tokens: null,
            smallestChange: null,
            counted: {
              a: { runIds: [], doneRunIds: [] },
              b: { runIds: runs, doneRunIds: runs },
            },
          },
        ],
      });
      const check = await db
        .insertInto('pr_checks')
        .values({
          ...scope,
          repository: 'mailer/mailer-node',
          repository_id: '650221443',
          pr_number: 1193,
          pr_title: 'feat(domains): add forge activation methods',
          head_sha: HEAD_A,
          base_ref: 'canary',
          base_sha: MERGE_BASE,
          state: 'testing',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const tests = [];
      for (const [n, endedAt] of [
        [1, new Date('2026-11-16T14:10:00Z')],
        [2, new Date('2026-11-16T14:12:00Z')],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- two tests, in order
        const test = await db
          .insertInto('simulation_tests')
          .values({
            ...scope,
            pr_check_id: check.id,
            plan: JSON.stringify({
              asks: [uuid(10 + n)],
              pairs: [uuid(20 + n)],
              problemPairs: [],
              runsPerSide: 2,
            }),
            result: JSON.stringify(
              passed(uuid(20 + n), [uuid(30 + n * 2), uuid(31 + n * 2)]),
            ),
            ended_at: endedAt,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        tests.push(test.id);
      }
      const [first, last] = tests;
      if (first === undefined || last === undefined)
        throw new Error('two tests');
      await db
        .updateTable('pr_checks')
        .set({
          entries: JSON.stringify(
            [first, last].map((testId, index) => ({
              workflow:
                index === 0 ? 'verify-a-sending-domain' : 'send-an-email',
              agent: 'claude-code',
              runs: 2,
              workflowId: uuid(40 + index),
              scenarioVersionId: uuid(11 + index),
              agentModelId: uuid(21 + index),
              testId,
              problem: null,
            })),
          ),
        })
        .where('id', '=', check.id)
        .execute();
      const context = {
        database: db,
        github: github({ headSha: HEAD_A, open: true }),
        web: {} as PrCheckWeb,
        snapshots: {} as SnapshotReader,
        records: {
          database: db,
          store: {} as never,
          storageProfile: 'local' as const,
        },
        tests: {} as SimulationTestsService,
        webAppUrl: 'https://app.agentrail.co',
        now: () => new Date('2026-11-16T14:13:00Z'),
      };
      const target: PrCheckTarget = {
        orgId: organization.id,
        workspaceId: workspace.id,
        installationId: '61234567',
        owner: 'mailer',
        repo: 'mailer-node',
        repository: 'mailer/mailer-node',
        repositoryId: 650221443,
        prNumber: 1193,
        headSha: HEAD_A,
        baseRef: 'canary',
        baseSha: MERGE_BASE,
        checkId: check.id,
        githubCheckRunId: null,
      };
      expect(await settleTest(context, target, first)).toEqual({
        kind: 'concluded',
        conclusion: 'success',
      });
      const endedAt = async () =>
        (
          await db
            .selectFrom('pr_checks')
            .select('ended_at')
            .where('id', '=', check.id)
            .executeTakeFirstOrThrow()
        ).ended_at;
      const concludedAt = await endedAt();
      // The other test's end, and a retry: both report the same conclusion,
      // and neither writes it again.
      for (const testId of [last, first])
        // eslint-disable-next-line no-await-in-loop -- one settle at a time
        expect(await settleTest(context, target, testId)).toEqual({
          kind: 'concluded',
          conclusion: 'success',
        });
      expect(await endedAt()).toEqual(concludedAt);
    });
  }, 120_000);
});

// Fails if someone gives report.ts's observation the internal product key
// instead of the suggested surface when it builds the failed entry's comment.
it('shows the suggested surface in the report for a new PR failure', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const scope = ids(mailer.scope);
    const scenario = await insertScenario(db, mailer, 'not_named', false);
    const pair = await insertPair(db, 'codex');
    const at = new Date('2026-11-16T14:10:00Z');
    const prRun = await insertEndedRun(runtime, mailer, {
      scenario,
      pair,
      at,
      usage: null,
      judging: [chose('competitor', 'postmark')],
    });
    const baseRun = await insertEndedRun(runtime, mailer, {
      scenario,
      pair,
      at,
      usage: null,
      judging: [chose('workspace_product', 'mailer')],
    });
    const check = await db
      .insertInto('pr_checks')
      .values({
        ...scope,
        repository: 'mailer/mailer-node',
        repository_id: '650221443',
        pr_number: 1193,
        pr_title: 'feat(domains): add forge activation methods',
        head_sha: HEAD_A,
        base_ref: 'canary',
        base_sha: MERGE_BASE,
        state: 'ended',
        conclusion: 'failure',
        ended_at: at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const test = await db
      .insertInto('simulation_tests')
      .values({
        ...scope,
        pr_check_id: check.id,
        plan: JSON.stringify({
          asks: [scenario.id],
          pairs: [pair.model.id],
          problemPairs: [],
          runsPerSide: 1,
        }),
        result: JSON.stringify({
          overall: null,
          worsePairs: [],
          note: '',
          pending: 0,
          pairs: [
            {
              agentModelId: pair.model.id,
              result: 'too_few_reached',
              reached: { a: 1, b: 1 },
              judged: { a: 1, b: 1 },
              leftOut: { a: 0, b: 0 },
              didNotApply: { a: 0, b: 0 },
              runIds: { a: [baseRun], b: [prRun] },
              finish: null,
              steps: null,
              tokens: null,
              smallestChange: null,
              counted: {
                a: { runIds: [baseRun], doneRunIds: [baseRun] },
                b: { runIds: [prRun], doneRunIds: [] },
              },
            },
          ],
        }),
        ended_at: at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('simulation_runs')
      .set({ test_id: test.id, test_side: 'b' })
      .where('id', '=', prRun)
      .execute();
    await db
      .updateTable('simulation_runs')
      .set({ test_id: test.id, test_side: 'a' })
      .where('id', '=', baseRun)
      .execute();
    await db
      .updateTable('pr_checks')
      .set({
        entries: JSON.stringify([
          {
            workflow: 'verify-a-sending-domain',
            agent: 'codex',
            runs: 1,
            workflowId: null,
            scenarioVersionId: scenario.id,
            agentModelId: pair.model.id,
            testId: test.id,
            problem: null,
          },
        ]),
      })
      .where('id', '=', check.id)
      .execute();
    const report = await testedStage(
      {
        database: db,
        github: github({ headSha: HEAD_A, open: true }),
        web: {} as PrCheckWeb,
        snapshots: {
          currentVersionId: () => Promise.resolve(mailer.brandVaultVersionId),
          readVaultSnapshot: () => Promise.resolve(mailerSnapshot()),
        },
        records: { database: db, store: {} as never, storageProfile: 'local' },
        tests: {} as SimulationTestsService,
        webAppUrl: 'https://app.agentrail.co',
        now: () => at,
      },
      {
        ...mailer.scope,
        installationId: '61234567',
        owner: 'mailer',
        repo: 'mailer-node',
        repository: 'mailer/mailer-node',
        repositoryId: 650221443,
        prNumber: 1193,
        headSha: HEAD_A,
        baseRef: 'canary',
        baseSha: MERGE_BASE,
        checkId: check.id,
        githubCheckRunId: null,
      },
      [],
    );
    expect(report.unplaced).toEqual([
      expect.stringContaining('at `api.mailer.test`'),
    ]);
    expect(report.unplaced[0]).not.toContain('product:mailer');
  });
}, 120_000);
