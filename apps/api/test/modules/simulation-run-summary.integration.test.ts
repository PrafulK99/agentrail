import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createSimulationRunSummaryService } from '../../src/modules/simulations/run-summary-service.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertQueuedRun,
  simulationRunBuilder,
  storedRecordParts,
  endedRunFingerprints,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

/**
 * The runs summary against a real migrated database. Northwind Coffee's
 * workspace, three weeks of September 2026, every count known:
 *
 *   week of 7 Sep   r1 finished, two attempts that spent $1.10 and $2.20
 *                   r2 could not start, no spend
 *   week of 14 Sep  no runs
 *   week of 21 Sep  r3 agent failed, one priced call and one with no price
 *                   r4 waiting, on a second agent model
 *
 * and another workspace of the same organization, whose finished run and its
 * $9.99 must never be counted.
 */

type Ending = 'finished' | 'could_not_start' | 'agent_failed';

/** Ends a run after its attempts, each with its calls' costs (null: no price). */
async function endRun(
  executor: DatabaseExecutor,
  run: { id: string; org_id: string; workspace_id: string; created_at: Date },
  ending: Ending,
  attempts: readonly (readonly (string | null)[])[],
) {
  let last: string | undefined;
  for (const [index, calls] of attempts.entries()) {
    const execution = await executor
      .insertInto('simulation_executions')
      .values({
        org_id: run.org_id,
        workspace_id: run.workspace_id,
        run_id: run.id,
        attempt: index + 1,
        runner_id: 'runner-a/boot-1',
        lease_expires_at: run.created_at,
        ending: index === attempts.length - 1 ? ending : 'interrupted',
        ending_cause: 'ended',
        agent_reported_version: null,
        repository_commit: null,
        record_prefix: null,
        record_parts: storedRecordParts,
        closed_by: 'runner',
        started_at: run.created_at,
        ended_at: run.created_at,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    last = execution.id;
    for (const [call, cost] of calls.entries()) {
      await executor
        .insertInto('simulation_execution_usage')
        .values({
          org_id: run.org_id,
          workspace_id: run.workspace_id,
          run_id: run.id,
          execution_id: execution.id,
          provider: 'anthropic',
          model: `model-${String(call)}`,
          input_tokens: '1000',
          output_tokens: '100',
          cache_read_tokens: '0',
          cache_write_tokens: '0',
          provider_calls: 1,
          cost,
        })
        .execute();
    }
  }
  await executor
    .updateTable('simulation_runs')
    .set({
      state: 'ended',
      ...endedRunFingerprints,
      ending,
      ending_cause: 'ended',
      ended_at: run.created_at,
      current_execution_id: last ?? null,
    })
    .where('id', '=', run.id)
    .execute();
}

async function seed(executor: DatabaseExecutor) {
  const graph = await insertActiveOrganizationGraph(executor);
  const orgId = graph.organization.id;
  const workspaceId = graph.workspace.id;
  const createdBy = graph.user.id;
  const first = await insertQueuedRun(executor, {
    orgId,
    workspaceId,
    createdBy,
    createdAt: new Date('2026-09-08T10:00:00Z'),
  });
  const sameModel = (createdAt: string) =>
    simulationRunBuilder({
      orgId,
      workspaceId,
      createdBy,
      agentId: first.agent.id,
      agentName: first.agent.name,
      agentImageDigest: first.agent.image_digest,
      agentModelId: first.model.id,
      provider: first.model.provider,
      model: first.model.model,
      createdAt: new Date(createdAt),
    }).insert(executor);
  await endRun(executor, first.run, 'finished', [['1.10'], ['2.20']]);
  await endRun(
    executor,
    await sameModel('2026-09-09T10:00:00Z'),
    'could_not_start',
    [[]],
  );
  await endRun(
    executor,
    await sameModel('2026-09-22T10:00:00Z'),
    'agent_failed',
    [['0.40', null]],
  );
  const waiting = await insertQueuedRun(executor, {
    orgId,
    workspaceId,
    createdBy,
    createdAt: new Date('2026-09-23T10:00:00Z'),
  });

  const other = await workspaceBuilder({ orgId, createdBy }).insert(executor);
  const elsewhere = await insertQueuedRun(executor, {
    orgId,
    workspaceId: other.id,
    createdBy,
    createdAt: new Date('2026-09-08T11:00:00Z'),
  });
  await endRun(executor, elsewhere.run, 'finished', [['9.99']]);

  return { graph, workspaceId, first, waiting };
}

const SEPTEMBER = {
  from: '2026-09-07T00:00:00.000Z',
  to: '2026-09-28T00:00:00.000Z',
};

describe('the runs summary', () => {
  // Fails if someone sums only each run's current attempt (r1 would be
  // $2.20), adds a run with an unpriced call into the dollars, drops the
  // workspace filter (the other workspace's $9.99 and run), or stops filling
  // a week with no runs.
  it('counts runs by status and spend over every attempt, per week and per agent model', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { graph, workspaceId, first, waiting } = await seed(runtime.db);
      const summary = createSimulationRunSummaryService({
        database: runtime.db,
      });
      const context = memberContextFor(graph);

      const weekly = await summary.summarize(context, workspaceId, {
        ...SEPTEMBER,
        interval: 'week',
      });
      expect(weekly).toMatchObject({
        runs: 4,
        statuses: {
          waiting: 1,
          running: 0,
          finished: 1,
          failed: 1,
          timed_out: 0,
          couldnt_start: 1,
          interrupted: 0,
        },
        spend: {
          usd: '3.3',
          pricedRuns: 1,
          unpricedRuns: 1,
          tokensIn: '4000',
        },
      });
      expect(
        weekly.periods?.map((period) => [period.period, period.runs]),
      ).toEqual([
        ['2026-09-07T00:00:00.000Z', 2],
        ['2026-09-14T00:00:00.000Z', 0],
        ['2026-09-21T00:00:00.000Z', 2],
      ]);

      const byModel = await summary.summarize(context, workspaceId, {
        ...SEPTEMBER,
        groupBy: 'agent_model',
      });
      expect(
        byModel.groups
          ?.map((group) => [group.key, group.runs])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ).toEqual(
        [
          [first.model.id, 3],
          [waiting.model.id, 1],
        ].sort(([a], [b]) => String(a).localeCompare(String(b))),
      );
      expect(byModel.groups?.reduce((sum, group) => sum + group.runs, 0)).toBe(
        byModel.runs,
      );
    });
  });

  // Fails if summarizeRuns filters by created_at instead of the attempt's
  // started_at for runs that have already left the queue.
  it('counts a run queued before the window when its attempt started inside it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const graph = await insertActiveOrganizationGraph(db);
      const orgId = graph.organization.id;
      const workspaceId = graph.workspace.id;
      const queuedEarlier = await insertQueuedRun(db, {
        orgId,
        workspaceId,
        createdBy: graph.user.id,
        createdAt: new Date('2026-09-13T10:00:00Z'),
      });
      await endRun(
        db,
        {
          ...queuedEarlier.run,
          created_at: new Date('2026-09-21T12:00:00Z'),
        },
        'finished',
        [['0.50']],
      );

      const summary = createSimulationRunSummaryService({ database: db });
      const result = await summary.summarize(
        memberContextFor(graph),
        workspaceId,
        {
          from: '2026-09-20T00:00:00.000Z',
          to: '2026-09-27T00:00:00.000Z',
          interval: 'week',
        },
      );
      expect(result.runs).toBe(1);
      expect(result.statuses.finished).toBe(1);
      expect(result.periods?.map((p) => [p.period, p.runs])).toEqual([
        ['2026-09-14T00:00:00.000Z', 0],
        ['2026-09-21T00:00:00.000Z', 1],
      ]);
    });
  });
});
