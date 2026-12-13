import { type DatabaseRuntime, type Json, sql } from '@agentrail/db';
import { SIMULATION_RUN_TOKEN_PREFIX } from '@agentrail/simulation-tokens';
import { afterEach, describe, expect, it } from 'vitest';

import { shortPlanId } from '../../../src/modules/sdk-setup/domain/setup-branch.js';
import { withApiDatabaseTestFixture } from '../../support/database.js';
import { createMemoryStore } from '../../support/memory-archive-store.js';
import {
  addPlanRepository,
  insertAttempt,
  readAttempt,
  type SeededWorkspace,
  seedSiblingWorkspace,
  seedWorkspace,
  snapshotOf,
} from './attempt-fixtures.js';
import { serveGithub, type GithubServer } from './github-server.js';
import {
  chainTo,
  publisherOn,
  publishingAttempt,
  REPORT,
  repositoryOn,
  stageOutput,
  type AgentCommit,
} from './publish-fixtures.js';

/**
 * A Cloud attempt's publish through its Inngest function, against PostgreSQL, the
 * records store in memory, and GitHub over HTTP on a local port: SDK setup's
 * adapter writes to a GitHub that remembers what it was given, all of it
 * synthetic (`github-server.ts`).
 */

const servers: GithubServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
async function github() {
  const server = await serveGithub();
  servers.push(server);
  return server;
}

const API = { id: 4001, fullName: 'example-org/api' };
const WEB = { id: 4002, fullName: 'example-org/web' };
const SOURCE_SECRET = `ajs_${'Q'.repeat(43)}`;
const FOUND_SECRET = `ghp_${'A1b2C3d4E5'.repeat(3)}abcdef`;
const SECRET_WORDS = [
  { kind: 'a source secret', word: SOURCE_SECRET },
  { kind: 'a GitHub token', word: FOUND_SECRET },
  { kind: 'a masking marker', word: '[argus-secret:1]' },
];

function mergeOrderWith(word: string) {
  return sql<Json>`jsonb_set(plan_snapshot, '{mergeOrder}', ${JSON.stringify([word])}::jsonb)`;
}

const SETUP: readonly AgentCommit[] = [
  {
    message: 'Add agentrail-node traces',
    files: {
      'instrumentation.ts': "import { init } from 'agentrail-node';\n",
      'package.json': '{"dependencies":{"agentrail-node":"0.5.1"}}',
    },
  },
  {
    message: 'Name the variables in the example environment file',
    files: { '.env.example': 'AGENTRAIL_SECRET=\nAGENTRAIL_HASH_KEY=\n' },
  },
];

const branchOf = (seeded: SeededWorkspace, n = 1) =>
  `agentrail/sdk-setup-${shortPlanId(seeded.planId)}${n === 1 ? '' : `-${String(n)}`}`;

/** A repository with an attempt publishing the agent's commits. */
async function staged(
  db: Parameters<typeof seedWorkspace>[0],
  server: GithubServer,
  store: ReturnType<typeof createMemoryStore>,
  seeded: SeededWorkspace,
  repository: { id: number; fullName: string },
  commits: readonly AgentCommit[] = SETUP,
  attemptNumber = 1,
  existing?: { planRepositoryId: string; baseCommit: string },
) {
  const on = existing ?? (await repositoryOn(db, server, seeded, repository));
  const attemptId = await publishingAttempt(db, seeded, on, { attemptNumber });
  stageOutput(store, attemptId, commits);
  return { ...on, attemptId };
}

describe('publishing a Cloud attempt', () => {
  // Fails if someone drops a commit from the chain built on the one the run
  // cloned, opens the pull request from another branch than the plan's, or
  // records another time than GitHub's for its state.
  it('opens one ready pull request from the plan branch, its commits on the commit the run cloned', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId, baseCommit } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      const { run } = publisherOn(runtime.db, server, store);

      const { result, error } = await run(seeded, attemptId);

      expect(error).toBeUndefined();
      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      const repository = server.repositories.get(API.id);
      const branch = branchOf(seeded);
      const head = repository?.refs.get(branch) ?? '';
      expect(chainTo(server, head, baseCommit)).toHaveLength(2);
      expect(server.filesAt(head)).toMatchObject({
        'instrumentation.ts': "import { init } from 'agentrail-node';\n",
        '.env.example': 'AGENTRAIL_SECRET=\nAGENTRAIL_HASH_KEY=\n',
      });
      expect(repository?.pulls).toEqual([
        expect.objectContaining({
          number: 1,
          head: branch,
          base: 'main',
          draft: false,
          state: 'open',
        }),
      ]);
      const body = repository?.pulls[0]?.body ?? '';
      expect(body).toContain(
        '| <code>AGENTRAIL&#95;SECRET</code> | Railway variables |',
      );
      expect(body).toContain('<code>AGENTRAIL&#95;HASH&#95;KEY</code>');
      expect(body).not.toMatch(/ajs_|sk-argus-/u);
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        status: 'pr_opened',
        head_commit: head,
        branch_name: branch,
        pr_number: 1,
        pr_url: 'https://github.example.com/example-org/api/pull/1',
        pr_state: 'open',
        pr_state_at: new Date(repository?.pulls[0]?.updatedAt ?? ''),
      });
    });
  });

  // Fails if someone drops the check that the attempt is still publishing
  // when a step starts, so a hand-off delivered twice mints a token and reads
  // GitHub again, or, past the write's own guard, moves the branch again or
  // opens a second pull request.
  it('asks nothing of GitHub when the same hand-off arrives again', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      const { run } = publisherOn(runtime.db, server, store);
      await run(seeded, attemptId);
      const requests = server.received.length;

      const { result } = await run(seeded, attemptId);

      expect(result).toEqual({ kind: 'moved_on' });
      expect(server.received).toHaveLength(requests);
      expect(server.repositories.get(API.id)?.pulls).toHaveLength(1);
    });
  });

  // Fails if someone records the head after the branch moves, or stops
  // reusing a recorded head: a run GitHub's limit stopped would then leave
  // its own commit on the branch looking like a person's, and the run after
  // it would open a second pull request on a second branch. It also fails
  // if a rate limit is caught instead of propagating for Inngest to wait.
  it('finishes a publish GitHub stopped between the branch and the pull request, on the same branch', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      const { run } = publisherOn(runtime.db, server, store);
      server.limitNext = (request) =>
        request.method === 'POST' && request.path.endsWith('/pulls');

      const stopped = await run(seeded, attemptId);

      expect(stopped.error).toMatchObject({ name: 'GithubRateLimitedError' });
      const halfway = await readAttempt(runtime.db, attemptId);
      expect(halfway).toMatchObject({
        status: 'publishing',
        branch_name: branchOf(seeded),
      });
      expect(server.repositories.get(API.id)?.refs.get(branchOf(seeded))).toBe(
        halfway.head_commit,
      );

      const { result } = await run(seeded, attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      const repository = server.repositories.get(API.id);
      expect(repository?.pulls.map((pull) => pull.head)).toEqual([
        branchOf(seeded),
      ]);
      expect(repository?.refs.has(branchOf(seeded, 2))).toBe(false);
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        status: 'pr_opened',
        head_commit: halfway.head_commit,
      });
    });
  });

  // Fails if someone lets a refused change reach GitHub, ends it under the
  // wrong failure, or stores a sentence that does not name what to fix.
  it.each([
    [
      'an environment file',
      [{ message: 'Set the key', files: { '.env.production': 'X=1\n' } }],
      { failure: 'refused_change', sentence: '(.env.production)' },
    ],
    [
      'a secret in a file',
      [
        {
          message: 'Configure the client',
          files: {
            'src/client.ts': `export const token = 'ghp_${'A1b2C3d4E5'.repeat(3)}abcdef';\n`,
          },
        },
      ],
      { failure: 'secret_found', sentence: 'The change to src/client.ts' },
    ],
    [
      'no change at all',
      [{ message: 'Nothing', files: {} }],
      { status: 'no_changes', failure: null },
    ],
  ] as const)(
    'ends %s before any GitHub request',
    async (_, commits, ending) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const server = await github();
        const store = createMemoryStore();
        const seeded = await seedWorkspace(runtime.db);
        const { attemptId } = await staged(
          runtime.db,
          server,
          store,
          seeded,
          API,
          commits,
        );
        const { run } = publisherOn(runtime.db, server, store);

        await run(seeded, attemptId);

        expect(server.received).toEqual([]);
        const attempt = await readAttempt(runtime.db, attemptId);
        expect(attempt).toMatchObject({
          status: 'status' in ending ? ending.status : 'failed',
          failure: ending.failure,
          pr_number: null,
          branch_name: null,
        });
        if ('sentence' in ending)
          expect(attempt.failure_sentence).toContain(ending.sentence);
      });
    },
  );

  // Fails if someone maps GitHub's refusals to the wrong ending: a write
  // access withdrawn must leave the Local Runner (`write_access_missing`),
  // and a refused write is GitHub's refusal, not a give-up.
  it.each([
    [
      'write access withdrawn',
      (server: GithubServer) => {
        server.permissions = { metadata: 'read', contents: 'read' };
      },
      'write_access_missing',
    ],
    [
      'a refused write',
      (server: GithubServer) => {
        server.refuse = (request) =>
          request.method === 'POST' && request.path.endsWith('/git/trees');
      },
      'github_refused',
    ],
  ] as const)('ends %s with its own failure', async (_, arrange, failure) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      arrange(server);
      const { run } = publisherOn(runtime.db, server, store);

      const { error } = await run(seeded, attemptId);

      expect(error).toBeUndefined();
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        status: 'failed',
        failure,
      });
      expect(server.repositories.get(API.id)?.pulls).toEqual([]);
    });
  });
});

describe("what the agent said, at GitHub's door", () => {
  // Fails if someone publishes a stored report's decoded words, or a
  // description built from the snapshot, without scanning them first: the
  // report route scans the raw JSON, where a secret on a summary's second
  // line, or written as an escape, is not in a shape it finds (W6-N2). The
  // rows are stored as they are, past the report route.
  it.each([
    {
      name: "a source secret on a summary's second line",
      stored: {
        report: {
          ...REPORT,
          services: [
            {
              appPath: '.',
              kind: 'server' as const,
              outcome: 'set_up' as const,
              summary: `Traces from the server.\n${SOURCE_SECRET}`,
            },
          ],
        },
      },
    },
    {
      name: 'a found secret in a check',
      stored: {
        report: {
          ...REPORT,
          checks: [{ command: 'pnpm build', result: `ok\n${FOUND_SECRET}` }],
        },
      },
    },
    {
      name: "the run token in the description's merge order",
      stored: {
        snapshot: {
          mergeOrder: [
            `Merge example-org/api first ${SIMULATION_RUN_TOKEN_PREFIX}abc.`,
          ],
        },
      },
    },
    ...SECRET_WORDS.map(({ kind, word }) => ({
      name: `${kind} in the snapshot's merge order`,
      stored: { snapshot: { mergeOrder: [word] } },
    })),
  ])('refuses $name before any GitHub request', async ({ stored }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const on = await repositoryOn(runtime.db, server, seeded, API);
      const attemptId = await publishingAttempt(runtime.db, seeded, on, stored);
      stageOutput(store, attemptId, SETUP);
      const { run } = publisherOn(runtime.db, server, store);

      await run(seeded, attemptId);

      expect(server.received).toEqual([]);
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        status: 'failed',
        failure: 'secret_found',
      });
    });
  });

  // Fails if open skips the scan after check passed, or scans the snapshot
  // only after escaping Markdown.
  it.each(SECRET_WORDS)(
    'refuses $kind added after the publish check',
    async ({ word }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const server = await github();
        const store = createMemoryStore();
        const seeded = await seedWorkspace(runtime.db);
        const { attemptId, baseCommit } = await staged(
          runtime.db,
          server,
          store,
          seeded,
          API,
        );
        const { publish } = publisherOn(runtime.db, server, store);
        const data = {
          schemaVersion: 1 as const,
          orgId: seeded.orgId,
          workspaceId: seeded.workspaceId,
          attemptId,
        };
        expect(await publish.check(data)).toMatchObject({ kind: 'store' });
        await runtime.db
          .updateTable('sdk_setup_attempts')
          .set({ plan_snapshot: mergeOrderWith(word) })
          .where('id', '=', attemptId)
          .execute();

        const outcome = await publish.open(data, baseCommit);

        expect(server.writes()).toEqual([]);
        expect(outcome).toEqual({
          kind: 'ended',
          status: 'failed',
          failure: 'secret_found',
        });
        expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
          status: 'failed',
          failure: 'secret_found',
        });
      });
    },
  );
});

describe('running one repository again', () => {
  /** API and web each published once, PR #1 open on the plan's first branch. */
  async function publishedPair(runtime: {
    readonly db: DatabaseRuntime['db'];
  }) {
    const server = await github();
    const store = createMemoryStore();
    const seeded = await seedWorkspace(runtime.db);
    const { run } = publisherOn(runtime.db, server, store);
    const api = await staged(runtime.db, server, store, seeded, API);
    await run(seeded, api.attemptId);
    const web = await staged(runtime.db, server, store, seeded, WEB);
    await run(seeded, web.attemptId);
    const retry = (commits: readonly AgentCommit[] = SETUP) =>
      staged(runtime.db, server, store, seeded, API, commits, 2, api);
    return { server, store, seeded, run, api, web, retry };
  }

  // Fails if someone opens a second pull request while Agentrail's own is
  // open with only its commits, or lets one repository's retry change
  // another's attempt, branch or pull request (a state matched without its
  // repository would rewrite the other's address).
  it("updates Agentrail's own open pull request, and leaves the other repository alone", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, run, web, retry } = await publishedPair(runtime);
      const webBefore = await readAttempt(runtime.db, web.attemptId);
      const webHead = server.repositories
        .get(WEB.id)
        ?.refs.get(branchOf(seeded));
      const second = await retry([
        {
          message: 'Add traces again',
          files: { 'instrumentation.ts': 'retry\n' },
        },
      ]);

      const { result } = await run(seeded, second.attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_updated' });
      const api = server.repositories.get(API.id);
      expect(api?.pulls).toHaveLength(1);
      const head = api?.refs.get(branchOf(seeded)) ?? '';
      expect(server.filesAt(head)['instrumentation.ts']).toBe('retry\n');
      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        status: 'pr_updated',
        pr_number: 1,
        branch_name: branchOf(seeded),
        head_commit: head,
      });
      const webAfter = await readAttempt(runtime.db, web.attemptId);
      expect(webAfter).toMatchObject({
        status: webBefore.status,
        branch_name: webBefore.branch_name,
        head_commit: webBefore.head_commit,
        pr_number: webBefore.pr_number,
        pr_url: webBefore.pr_url,
        pr_state: webBefore.pr_state,
      });
      expect(server.repositories.get(WEB.id)?.refs.get(branchOf(seeded))).toBe(
        webHead,
      );
      expect(server.repositories.get(WEB.id)?.pulls).toHaveLength(1);
    });
  });

  // Fails if someone moves a branch whose head no attempt recorded, so a
  // person's commit is overwritten, or stops opening a new pull request
  // when one is (R5).
  it("opens a new pull request on a new branch when a person pushed to Agentrail's, and keeps their commit", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, run, retry } = await publishedPair(runtime);
      const theirs = server.push(
        API.id,
        branchOf(seeded),
        'Fix the start script',
      );
      const second = await retry();

      const { result } = await run(seeded, second.attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      const api = server.repositories.get(API.id);
      expect(api?.refs.get(branchOf(seeded))).toBe(theirs);
      expect(
        api?.pulls.map((pull) => [pull.number, pull.head, pull.state]),
      ).toEqual([
        [1, branchOf(seeded), 'open'],
        [2, branchOf(seeded, 2), 'open'],
      ]);
      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        pr_number: 2,
        branch_name: branchOf(seeded, 2),
      });
    });
  });

  // Fails if someone drops GitHub's head check at the move itself
  // (`setBranch` answering `head_changed`): a person's push between the
  // publish's read and the move would then be overwritten.
  it('passes over a branch a person pushed to between the read and the move', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, run, retry } = await publishedPair(runtime);
      const second = await retry();
      const refPath = `/repos/example-org/api/git/ref/heads/${branchOf(seeded)}`;
      let reads = 0;
      let theirs = '';
      server.beforeAnswer = (request) => {
        if (request.method !== 'GET' || request.path !== refPath) return;
        reads += 1;
        // The publish's own read, then the adapter's read just before the move.
        if (reads === 2)
          theirs = server.push(API.id, branchOf(seeded), 'A person');
      };

      const { result } = await run(seeded, second.attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      expect(theirs).not.toBe('');
      expect(server.repositories.get(API.id)?.refs.get(branchOf(seeded))).toBe(
        theirs,
      );
      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        branch_name: branchOf(seeded, 2),
        pr_number: 2,
      });
    });
  });

  // Fails if someone reuses the branch of a closed pull request instead of
  // the next new one.
  it('opens a new pull request on a new branch after the last was closed', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, run, api, retry } = await publishedPair(runtime);
      const pull = server.repositories.get(API.id)?.pulls[0];
      if (pull === undefined) throw new Error('no pull request');
      pull.state = 'closed';
      pull.updatedAt = '2026-11-29T13:00:00Z';
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ pr_state: 'closed', pr_state_at: new Date(pull.updatedAt) })
        .where('id', '=', api.attemptId)
        .execute();
      const second = await retry();

      const { result } = await run(seeded, second.attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        branch_name: branchOf(seeded, 2),
        pr_number: 2,
      });
    });
  });

  // Fails if someone drops the publish's own merged check: a pull request
  // merged on GitHub after the start, with no notice yet, would get another
  // branch and pull request beside the merged one.
  it('ends pr_merged when the pull request was merged after the start', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { server, seeded, run, api, retry } = await publishedPair(runtime);
      const pull = server.repositories.get(API.id)?.pulls[0];
      if (pull === undefined) throw new Error('no pull request');
      pull.state = 'closed';
      pull.merged = true;
      pull.updatedAt = '2026-11-29T13:00:00Z';
      const second = await retry();
      const writes = server.writes().length;

      await run(seeded, second.attemptId);

      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        status: 'failed',
        failure: 'pr_merged',
      });
      expect(await readAttempt(runtime.db, api.attemptId)).toMatchObject({
        pr_state: 'merged',
      });
      expect(server.writes()).toHaveLength(writes);
    });
  });
});

describe('the other pull requests of the plan', () => {
  // Fails if someone stops rewriting an open sibling's description when a
  // pull request opens later, so the first pull request never links the
  // second (HLD Q6 A).
  it("links a later pull request from the earlier one's description", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { run } = publisherOn(runtime.db, server, store);
      const api = await staged(runtime.db, server, store, seeded, API);
      const publicKey = `ajp_${'Q'.repeat(43)}`;
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ report: JSON.stringify({ ...REPORT, followUps: [publicKey] }) })
        .where('id', '=', api.attemptId)
        .execute();
      expect((await run(seeded, api.attemptId)).result).toMatchObject({
        status: 'pr_opened',
      });
      expect(server.repositories.get(API.id)?.pulls[0]?.body).not.toContain(
        'example-org/web',
      );
      const web = await staged(runtime.db, server, store, seeded, WEB);
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ plan_snapshot: mergeOrderWith(publicKey) })
        .where('id', '=', web.attemptId)
        .execute();

      const { result } = await run(seeded, web.attemptId);

      expect(result).toMatchObject({
        status: 'pr_opened',
        siblings: { rewritten: 1, failed: 0 },
      });
      expect(server.repositories.get(API.id)?.pulls[0]?.body).toContain(
        'example-org/web: https://github.example.com/example-org/web/pull/1 (open)',
      );
      expect(server.repositories.get(WEB.id)?.pulls[0]?.body).toContain(
        'example-org/api: https://github.example.com/example-org/api/pull/1 (open)',
      );
    });
  });

  // Fails if the rewrite skips scanning either stored document before
  // escaping Markdown, or ignores a match and writes the body anyway.
  it.each(
    SECRET_WORDS.flatMap(({ kind, word }) => [
      {
        kind,
        field: 'report',
        values: { report: JSON.stringify({ ...REPORT, followUps: [word] }) },
      },
      {
        kind,
        field: 'plan_snapshot',
        values: { plan_snapshot: mergeOrderWith(word) },
      },
    ]),
  )(
    'skips rewriting a sibling with $kind in its $field',
    async ({ values }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const server = await github();
        const store = createMemoryStore();
        const seeded = await seedWorkspace(runtime.db);
        const { run, problems } = publisherOn(runtime.db, server, store);
        const api = await staged(runtime.db, server, store, seeded, API);
        const first = await run(seeded, api.attemptId);
        expect(first.result).toMatchObject({
          kind: 'ended',
          status: 'pr_opened',
        });
        await runtime.db
          .updateTable('sdk_setup_attempts')
          .set(values)
          .where('id', '=', api.attemptId)
          .execute();
        const web = await staged(runtime.db, server, store, seeded, WEB);

        const { result } = await run(seeded, web.attemptId);

        expect(
          server
            .writes()
            .filter(
              (request) =>
                request.method === 'PATCH' &&
                request.path === '/repos/example-org/api/pulls/1',
            ),
        ).toEqual([]);
        expect(result).toMatchObject({
          kind: 'ended',
          status: 'pr_opened',
          siblings: { rewritten: 0, failed: 1 },
        });
        expect(
          problems.map(({ level, error, context }) => ({
            level,
            errorName: error.name,
            context,
          })),
        ).toEqual([
          {
            level: 'error',
            errorName: 'SdkSetupChangeRefusedError',
            context: {
              attemptId: api.attemptId,
              repository: API.fullName,
              pullRequest: 1,
            },
          },
        ]);
      });
    },
  );

  // Fails if a queued sibling refresh still asks GitHub to write after the
  // connection has ended.
  it('skips sibling rewrites after the connection ends', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { run, publish } = publisherOn(runtime.db, server, store);
      const api = await staged(runtime.db, server, store, seeded, API);
      const web = await staged(runtime.db, server, store, seeded, WEB);
      expect((await run(seeded, api.attemptId)).result).toMatchObject({
        status: 'pr_opened',
      });
      expect((await run(seeded, web.attemptId)).result).toMatchObject({
        status: 'pr_opened',
      });
      await runtime.db
        .updateTable('integration_connections')
        .set({ status: 'disconnected', ended_by_reason: 'removed_at_vendor' })
        .where('id', '=', seeded.connectionId)
        .execute();
      const requests = server.received.length;

      const result = await publish.refreshSiblings({
        schemaVersion: 1,
        orgId: seeded.orgId,
        workspaceId: seeded.workspaceId,
        attemptId: web.attemptId,
      });

      expect(server.received).toHaveLength(requests);
      expect(result).toEqual({ rewritten: 0, failed: 0 });
    });
  });
});

describe('when Inngest gives up', () => {
  // Fails if someone stops ending the attempt when the publish's retries run
  // out, so its repository stays live and cannot be run again until the
  // sweep's hour, or ends one that had already published.
  it('ends a publishing attempt publish_gave_up, and leaves a published one', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { giveUp, run } = publisherOn(runtime.db, server, store);
      const stuck = await staged(runtime.db, server, store, seeded, API);
      const published = await staged(runtime.db, server, store, seeded, WEB);
      await run(seeded, published.attemptId);
      const failure = (attemptId: string) =>
        giveUp(seeded, attemptId, {
          name: 'IntegrationReadUnavailableError',
          message: 'GitHub did not answer',
        });

      expect((await failure(stuck.attemptId)).result).toEqual({
        kind: 'publish_gave_up',
      });
      expect((await failure(published.attemptId)).result).toEqual({
        kind: 'moved_on',
      });

      expect(await readAttempt(runtime.db, stuck.attemptId)).toMatchObject({
        status: 'failed',
        failure: 'publish_gave_up',
      });
      expect(await readAttempt(runtime.db, published.attemptId)).toMatchObject({
        status: 'pr_opened',
      });
    });
  });
});

describe('more of the publish', () => {
  // Fails if someone re-reads only the latest pull request before the
  // merged check: an older attempt's pull request merged on GitHub with no
  // notice would get another branch and pull request beside it (W6-N6).
  it("ends pr_merged when an older attempt's pull request merged with no notice", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { run } = publisherOn(runtime.db, server, store);
      const first = await staged(runtime.db, server, store, seeded, API);
      await run(seeded, first.attemptId);
      server.push(API.id, branchOf(seeded), 'A person');
      const second = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
        SETUP,
        2,
        first,
      );
      await run(seeded, second.attemptId);
      expect(await readAttempt(runtime.db, second.attemptId)).toMatchObject({
        pr_number: 2,
      });
      const older = server.repositories.get(API.id)?.pulls[0];
      if (older === undefined) throw new Error('no pull request');
      older.state = 'closed';
      older.merged = true;
      older.updatedAt = '2026-11-29T13:00:00Z';
      const third = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
        SETUP,
        3,
        first,
      );
      const writes = server.writes().length;

      await run(seeded, third.attemptId);

      expect(await readAttempt(runtime.db, third.attemptId)).toMatchObject({
        status: 'failed',
        failure: 'pr_merged',
      });
      expect(server.writes()).toHaveLength(writes);
    });
  });

  // Fails if someone drops the bound on the branches one publish tries, or
  // lets it end other than as a publish given up: every branch name is
  // someone else's, and no retry frees one.
  it("gives up when every branch it may try holds someone else's commits", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId, baseCommit } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      const repository = server.repositories.get(API.id);
      for (let n = 1; n <= 20; n += 1) {
        repository?.refs.set(branchOf(seeded, n), baseCommit);
        server.push(
          API.id,
          branchOf(seeded, n),
          `A person's branch ${String(n)}`,
        );
      }
      const { run, giveUp } = publisherOn(runtime.db, server, store);

      const { error } = await run(seeded, attemptId);

      expect(error).toMatchObject({ name: 'SdkSetupBranchesTakenError' });
      expect(repository?.pulls).toEqual([]);
      const { result } = await giveUp(seeded, attemptId, {
        name: 'SdkSetupBranchesTakenError',
        message: "Every SDK setup branch tried holds someone else's commits",
      });
      expect(result).toEqual({ kind: 'publish_gave_up' });
    });
  });

  // Fails if someone opens a pull request for commits that undo each other:
  // the tree is the one the run cloned, so nothing changed.
  it('ends no_changes when the commits undo each other', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
        [
          { message: 'Add a file', files: { 'notes.md': 'draft\n' } },
          { message: 'Take it out again', files: { 'notes.md': null } },
        ],
      );
      const { run } = publisherOn(runtime.db, server, store);

      const { result } = await run(seeded, attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'no_changes' });
      expect(server.repositories.get(API.id)?.refs.has(branchOf(seeded))).toBe(
        false,
      );
      expect(server.repositories.get(API.id)?.pulls).toEqual([]);
    });
  });

  // Fails if someone breaks a batch boundary of the files (40 a step) or of
  // the commits (20 a step), so a file or a commit past one is lost or its
  // chain is cut; or stops writing a deletion.
  it('publishes every file and commit across batches, a deletion too', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { baseCommit } = server.addRepository({
        ...API,
        files: { 'package.json': '{}', 'old.ts': 'gone soon\n' },
      });
      const planRepositoryId = await addPlanRepository(runtime.db, seeded, {
        githubRepositoryId: API.id,
        fullName: API.fullName,
      });
      const attemptId = await publishingAttempt(runtime.db, seeded, {
        planRepositoryId,
        baseCommit,
      });
      const commits: AgentCommit[] = Array.from({ length: 21 }, (_, n) => ({
        message: `Step ${String(n)}`,
        files: {
          [`src/a-${String(n)}.ts`]: `a ${String(n)}\n`,
          [`src/b-${String(n)}.ts`]: `b ${String(n)}\n`,
        },
      }));
      commits.push({
        message: 'Remove the old file',
        files: { 'old.ts': null },
      });
      stageOutput(store, attemptId, commits);
      const { run } = publisherOn(runtime.db, server, store);

      const { result } = await run(seeded, attemptId);

      expect(result).toMatchObject({ kind: 'ended', status: 'pr_opened' });
      const head =
        server.repositories.get(API.id)?.refs.get(branchOf(seeded)) ?? '';
      expect(chainTo(server, head, baseCommit)).toHaveLength(22);
      const files = server.filesAt(head);
      expect(
        Object.keys(files).filter((path) => path.startsWith('src/')),
      ).toHaveLength(42);
      expect(files['src/b-20.ts']).toBe('b 20\n');
      expect(files['old.ts']).toBeUndefined();
    });
  });

  // Fails if someone lets a refused sibling rewrite fail the publish, or
  // rewrites a local run's pull request, which is the developer's.
  it("carries on past a refused sibling rewrite, and never rewrites a local run's pull request", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { run } = publisherOn(runtime.db, server, store);
      const api = await staged(runtime.db, server, store, seeded, API);
      await run(seeded, api.attemptId);
      const web = await repositoryOn(runtime.db, server, seeded, WEB);
      server.repositories.get(WEB.id)?.pulls.push({
        number: 1,
        head: 'their-setup',
        base: 'main',
        state: 'open',
        merged: false,
        draft: false,
        title: 'Agentrail',
        body: "The developer's own words",
        updatedAt: '2026-11-29T11:00:00Z',
      });
      await runtime.db
        .insertInto('sdk_setup_attempts')
        .values({
          org_id: seeded.orgId,
          workspace_id: seeded.workspaceId,
          plan_repository_id: web.planRepositoryId,
          attempt_number: 1,
          mode: 'local',
          status: 'reported',
          plan_snapshot: JSON.stringify(
            snapshotOf({
              planId: seeded.planId,
              planRepositoryId: web.planRepositoryId,
              githubRepositoryId: WEB.id,
              fullName: WEB.fullName,
            }),
          ),
          report: JSON.stringify(REPORT),
          pr_number: 1,
          pr_url: 'https://github.example.com/example-org/web/pull/1',
          pr_state: 'open',
          pr_state_at: new Date('2026-11-29T11:00:00Z'),
          created_by: seeded.userId,
        })
        .execute();
      server.refuse = (request) =>
        request.method === 'PATCH' &&
        request.path === '/repos/example-org/api/pulls/1';
      const cli = await staged(runtime.db, server, store, seeded, {
        id: 4003,
        fullName: 'example-org/cli',
      });

      const { result } = await run(seeded, cli.attemptId);

      expect(result).toMatchObject({
        kind: 'ended',
        status: 'pr_opened',
        siblings: { rewritten: 0, failed: 1 },
      });
      expect(server.repositories.get(WEB.id)?.pulls[0]?.body).toBe(
        "The developer's own words",
      );
      expect(
        server.received.filter((request) =>
          request.path.startsWith('/repos/example-org/web/pulls'),
        ),
      ).toEqual([]);
    });
  });

  // Fails if someone drops the workspace from the recorded-head lookup: a
  // head another workspace of the organization wrote for the same GitHub
  // repository would read as Agentrail's own here, and the branch would
  // move over it.
  it("treats a head another workspace recorded as someone else's", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const seeded = await seedWorkspace(runtime.db);
      const { attemptId, baseCommit } = await staged(
        runtime.db,
        server,
        store,
        seeded,
        API,
      );
      server.repositories.get(API.id)?.refs.set(branchOf(seeded), baseCommit);
      const theirs = server.push(API.id, branchOf(seeded), 'Another workspace');
      const other = await seedSiblingWorkspace(runtime.db, seeded);
      const otherRepository = await addPlanRepository(runtime.db, other, {
        githubRepositoryId: API.id,
        fullName: API.fullName,
      });
      const recorded = await insertAttempt(runtime.db, other, otherRepository, {
        status: 'failed',
      });
      await runtime.db
        .updateTable('sdk_setup_attempts')
        .set({ head_commit: theirs, base_commit: baseCommit })
        .where('id', '=', recorded)
        .execute();
      const { run } = publisherOn(runtime.db, server, store);

      await run(seeded, attemptId);

      expect(server.repositories.get(API.id)?.refs.get(branchOf(seeded))).toBe(
        theirs,
      );
      expect(await readAttempt(runtime.db, attemptId)).toMatchObject({
        status: 'pr_opened',
        branch_name: branchOf(seeded, 2),
      });
    });
  });

  // Fails if someone removes the `workspace.deleted_at is null` or
  // `organization.status = 'active'` filter from `findAttemptToPublish`:
  // publishing would still proceed to GitHub for a disabled organization or
  // soft-deleted workspace.
  it('returns moved_on without touching GitHub when the organization is disabled or the workspace is deleted', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const server = await github();
      const store = createMemoryStore();
      const { run } = publisherOn(runtime.db, server, store);

      const disabled = await seedWorkspace(runtime.db);
      const disabledAttempt = await staged(
        runtime.db,
        server,
        store,
        disabled,
        API,
      );
      await runtime.db
        .updateTable('organizations')
        .set({ status: 'disabled' })
        .where('id', '=', disabled.orgId)
        .execute();

      const deleted = await seedWorkspace(runtime.db);
      const deletedAttempt = await staged(
        runtime.db,
        server,
        store,
        deleted,
        WEB,
      );
      await runtime.db
        .updateTable('workspaces')
        .set({
          deleted_at: new Date('2026-11-29T12:00:00Z'),
          deleted_by: deleted.userId,
        })
        .where('id', '=', deleted.workspaceId)
        .execute();

      const disabledResult = await run(disabled, disabledAttempt.attemptId);
      const deletedResult = await run(deleted, deletedAttempt.attemptId);

      expect(disabledResult.result).toEqual({ kind: 'moved_on' });
      expect(deletedResult.result).toEqual({ kind: 'moved_on' });
      expect(server.received).toEqual([]);
    });
  });
});
