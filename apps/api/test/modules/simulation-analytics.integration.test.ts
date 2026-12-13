import type { SimulationOutcome } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createSimulationAnalyticsService } from '../../src/modules/simulation-analytics/index.js';
import { KIND_VERSIONS } from '../../src/modules/simulation-judging/catalogue.js';
import { phaseTotals } from '../../src/modules/simulation-judging/judged-phases.js';
import { writePhaseResult } from '../../src/modules/simulation-judging/judging-repository.js';
import type { JudgmentRows } from '../../src/modules/simulation-judging/judgment-rows.js';
import {
  chose,
  day,
  insertEndedRun,
  insertPair,
  insertMailer,
  insertScenario,
  judged,
  outcome,
  point,
  window,
} from '../support/analytics-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import * as judgedRuns from '../support/judged-runs.js';

const analytics = createSimulationAnalyticsService();

/** An outcome with its step counts: steps touching the product, after a dead end, repeated. */
function ran(
  value: SimulationOutcome,
  steps: number,
  dead: number,
  repeated: number,
): JudgmentRows {
  return {
    coverage: [
      judged('outcome'),
      judged('product_touching_steps'),
      judged('steps_after_dead_end'),
      judged('repeated_steps'),
    ],
    dataPoints: [
      point('outcome', { outcome: value }),
      point('product_touching_steps', { count: steps }),
      point('steps_after_dead_end', { count: dead }),
      point('repeated_steps', { count: repeated }),
    ],
    failures: [],
  };
}

describe('steps and tokens', () => {
  // Fails if someone takes the steps median over runs that did not get it
  // done, divides tokens by reached runs instead of done runs, or reads a
  // pair with no usage rows as zero tokens.
  it('reads steps and tokens over finished jobs, and says when an agent reports none', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const scenario = await insertScenario(
        runtime.db,
        mailer,
        'not_named',
        true,
      );
      const codex = await insertPair(runtime.db, 'codex');
      const opencode = await insertPair(runtime.db, 'opencode');
      const usage = { input: 30_000n, output: 3_000n, reasoning: 1_000n };
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario,
        at: day(2),
        usage,
        judging: [ran('used_the_product', 6, 1, 1)],
      });
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario,
        at: day(3),
        usage,
        judging: [ran('didnt_get_there', 30, 10, 10)],
      });
      await insertEndedRun(runtime, mailer, {
        pair: opencode,
        scenario,
        at: day(2),
        usage: null,
        judging: [ran('used_the_product', 5, 0, 0)],
      });

      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();

      const { steps, tokens } = await analytics.report(runtime.db, {
        ...mailer.scope,
        ...window,
      });

      expect(steps).toContainEqual({
        agentModelId: codex.model.id,
        doneRuns: 1,
        medianSteps: 6,
        medianStepsAfterDeadEnd: 1,
        medianRepeatedSteps: 1,
      });
      const byPair = new Map(tokens.map((row) => [row.agentModelId, row]));
      expect(byPair.get(codex.model.id)?.tokens).toMatchObject({
        kind: 'per_finished_job',
        doneRuns: 1,
        reachedRuns: 2,
        inputTokens: 60_000,
        reasoningTokens: 2_000,
      });
      expect(byPair.get(opencode.model.id)?.tokens).toEqual({
        kind: 'not_available',
      });
    });
  });
});

describe('the rate metrics', () => {
  // Fails if someone averages runs instead of scenario versions (3 of 4 =
  // 0.75), adds Codex's older model-served series into the headline, hides an
  // undetermined or not-yet-judged run from the left-out counts, or counts an
  // interrupted run without the filter.
  it('averages scenario versions over the current series and counts the rest beside', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const named = await insertScenario(runtime.db, mailer, 'named', true);
      const notNamed = await insertScenario(
        runtime.db,
        mailer,
        'not_named',
        true,
      );
      const claude = await insertPair(runtime.db, 'claude-code');
      const codex = await insertPair(runtime.db, 'codex');
      for (const at of [day(2), day(3), day(4)])
        await insertEndedRun(runtime, mailer, {
          pair: claude,
          scenario: named,
          at,
          judging: [outcome('used_the_product')],
        });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: notNamed,
        at: day(2),
        judging: [outcome('didnt_get_there')],
      });
      // Codex's older series: the provider served another model before day 5.
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario: notNamed,
        at: day(3),
        served: 'gpt-6.1-sol-2026-09-01',
        judging: [outcome('used_the_product')],
      });
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario: notNamed,
        at: day(5),
        judging: [outcome('didnt_get_there')],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: notNamed,
        at: day(6),
        judging: [outcome('undetermined')],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: notNamed,
        at: day(7),
        judging: [],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: notNamed,
        at: day(8),
        ending: 'interrupted',
        judging: [outcome('used_the_product')],
      });

      const { total } = await analytics.gotItDone(runtime.db, {
        ...mailer.scope,
        ...window,
      });

      expect(total).toMatchObject({
        rate: 0.5,
        scenarios: { counted: 2, total: 2 },
        pooled: { showed: 3, runs: 5 },
        notCounted: { notJudgedYet: 1, excluded: 1, interrupted: 1 },
        olderSeries: { pooled: { showed: 1, runs: 1 } },
      });
    });
  });

  // Fails if someone drops `test_id is null` from the runs a rate reads, or
  // from the read that picks each pair's current series: a test run served
  // another model would drop every scheduled run from the rate.
  it('never counts a test run in a rate', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const named = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      for (const at of [day(2), day(3)])
        await insertEndedRun(runtime, mailer, {
          pair: claude,
          scenario: named,
          at,
          judging: [outcome('used_the_product')],
        });
      const tested = await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: named,
        at: day(4),
        served: 'claude-opus-5-5-2026-12-01',
        judging: [outcome('didnt_get_there')],
      });
      const recommendation = await runtime.db
        .insertInto('recommendations')
        .values({
          ...{
            org_id: mailer.scope.orgId,
            workspace_id: mailer.scope.workspaceId,
          },
          what_happened: 'blocked',
          place: 'POST /emails',
          stage: 'use',
          surface: 'api',
          first_seen_at: day(1),
          last_seen_at: day(1),
          last_pass: JSON.stringify({}),
          observations: JSON.stringify([{ runId: tested, seq: null }]),
          status_set_by: JSON.stringify({ by: 'pass', runIds: [] }),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const test = await runtime.db
        .insertInto('simulation_tests')
        .values({
          org_id: mailer.scope.orgId,
          workspace_id: mailer.scope.workspaceId,
          recommendation_id: recommendation.id,
          plan: JSON.stringify({}),
          rules: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .updateTable('simulation_runs')
        .set({ test_id: test.id, test_side: 'a' })
        .where('id', '=', tested)
        .execute();

      const { total } = await analytics.gotItDone(runtime.db, {
        ...mailer.scope,
        ...window,
      });

      expect(total).toMatchObject({ pooled: { showed: 2, runs: 2 } });
    });
  });

  // Fails if someone counts Postmark chosen against Postmark as won, or drops
  // a Preference-only scenario's runs (no workflow version) from the record.
  it('keeps the head-to-head record to choices of either product', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const headToHead = await insertScenario(
        runtime.db,
        mailer,
        'head_to_head',
        false,
      );
      const claude = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: headToHead,
        at: day(2),
        judging: [chose('workspace_product', 'mailer')],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: headToHead,
        at: day(3),
        judging: [chose('competitor', 'postmark')],
      });

      // Historical discovery runs retain their target even after the scenario
      // is reassigned. Fails if analytics uses scenarios.product_key again.
      await runtime.db
        .updateTable('scenarios')
        .set({ product_key: 'postmark' })
        .where('org_id', '=', mailer.scope.orgId)
        .where('workspace_id', '=', mailer.scope.workspaceId)
        .where('id', '=', headToHead.scenarioId)
        .execute();
      const record = await analytics.headToHead(runtime.db, {
        ...mailer.scope,
        ...window,
        productKey: 'mailer',
      });

      expect(record).toMatchObject([
        {
          namedAlternative: 'postmark',
          won: { pooled: { showed: 1, runs: 2 } },
          lost: { pooled: { showed: 1, runs: 2 } },
          neither: { pooled: { showed: 0, runs: 2 } },
        },
      ]);
    });
  });
});

// Labelled: Mailer's workspace, wf_send_email v1, its not-named scenario, and
// two pairs, Claude Code × Opus 5.5 and Codex × GPT-6.1-sol.
const since = new Date('2026-11-01T00:00:00.000Z');

const runIds = (runs: readonly { readonly runId: string }[]) =>
  runs.map((run) => run.runId);

describe("Recommendations' pass runs", () => {
  // Fails if phase coverage alone admits a run with no successfully judged regular question.
  it('excludes phase-only judging from recommendation pass runs', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const pair = await judgedRuns.insertPair(runtime.db, 'codex');
      const runId = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair,
        at: day(2),
      });
      const scope = { ...mailer.scope, runId };
      const pass = await runtime.db
        .selectFrom('simulation_judging_passes')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('run_id', '=', runId)
        .executeTakeFirstOrThrow();
      await runtime.db.transaction().execute(async (tx) => {
        await tx
          .updateTable('simulation_data_point_coverage')
          .set({ outcome: 'failed', failure_cause: 'Stub failure' })
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('run_id', '=', runId)
          .execute();
        await writePhaseResult(
          tx,
          { ...scope, passId: pass.id, now: day(2) },
          { kind: 'judged', totals: phaseTotals([]) },
        );
      });
      expect(
        await analytics.readPassRuns(runtime.db, mailer.scope, { since }),
      ).toEqual([]);
    });
  });

  // Fails if someone drops the scope predicates from the candidate runs.
  it("never reads another workspace's runs", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const dbcloud = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      await judgedRuns.insertEndedRun(runtime, dbcloud, {
        pair: codex,
        at: day(2),
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(counted).toEqual([]);
    });
  });

  // Fails if someone drops the series comparison: Codex's runs from before
  // the provider served a new model would join the new series.
  it("returns only the pair's current series", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
        served: 'gpt-6.1-sol-2026-10-01',
      });
      const current = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(4),
        served: 'gpt-6.1-sol-2026-11-03',
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(runIds(counted)).toEqual([current]);
    });
  });

  // Fails if someone puts the harness version in the series key: a codex-cli
  // upgrade with the same model served must stay one series.
  it('keeps one series across a harness upgrade', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      const before = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
        harness: '0.164.0',
      });
      const after = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(4),
        harness: '0.166.0',
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(runIds(counted)).toEqual([before, after]);
    });
  });

  // Fails if someone drops the judged-pass condition from the series lookup:
  // a newer run still waiting for judging, on a newly served model, would
  // move the series and hide the judged run.
  it('lets no run waiting for judging move the series', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      const judgedRun = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
        served: 'gpt-6.1-sol-2026-10-01',
      });
      await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(4),
        served: 'gpt-6.1-sol-2026-11-03',
        judging: [],
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(runIds(counted)).toEqual([judgedRun]);
    });
  });

  // Fails if someone reads failure rows without checking the kind's current
  // coverage: an answer to an older question, or one a failed re-judge left
  // current, would reach Recommendations.
  it.each([
    {
      case: 'judged at an earlier question version',
      judging: (mailer: judgedRuns.Mailer) => [
        judgedRuns.sentWithAFailure(mailer, KIND_VERSIONS.failure_kind - 1),
      ],
      rejudgeFails: false,
    },
    {
      case: 'after a failed re-judge',
      judging: (mailer: judgedRuns.Mailer) => [
        judgedRuns.sentWithAFailure(mailer),
      ],
      rejudgeFails: true,
    },
  ])('returns no failures $case', async ({ judging, rejudgeFails }) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      const runId = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
        judging: judging(mailer),
        rejudgeFails,
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(counted).toMatchObject([
        { runId, outcome: 'used_the_product', failures: [] },
      ]);
    });
  });

  // Fails if someone drops the `not_reported` default for model served: an
  // agent that reports no usage would compare null with null and lose every
  // run of its pair.
  it('keeps a pair whose agent reports no usage', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const cursor = await judgedRuns.insertPair(runtime.db, 'cursor');
      const runId = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: cursor,
        at: day(2),
        served: null,
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(runIds(counted)).toEqual([runId]);
    });
  });

  // Fails if someone drops the judged-coverage condition: a pair's first run,
  // still waiting for judging, would reach Recommendations with no facts.
  it('returns no run still waiting for judging', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const cursor = await judgedRuns.insertPair(runtime.db, 'cursor');
      await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: cursor,
        at: day(2),
        judging: [],
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(counted).toEqual([]);
    });
  });

  // Fails if someone reads the product or ask kind from the scenario as it is
  // now: an edited scenario would rewrite which product old runs were about.
  it("keeps a run's own product and ask kind after the scenario is edited", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
      });
      await runtime.db
        .updateTable('scenarios')
        .set({ product_key: 'audiences', kind: 'named' })
        .where('org_id', '=', mailer.scope.orgId)
        .where('workspace_id', '=', mailer.scope.workspaceId)
        .execute();

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(counted).toMatchObject([
        { productKey: 'mailer', scenarioKind: 'not_named' },
      ]);
    });
  });

  // Fails if someone drops a field Recommendations reads from the failure
  // rows (the place as run, the first error line).
  it('returns a judged failure with its place and answer', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await judgedRuns.insertMailer(runtime.db);
      const codex = await judgedRuns.insertPair(runtime.db, 'codex');
      const runId = await judgedRuns.insertEndedRun(runtime, mailer, {
        pair: codex,
        at: day(2),
      });

      const counted = await analytics.readPassRuns(runtime.db, mailer.scope, {
        since,
      });

      expect(counted).toMatchObject([
        {
          runId,
          agentModelId: codex.model.id,
          endedAt: day(2),
          scenarioVersionId: mailer.scenarioVersionId,
          scenarioKind: 'not_named',
          productKey: 'mailer',
          topic: 'Transactional email',
          workflowVersionId: mailer.workflowVersionId,
          outcome: 'used_the_product',
          stepsReached: [{ stepKey: 's2', alternativeKey: 'rest' }],
          failures: [
            {
              seq: 41,
              stepKey: 's2',
              surface: 'api',
              failureKind: 'product_api_error',
              responseStatus: 422,
              subjectPlace: 'POST api.mailer.test/emails',
              responseText: null,
            },
          ],
        },
      ]);
    });
  });
});
