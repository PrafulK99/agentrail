import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { readAnalyticsContext } from '../../src/modules/simulation-analytics/context-repository.js';
import { createSimulationRunListService } from '../../src/modules/simulations/run-list-service.js';
import { createSimulationRunSummaryService } from '../../src/modules/simulations/run-summary-service.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  endedRunFingerprints,
  insertQueuedRun,
  insertWorkflowVersion,
  storedRecordParts,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

/**
 * The Executions table pages Mailer's runs by number. Four runs were launched
 * in the same instant, two from `github.com/mailer/app`, one from
 * `github.com/mailer/docs` and one from an empty project; a sibling workspace
 * holds a run of its own.
 */
describe('the Executions table', () => {
  // Fails if the count drops a filter the rows apply (rows and total would
  // disagree), the order loses its tie-break on id (runs launched in one
  // instant would repeat across pages), the prompt search treats `%` or `_`
  // as wildcards, the table reads the sibling workspace's run, or the runs
  // summary the page's counts come from stops applying the same repository
  // and prompt filters.
  it('counts exactly the runs its filters match, and pages them without overlap', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const orgId = graph.organization.id;
      const workspaceId = graph.workspace.id;
      const createdBy = graph.user.id;
      const createdAt = new Date('2026-11-17T09:00:00Z');
      const runs: Record<string, string> = {};
      for (const [key, prompt, repositoryUrl] of [
        ['send', 'Send an email with Mailer', 'https://github.com/mailer/app'],
        ['test', 'Send a 100% test email', 'https://github.com/mailer/app'],
        ['audience', 'Create an audience', 'https://github.com/mailer/docs'],
        ['domain', 'Verify a sending_domain', null],
      ] as const) {
        const { run } = await insertQueuedRun(db, {
          orgId,
          workspaceId,
          createdBy,
          createdAt,
        });
        await db
          .updateTable('simulation_runs')
          .set({
            prompt_text: prompt,
            repository_url: repositoryUrl,
            repository_revision: repositoryUrl === null ? null : 'main',
          })
          .where('id', '=', run.id)
          .execute();
        runs[key] = run.id;
      }
      const sibling = await workspaceBuilder({
        orgId,
        createdBy,
      }).insert(db);
      await insertQueuedRun(db, {
        orgId,
        workspaceId: sibling.id,
        createdBy,
        createdAt,
      });

      const context = memberContextFor(graph);
      const list = createSimulationRunListService({ database: db });
      const summary = createSimulationRunSummaryService({ database: db });

      const pages = await Promise.all(
        [1, 2, 3, 4, 5].map((page) =>
          list.page(context, workspaceId, { page, pageSize: 1 }),
        ),
      );
      expect(pages.map((page) => page.total)).toEqual([4, 4, 4, 4, 4]);
      // Launched in one instant, the runs are told apart by id, newest id
      // first, so each page holds the next one and none repeats.
      expect(
        pages.flatMap((page) => page.items.map((item) => item.runId)),
      ).toEqual(Object.values(runs).sort().reverse());

      for (const [filters, expected] of [
        [{ q: 'EMAIL' }, ['send', 'test']],
        [{ q: '100%' }, ['test']],
        [{ q: '0%' }, ['test']],
        [{ q: 'd_m' }, []],
        [{ q: 'sending_domain' }, ['domain']],
        [{ repository: 'https://github.com/mailer/app' }, ['send', 'test']],
        [{ repository: 'none' }, ['domain']],
        [
          { repository: 'https://github.com/mailer/app', q: 'mailer' },
          ['send'],
        ],
        [{ status: 'waiting' }, ['send', 'test', 'audience', 'domain']],
        [{ status: 'failed', q: 'email' }, []],
      ] as const) {
        const label = JSON.stringify(filters);
        const first = await list.page(context, workspaceId, {
          ...filters,
          page: 1,
          pageSize: 1,
        });
        expect(first.total, label).toBe(expected.length);
        const all = await list.page(context, workspaceId, {
          ...filters,
          page: 1,
          pageSize: 50,
        });
        expect(all.items.map((item) => item.runId).sort(), label).toEqual(
          expected.map((key) => runs[key]).sort(),
        );
        if (!('status' in filters)) {
          const counted = await summary.summarize(
            context,
            workspaceId,
            filters,
          );
          expect(counted.runs, label).toBe(expected.length);
        }
      }
    });
  });
});

/**
 * Northwind's Executions date menu, as the list query takes it: from
 * 2026-09-20 inclusive to 2026-09-27 exclusive.
 *
 *   queued at the first instant of the window
 *   queued one minute before it
 *   queued a week earlier, then claimed on 21 Sep
 *   queued on 21 Sep, then claimed at the window's end
 *
 * and one run of another workspace of the same organization, queued inside
 * the window.
 */

const FROM = '2026-09-20T00:00:00.000Z';
const TO = '2026-09-27T00:00:00.000Z';

async function finish(
  executor: DatabaseExecutor,
  run: { id: string; org_id: string; workspace_id: string },
  startedAt: Date,
) {
  const execution = await executor
    .insertInto('simulation_executions')
    .values({
      org_id: run.org_id,
      workspace_id: run.workspace_id,
      run_id: run.id,
      attempt: 1,
      runner_id: 'runner-a/boot-1',
      lease_expires_at: startedAt,
      ending: 'finished',
      ending_cause: 'ended',
      agent_reported_version: null,
      repository_commit: null,
      record_prefix: null,
      record_parts: storedRecordParts,
      closed_by: 'runner',
      started_at: startedAt,
      ended_at: startedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .updateTable('simulation_runs')
    .set({
      state: 'ended',
      ...endedRunFingerprints,
      ending: 'finished',
      ending_cause: 'ended',
      ended_at: startedAt,
      current_execution_id: execution.id,
    })
    .where('id', '=', run.id)
    .execute();
}

describe('the executions date window', () => {
  // Fails if the window is dropped, if it uses when the run was queued for a
  // run that has started, or if a waiting run is judged by an attempt it
  // does not have.
  it('keeps a run by when it counts as having run, and only this workspace', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const orgId = graph.organization.id;
      const workspaceId = graph.workspace.id;
      const createdBy = graph.user.id;
      const queuedAtStart = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt: new Date(FROM),
      });
      const queuedBefore = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt: new Date('2026-09-19T23:59:00.000Z'),
      });
      const claimedInside = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt: new Date('2026-09-13T00:00:00.000Z'),
      });
      await finish(db, claimedInside.run, new Date('2026-09-21T12:00:00.000Z'));
      const claimedAtEnd = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt: new Date('2026-09-21T12:00:00.000Z'),
      });
      await finish(db, claimedAtEnd.run, new Date(TO));

      const other = await workspaceBuilder({
        orgId,
        createdBy,
      }).insert(db);
      await insertQueuedRun(db, {
        orgId,
        workspaceId: other.id,
        createdBy,
        createdAt: new Date('2026-09-21T12:00:00.000Z'),
      });

      const list = createSimulationRunListService({ database: db });
      const context = memberContextFor(graph);
      const windowed = await list.list(context, workspaceId, {
        limit: 50,
        from: FROM,
        to: TO,
      });
      expect(windowed.items.map((item) => item.runId)).toEqual([
        queuedAtStart.run.id,
        claimedInside.run.id,
      ]);

      const all = await list.list(context, workspaceId, { limit: 50 });
      expect(all.items.map((item) => item.runId)).toEqual([
        claimedAtEnd.run.id,
        queuedAtStart.run.id,
        queuedBefore.run.id,
        claimedInside.run.id,
      ]);
    });
  });
});

/**
 * Gate runs prove a workflow before its asks run; the workflow row links to
 * them. Mailer's workspace holds one run of its own, from
 * `github.com/mailer/app` on one agent/model, and one gate run, from
 * `github.com/mailer/gate` on another: only the first may reach the
 * Executions list, its filters, the runs summary or Analytics' filters.
 */
describe('gate runs in the lists a customer reads', () => {
  // Fails if someone removes the gate exclusion from the Executions list,
  // either of its filter-option queries, the runs summary, or Analytics'
  // agent/model options.
  it('leaves them out of Executions, its filters, the summary and Analytics', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const orgId = graph.organization.id;
      const workspaceId = graph.workspace.id;
      const createdBy = graph.user.id;
      const createdAt = new Date('2026-11-10T03:27:55Z');
      const shown = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt,
        repositoryUrl: 'https://github.com/mailer/app',
        repositoryRevision: 'main',
      });
      const gate = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy,
        createdAt,
        repositoryUrl: 'https://github.com/mailer/gate',
        repositoryRevision: 'main',
      });
      const links = await insertWorkflowVersion(db, {
        orgId,
        workspaceId,
        content: {},
      });
      await db
        .updateTable('simulation_runs')
        .set({
          run_kind: 'gate',
          product_key: 'payouts',
          gate_run: 'known_good',
          workflow_version_id: links.workflowVersionId,
          brand_vault_version_id: links.brandVaultVersionId,
        })
        .where('id', '=', gate.run.id)
        .execute();

      const context = memberContextFor(graph);
      const list = createSimulationRunListService({ database: db });
      const listed = await list.list(context, workspaceId, { limit: 50 });
      expect(listed.items.map((item) => item.runId)).toEqual([shown.run.id]);
      const page = await list.page(context, workspaceId, {
        page: 1,
        pageSize: 50,
      });
      expect([page.total, page.items.map((item) => item.runId)]).toEqual([
        1,
        [shown.run.id],
      ]);
      expect(await list.repositories(context, workspaceId)).toEqual({
        items: ['https://github.com/mailer/app'],
      });
      const pairs = await list.agentModels(context, workspaceId);
      expect(pairs.items.map((item) => item.id)).toEqual([shown.model.id]);

      const summary = await createSimulationRunSummaryService({
        database: db,
      }).summarize(context, workspaceId, {});
      expect(summary.runs).toBe(1);

      const analytics = await readAnalyticsContext(db, {
        orgId,
        workspaceId,
        half: 'preference',
        endings: ['finished'],
        mcpSetting: 'found',
      });
      expect(analytics.pairs.map((pair) => pair.id)).toEqual([shown.model.id]);
    });
  });
});
