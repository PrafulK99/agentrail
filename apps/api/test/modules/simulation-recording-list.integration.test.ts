import { sql, type DatabaseExecutor } from '@agentrail/db';
import {
  simulationExecutionListQuerySchema,
  simulationExecutionPageQuerySchema,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { createSimulationRunListService } from '../../src/modules/simulations/run-list-service.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  insertQueuedRun,
  storedRecordParts,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

const startedAt = new Date('2026-11-17T09:00:00Z');
const video = 'browser/video.mp4';

type Run = Awaited<ReturnType<typeof insertQueuedRun>>['run'];

async function fixture(db: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(db);
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
  };
  const list = createSimulationRunListService({ database: db });
  const context = memberContextFor(graph);

  return {
    scope,
    async run(
      prompt: string,
      timeMs = 0,
      overrides: Partial<typeof scope> = {},
    ) {
      const { run } = await insertQueuedRun(db, {
        ...scope,
        ...overrides,
        createdAt: new Date(startedAt.getTime() + timeMs),
      });
      await db
        .updateTable('simulation_runs')
        .set({ prompt_text: prompt })
        .where('id', '=', run.id)
        .execute();
      return run;
    },
    page(query: Parameters<typeof list.page>[2]) {
      return list.page(
        context,
        scope.workspaceId,
        simulationExecutionPageQuerySchema.parse(query),
      );
    },
    cursorPage(query: Parameters<typeof list.list>[2]) {
      return list.list(
        context,
        scope.workspaceId,
        simulationExecutionListQuerySchema.parse(query),
      );
    },
  };
}

async function attempt(
  db: DatabaseExecutor,
  run: Run,
  number: number,
  durationMs: number | null,
  scope: Pick<Run, 'org_id' | 'workspace_id'> = run,
) {
  const endedAt =
    durationMs === null ? null : new Date(startedAt.getTime() + durationMs);
  return db
    .insertInto('simulation_executions')
    .values({
      org_id: scope.org_id,
      workspace_id: scope.workspace_id,
      run_id: run.id,
      attempt: number,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: startedAt,
      ending: endedAt === null ? null : 'finished',
      ending_cause: endedAt === null ? null : 'ended',
      closed_by: endedAt === null ? null : 'runner',
      record_prefix: `records/${run.id}/attempt-${number}/`,
      record_parts: endedAt === null ? null : storedRecordParts,
      started_at: startedAt,
      ended_at: endedAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

type Attempt = Awaited<ReturnType<typeof attempt>>;

async function artifact(
  db: DatabaseExecutor,
  execution: Attempt,
  path = video,
  scope: Pick<Attempt, 'org_id' | 'workspace_id' | 'run_id'> = execution,
  kind: 'browser' | 'session' = 'browser',
) {
  await db
    .insertInto('simulation_artifacts')
    .values({
      org_id: scope.org_id,
      workspace_id: scope.workspace_id,
      run_id: scope.run_id,
      execution_id: execution.id,
      kind,
      storage_key: execution.record_prefix + path,
      byte_count: '100',
      sha256: 'a'.repeat(64),
    })
    .execute();
}

async function finish(db: DatabaseExecutor, execution: Attempt) {
  await db
    .updateTable('simulation_runs')
    .set({
      state: 'ended',
      ...endedRunFingerprints,
      ending: 'finished',
      ending_cause: 'ended',
      ended_at: execution.ended_at,
      current_execution_id: execution.id,
    })
    .where('id', '=', execution.run_id)
    .execute();
}

const browserPage = { recording: 'browser', page: 1, pageSize: 20 } as const;

describe('Northwind’s browser replay list', () => {
  // Fails if someone pages or counts unrecorded runs.
  it('filters before counting and before numbered or cursor paging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const old = await northwind.run('Older recorded run');
      await artifact(db, await attempt(db, old, 1, 100));
      await northwind.run('Unrecorded run between recordings', 1);
      const recent = await northwind.run('Newer recorded run', 2);
      await artifact(db, await attempt(db, recent, 1, 100));
      const newest = await northwind.run('Newest unrecorded run', 3);
      const first = await northwind.page({ ...browserPage, pageSize: 1 });
      const second = await northwind.page({
        ...browserPage,
        page: 2,
        pageSize: 1,
      });
      expect([first.total, second.total]).toEqual([2, 2]);
      expect(first.items.map((item) => item.runId)).toEqual([recent.id]);
      expect(second.items.map((item) => item.runId)).toEqual([old.id]);

      const cursorPage = await northwind.cursorPage({
        recording: 'browser',
        limit: 1,
      });
      expect(cursorPage.items.map((item) => item.runId)).toEqual([recent.id]);
      expect(cursorPage.nextCursor).not.toBeNull();
      if (cursorPage.nextCursor === null)
        throw new Error('Expected another page');
      const last = await northwind.cursorPage({
        recording: 'browser',
        limit: 1,
        cursor: cursorPage.nextCursor,
      });
      expect(last.items.map((item) => item.runId)).toEqual([old.id]);
      expect(last.nextCursor).toBeNull();

      const unfiltered = await northwind.page({ page: 1, pageSize: 1 });
      expect(unfiltered.total).toBe(4);
      expect(unfiltered.items[0]).toMatchObject({ runId: newest.id });
      expect(unfiltered.items[0]).not.toHaveProperty('recording');
    });
  });

  // Fails if someone accepts any browser file, a video in a different prefix,
  // or a file at the correct key with a different artifact kind.
  it('qualifies only the browser video at the exact attempt key', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const pages = await attempt(
        db,
        await northwind.run('Browser logs'),
        1,
        100,
      );
      await artifact(db, pages, 'browser/pages.jsonl');
      await artifact(db, pages, 'browser/cdp-commands.jsonl');
      const wrongPrefix = await attempt(
        db,
        await northwind.run('Nested video'),
        1,
        100,
      );
      await artifact(db, wrongPrefix, 'other/browser/video.mp4');
      const wrongKind = await attempt(
        db,
        await northwind.run('Session artifact'),
        1,
        100,
      );
      await artifact(db, wrongKind, video, wrongKind, 'session');
      expect(await northwind.page(browserPage)).toMatchObject({
        total: 0,
        items: [],
      });
    });
  });

  // Fails if someone joins only the current attempt or sorts attempts ascending.
  it('returns the latest recorded attempt, including after an unrecorded retry', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const run = await northwind.run('Verify a domain');
      await artifact(db, await attempt(db, run, 1, 1250));
      const retry = await attempt(db, run, 2, 2490);
      await finish(db, retry);
      const expected = async () => (await northwind.page(browserPage)).items;
      expect(await expected()).toMatchObject([
        { runId: run.id, recording: { attemptNumber: 1, durationMs: 1250 } },
      ]);
      await artifact(db, retry);
      expect(await expected()).toMatchObject([
        { runId: run.id, recording: { attemptNumber: 2, durationMs: 2490 } },
      ]);
    });
  });

  // Fails if someone reads the timeline from the current attempt instead of the video attempt.
  it('returns the stored timeline for the selected video attempt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const run = await northwind.run('Verify a Northwind domain');
      const recorded = await attempt(db, run, 1, 2500);
      const summary = {
        pageCount: 1,
        endedOn: 'northwind.example.com/domains',
        segments: [
          {
            label: 'northwind.example.com/domains',
            kind: 'browser',
            durationSeconds: 2.5,
            share: 1,
            failed: false,
          },
        ],
      };
      await db
        .updateTable('simulation_executions')
        .set({
          recording_summary: JSON.stringify({ status: 'ready', ...summary }),
        })
        .where('org_id', '=', recorded.org_id)
        .where('workspace_id', '=', recorded.workspace_id)
        .where('id', '=', recorded.id)
        .execute();
      await artifact(db, recorded);
      await finish(db, await attempt(db, run, 2, 3000));

      expect((await northwind.page(browserPage)).items[0]).toMatchObject({
        recording: { attemptNumber: 1, durationMs: 2500 },
        recordingSummary: summary,
      });
      expect(
        (await northwind.page({ page: 1, pageSize: 20 })).items[0],
      ).not.toHaveProperty('recordingSummary');
    });
  });

  // Fails if someone substitutes zero for missing timestamps.
  it('returns null duration for an open attempt or a missing start', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const run = await northwind.run('Send a test email');
      const open = await attempt(db, run, 1, null);
      await artifact(db, open);
      // The migrated schema requires started_at. Loosen it only in this
      // test's private clone to exercise the read contract for a missing start.
      await sql`alter table simulation_executions alter column started_at drop not null`.execute(
        db,
      );
      const missingStart = await attempt(
        db,
        await northwind.run('Check an email', 1),
        1,
        1250,
      );
      await db
        .updateTable('simulation_executions')
        .set({ started_at: sql<Date>`null` })
        .where('id', '=', missingStart.id)
        .execute();
      await artifact(db, missingStart);
      expect((await northwind.page(browserPage)).items).toMatchObject([
        {
          runId: missingStart.run_id,
          recording: { attemptNumber: 1, durationMs: null },
        },
        { runId: run.id, recording: { attemptNumber: 1, durationMs: null } },
      ]);
    });
  });

  // Fails if someone drops the prompt or status filter on the replay page.
  it('composes recording, prompt and status filters', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const matching = await northwind.run('Send an email');
      const differentPrompt = await northwind.run('Verify a domain');
      for (const run of [matching, differentPrompt]) {
        const recorded = await attempt(db, run, 1, 100);
        await artifact(db, recorded);
        await finish(db, recorded);
      }
      await artifact(
        db,
        await attempt(db, await northwind.run('Send a test email'), 1, 100),
      );

      const page = await northwind.page({
        ...browserPage,
        q: 'email',
        status: 'finished',
      });
      expect(page.total).toBe(1);
      expect(page.items.map((item) => item.runId)).toEqual([matching.id]);
    });
  });

  // Fails if someone removes either tenant column from the run filter,
  // attempt correlation, or artifact correlation, or ignores either link ID.
  it('keeps runs, attempts and artifacts inside their tenant and linkage', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const northwind = await fixture(db);
      const other = await insertActiveOrganizationGraph(db);
      const sibling = await workspaceBuilder(northwind.scope).insert(db);
      const visible = await northwind.run('Local recorded run');
      await artifact(db, await attempt(db, visible, 1, 100));

      // The composite FKs normally reject these mismatches. Drop them only
      // in this private clone so the query predicates are tested independently.
      await sql`alter table simulation_runs drop constraint simulation_runs_workspace_fkey`.execute(
        db,
      );
      await sql`alter table simulation_executions drop constraint simulation_executions_run_fkey`.execute(
        db,
      );
      await sql`alter table simulation_artifacts drop constraint simulation_artifacts_execution_fkey`.execute(
        db,
      );

      for (const foreignScope of [
        {
          org_id: other.organization.id,
          workspace_id: northwind.scope.workspaceId,
        },
        { org_id: northwind.scope.orgId, workspace_id: sibling.id },
      ]) {
        const foreignRun = await northwind.run('Foreign recorded run', 0, {
          orgId: foreignScope.org_id,
          workspaceId: foreignScope.workspace_id,
        });
        await artifact(db, await attempt(db, foreignRun, 1, 100));
        const foreignAttempt = await northwind.run('Run with foreign attempt');
        await artifact(
          db,
          await attempt(db, foreignAttempt, 1, 100, foreignScope),
        );
        const foreignArtifact = await attempt(
          db,
          await northwind.run('Run with foreign artifact'),
          1,
          100,
        );
        await artifact(db, foreignArtifact, video, {
          ...foreignScope,
          run_id: foreignArtifact.run_id,
        });
      }

      const wrongRun = await attempt(
        db,
        await northwind.run('Artifact with wrong run ID'),
        1,
        100,
      );
      await artifact(db, wrongRun, video, { ...wrongRun, run_id: visible.id });
      const wrongAttempt = await attempt(
        db,
        await northwind.run('Artifact with wrong execution ID'),
        1,
        100,
      );
      await artifact(db, { ...wrongAttempt, id: wrongRun.id });

      const page = await northwind.page(browserPage);
      expect(page.total).toBe(1);
      expect(page.items.map((item) => item.runId)).toEqual([visible.id]);
    });
  });
});
