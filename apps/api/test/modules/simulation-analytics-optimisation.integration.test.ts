import type { SimulationSurface } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { accessContextService } from '../../src/access/access-context-service.js';

import { createSimulationAnalyticsReadService } from '../../src/modules/simulation-analytics/public-read-service.js';
import { publishPass } from '../../src/modules/simulation-judging/judging-repository.js';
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

/** A run's product steps, as judging writes them on every run (optimisation O3). */
function steps(
  places: readonly {
    readonly place: string;
    readonly surface: SimulationSurface;
    readonly bytes: number | null;
  }[],
  dead = 0,
  repeated = 0,
): JudgmentRows {
  return {
    coverage: [
      judged('product_step'),
      judged('product_touching_steps'),
      judged('steps_after_dead_end'),
      judged('repeated_steps'),
    ],
    dataPoints: [
      ...places.map((one, index) =>
        point('product_step', {
          subjectStepSeq: index + 1,
          evidenceSeq: index + 1,
          subjectPlace: one.place,
          subjectSurface: one.surface,
          receivedBytes: one.bytes,
        }),
      ),
      point('product_touching_steps', { count: places.length }),
      point('steps_after_dead_end', { count: dead }),
      point('repeated_steps', { count: repeated }),
    ],
    failures: [],
  };
}

const quickstart = {
  place: 'GET mailer.test/docs/introduction',
  surface: 'docs',
  bytes: 400_000,
} as const;
const email = (id: string) =>
  ({
    place: `GET api.mailer.test/emails/${id}`,
    surface: 'api',
    bytes: 900,
  }) as const;

function contextOf(
  runtime: DatabaseRuntime,
  mailer: Awaited<ReturnType<typeof insertMailer>>,
) {
  return accessContextService.requireOrganization(runtime.db, {
    mode: 'direct_user',
    caller: {
      type: 'user',
      externalAuthUserId: mailer.graph.user.external_auth_id,
    },
    authority: { externalAuthUserId: mailer.graph.user.external_auth_id },
    externalAuthOrgId: mailer.graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'mailer-optimisation',
    tokenId: 'mailer-token',
    issuedAt: day(1),
    expiresAt: day(20),
  });
}

describe('optimisation: places and docs read', () => {
  // Fails if someone builds the hero from all models even when a model filter is active.
  it('includes only selected agent models in the phase total and latest run', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const scenario = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      const codex = await insertPair(runtime.db, 'codex');
      const addPhases = async (
        pair: typeof claude,
        at: Date,
        seconds: number,
      ) => {
        const runId = await insertEndedRun(runtime, mailer, {
          pair,
          scenario,
          at,
          judging: [outcome('used_the_product'), steps([quickstart])],
        });
        const scope = { ...mailer.scope, runId };
        const pass = await runtime.db
          .selectFrom('simulation_judging_passes')
          .select('id')
          .where('org_id', '=', scope.orgId)
          .where('workspace_id', '=', scope.workspaceId)
          .where('run_id', '=', runId)
          .orderBy('id', 'desc')
          .limit(1)
          .executeTakeFirstOrThrow();
        await runtime.db.transaction().execute((tx) =>
          publishPass(tx, {
            ...scope,
            passId: pass.id,
            validity: 'valid',
            observability: 'complete',
            askType: 'job',
            status: 'judged',
            conclusion: null,
            phaseWrite: {
              now: at,
              result: {
                kind: 'judged',
                totals: {
                  research_seconds: seconds,
                  verify_seconds: 1,
                  understand_seconds: 0,
                  total_seconds: seconds + 1,
                  research_steps: 1,
                  verify_steps: 1,
                  understand_steps: 0,
                },
              },
            },
          }),
        );
        return runId;
      };
      const runId = await addPhases(claude, day(2), 6);
      await addPhases(codex, day(3), 20);

      const result = await createSimulationAnalyticsReadService({
        database: runtime.db,
      }).efficiency(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        {
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          interval: 'week',
          agentModelId: claude.model.id,
        },
      );
      expect(result.effortHero).toMatchObject({
        dominantPhase: 'research',
        phases: { researchSeconds: 6, verifySeconds: 1, totalSeconds: 7 },
        latestRun: { runId, totalSeconds: 7 },
        typicalSucceededSteps: 1,
        failedSteps: null,
        runCount: 1,
      });
    });
  });

  // Fails if someone groups by the place as stored (two reads of one
  // endpoint with different ids would be two places), sums bytes across
  // runs instead of taking each run's, measures runs that did not get the
  // job done, or adds reasoning tokens to a total that already holds them.
  it('groups done runs’ steps by masked place, with medians and counts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const scenario = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      const done = (places: Parameters<typeof steps>[0]) => [
        outcome('used_the_product'),
        steps(places, 1, 0),
      ];
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario,
        at: day(2),
        // Reasoning is part of the 100 output tokens: the total stays 1,000.
        usage: { input: 900n, output: 100n, reasoning: 60n },
        judging: done([
          quickstart,
          quickstart,
          email('4ef9b6c1-0d6c-4b7e-9b0a-5f2c1d8e7a10'),
        ]),
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario,
        at: day(3),
        usage: { input: 900n, output: 100n, reasoning: null },
        judging: done([email('01a1c37f-8011-7000-8000-000000000001')]),
      });
      // Did not get there: counted in docs read against not, never in places.
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario,
        at: day(4),
        usage: { input: 900n, output: 100n, reasoning: null },
        judging: [
          outcome('didnt_get_there'),
          steps([quickstart, quickstart, quickstart, quickstart]),
        ],
      });

      const places = await createSimulationAnalyticsReadService({
        database: runtime.db,
      }).places(await contextOf(runtime, mailer), mailer.scope.workspaceId, {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        scenarioId: scenario.scenarioId,
      });

      expect(places).toEqual({
        workflowAsk: true,
        pairs: [
          {
            agentModelId: claude.model.id,
            doneRuns: 2,
            medianStepsAfterDeadEnd: 1,
            medianRepeatedSteps: 0,
            places: [
              {
                place: 'GET mailer.test/docs/introduction',
                surface: 'docs',
                runs: 1,
                medianSteps: 2,
                medianReceivedBytes: 800_000,
              },
              {
                place: 'GET api.mailer.test/emails/<id>',
                surface: 'api',
                runs: 2,
                medianSteps: 1,
                medianReceivedBytes: 900,
              },
            ],
            docsRead: {
              read: {
                runs: 2,
                doneRuns: 1,
                medianSteps: 3,
                medianTotalTokens: 1_000,
              },
              didNotRead: {
                runs: 1,
                doneRuns: 1,
                medianSteps: 1,
                medianTotalTokens: 1_000,
              },
            },
            recommendations: [],
          },
        ],
      });
    });
  });

  // Fails if someone takes each scenario version's current series into the
  // ask's cell: after an edit, the runs that answered the earlier wording
  // would be counted under the new one (a series is one scenario version).
  it('counts only the ask’s newest version in the cell and its places', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const first = await insertScenario(runtime.db, mailer, 'named', true);
      const edited = await runtime.db
        .insertInto('scenario_versions')
        .values({
          org_id: mailer.scope.orgId,
          workspace_id: mailer.scope.workspaceId,
          scenario_id: first.scenarioId,
          version: 2,
          ask_text: 'Send a password-reset email from our Node backend.',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const claude = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: first,
        at: day(2),
        judging: [
          outcome('used_the_product'),
          steps([quickstart, quickstart, quickstart, quickstart]),
        ],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: { ...first, id: edited.id },
        at: day(3),
        judging: [
          outcome('used_the_product'),
          steps([email('4ef9b6c1-0d6c-4b7e-9b0a-5f2c1d8e7a10')]),
        ],
      });

      const service = createSimulationAnalyticsReadService({
        database: runtime.db,
      });
      const query = {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      };
      const context = await contextOf(runtime, mailer);
      const efficiency = await service.efficiency(
        context,
        mailer.scope.workspaceId,
        { ...query, interval: 'week' },
      );
      const places = await service.places(context, mailer.scope.workspaceId, {
        ...query,
        scenarioId: first.scenarioId,
      });

      expect(
        efficiency.cells.map((cell) => [cell.doneRuns, cell.medianSteps]),
      ).toEqual([[1, 1]]);
      expect(places.pairs[0]?.places.map((one) => one.place)).toEqual([
        'GET api.mailer.test/emails/<id>',
      ]);
    });
  });

  // Fails if someone gives cells only to asks and pairs with a done run: an
  // ask no run finished would vanish from the map instead of showing a blank
  // cell.
  it('keeps an ask with no done run, with a blank cell', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const finished = await insertScenario(runtime.db, mailer, 'named', true);
      const stuck = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: finished,
        at: day(2),
        judging: [outcome('used_the_product'), steps([quickstart])],
      });
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario: stuck,
        at: day(3),
        judging: [outcome('didnt_get_there'), steps([quickstart, quickstart])],
      });

      const efficiency = await createSimulationAnalyticsReadService({
        database: runtime.db,
      }).efficiency(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        {
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          interval: 'week',
        },
      );

      expect(
        Object.fromEntries(
          efficiency.cells.map((cell) => [
            cell.scenarioId,
            [cell.doneRuns, cell.medianSteps],
          ]),
        ),
      ).toEqual({
        [finished.scenarioId]: [1, 1],
        [stuck.scenarioId]: [0, null],
      });
    });
  });

  // Fails if someone counts every run of an ask with no workflow as done,
  // or reads only workflow runs: such an ask is measured by the runs that
  // chose the workspace's product.
  it('counts a run with no workflow as done when it chose the product', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      const scenario = await insertScenario(
        runtime.db,
        mailer,
        'not_named',
        false,
      );
      const codex = await insertPair(runtime.db, 'codex');
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario,
        at: day(2),
        usage: null,
        judging: [chose('workspace_product', 'mailer'), steps([quickstart])],
      });
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario,
        at: day(3),
        usage: null,
        judging: [chose('competitor', 'postmark'), steps([quickstart])],
      });

      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario,
        at: day(4),
        usage: null,
        judging: [
          chose('workspace_product', 'other-product'),
          steps([quickstart]),
        ],
      });

      const deleted = await insertScenario(runtime.db, mailer, 'named', false);
      await insertEndedRun(runtime, mailer, {
        pair: codex,
        scenario: deleted,
        at: day(4),
        usage: null,
        judging: [chose('workspace_product', 'mailer'), steps([quickstart])],
      });
      await runtime.db
        .updateTable('scenarios')
        .set({ deleted_at: day(5), deleted_by: mailer.graph.user.id })
        .where('id', '=', deleted.scenarioId)
        .execute();

      const service = createSimulationAnalyticsReadService({
        database: runtime.db,
      });
      const query = {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      };
      const places = await service.places(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        { ...query, scenarioId: scenario.scenarioId },
      );
      const efficiency = await service.efficiency(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        { ...query, interval: 'week' },
      );

      expect(places.workflowAsk).toBe(false);
      expect(places.pairs[0]).toMatchObject({
        doneRuns: 1,
        docsRead: {
          read: {
            runs: 3,
            doneRuns: 1,
            medianSteps: 1,
            medianTotalTokens: null,
          },
        },
      });
      expect(efficiency.cells).toEqual([
        {
          scenarioId: scenario.scenarioId,
          agentModelId: codex.model.id,
          workflowAsk: false,
          doneRuns: 1,
          medianSteps: 1,
        },
      ]);
      expect(efficiency.points).toMatchObject([
        { workflowVersionId: null, doneRuns: 1, medianTotalTokens: null },
      ]);
    });
  });

  // Fails if the join drops the host, scenario, or requirement for proof.
  it('marks a Fixed recommendation at a place the ask touched, and lists open ones beside it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const scenario = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario,
        at: day(2),
        judging: [
          outcome('used_the_product'),
          steps([email('4ef9b6c1-0d6c-4b7e-9b0a-5f2c1d8e7a10'), quickstart]),
        ],
      });
      const recommendation = (
        place: string,
        status: 'open' | 'fixed' | 'muted',
        at: Date,
        whatHappened:
          'blocked' | 'recovered' | 'finished_with_extra_steps' = status ===
        'muted'
          ? 'recovered'
          : 'blocked',
      ) =>
        runtime.db
          .insertInto('recommendations')
          .values({
            org_id: mailer.scope.orgId,
            workspace_id: mailer.scope.workspaceId,
            stage: 'use',
            surface: 'api',
            place,
            // One row per what happened and place: the muted one recovered.
            what_happened: whatHappened,
            first_seen_at: at,
            last_seen_at: at,
            last_pass: JSON.stringify({}),
            observations: JSON.stringify([{ runId: 'run_9a' }]),
            status,
            status_set_by: JSON.stringify({ by: 'pass', runIds: [] }),
            status_changed_at: at,
            muted_reason: status === 'muted' ? 'Not ours' : null,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      const fixed = await recommendation(
        'GET api.mailer.test/emails/<id>',
        'fixed',
        day(3),
      );
      const open = await recommendation(
        'GET mailer.test/docs/introduction',
        'open',
        day(3),
      );
      await recommendation('GET api.mailer.test/emails/<id>', 'muted', day(3));
      await recommendation('POST /domains', 'fixed', day(3));
      // Fixed before the window: no marker, so the graph is not stretched,
      // and still listed beside the cell, as Fixed.
      const fixedEarlier = await recommendation(
        'GET api.mailer.test/emails/<id>',
        'fixed',
        new Date(Date.UTC(2026, 9, 1, 10)),
        'finished_with_extra_steps',
      );

      const other = await insertScenario(runtime.db, mailer, 'not_named', true);
      const addChoice = (
        scenarioId: string,
        place: string,
        verdict: 'proven' | 'not_proven',
      ) =>
        runtime.db
          .insertInto('recommendations')
          .values({
            org_id: mailer.scope.orgId,
            workspace_id: mailer.scope.workspaceId,
            scenario_id: scenarioId,
            stage: 'choose',
            surface: 'api',
            place,
            what_happened: 'picked_a_competitor',
            first_seen_at: day(3),
            last_seen_at: day(3),
            last_pass: JSON.stringify({}),
            observations: JSON.stringify([{ runId: 'run_9a' }]),
            truth: JSON.stringify({ verdict }),
            status: 'fixed',
            status_set_by: JSON.stringify({ by: 'pass', runIds: [] }),
            status_changed_at: day(3),
          })
          .execute();
      await addChoice(
        scenario.scenarioId,
        'GET api.mailer.test/emails/<id>',
        'not_proven',
      );
      await addChoice(
        other.scenarioId,
        'GET api.mailer.test/emails/<id>',
        'proven',
      );
      await recommendation('GET app.example.com/emails/<id>', 'fixed', day(3));

      const service = createSimulationAnalyticsReadService({
        database: runtime.db,
      });
      const query = {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      };
      const efficiency = await service.efficiency(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        { ...query, interval: 'week' },
      );
      const places = await service.places(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        { ...query, scenarioId: scenario.scenarioId },
      );

      expect(efficiency.markers).toEqual([
        {
          scenarioId: scenario.scenarioId,
          agentModelId: claude.model.id,
          recommendationId: fixed.id,
          fixedAt: day(3).toISOString(),
        },
      ]);
      expect(places.pairs[0]?.recommendations).toEqual([
        { id: fixedEarlier.id, status: 'fixed' },
        { id: fixed.id, status: 'fixed' },
        { id: open.id, status: 'open' },
      ]);
    });
  });
  // Fails if someone reads the workspace's recommendations as one page: the
  // read pages by id (performance.md), and a Fixed one past the first page
  // would lose its marker.
  it('reads every page of recommendations for the markers', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const mailer = await insertMailer(runtime.db);
      await runtime.db
        .updateTable('workflow_versions')
        .set({ status: 'ready' })
        .where('id', '=', mailer.workflowVersionId)
        .execute();
      const scenario = await insertScenario(runtime.db, mailer, 'named', true);
      const claude = await insertPair(runtime.db, 'claude-code');
      await insertEndedRun(runtime, mailer, {
        pair: claude,
        scenario,
        at: day(2),
        judging: [
          outcome('used_the_product'),
          steps([email('4ef9b6c1-0d6c-4b7e-9b0a-5f2c1d8e7a10')]),
        ],
      });
      const row = (place: string, status: 'open' | 'fixed') => ({
        org_id: mailer.scope.orgId,
        workspace_id: mailer.scope.workspaceId,
        stage: 'use' as const,
        surface: 'api' as const,
        place,
        what_happened: 'blocked' as const,
        first_seen_at: day(3),
        last_seen_at: day(3),
        last_pass: JSON.stringify({}),
        observations: JSON.stringify([{ runId: 'run_9a' }]),
        status,
        status_set_by: JSON.stringify({ by: 'pass', runIds: [] }),
        status_changed_at: day(3),
      });
      // Ids are time-ordered: the Fixed one is written last, past page one.
      await runtime.db
        .insertInto('recommendations')
        .values(
          Array.from({ length: 100 }, (_, index) =>
            row(`GET /docs/page-${String(index)}`, 'open'),
          ),
        )
        .execute();
      const fixed = await runtime.db
        .insertInto('recommendations')
        .values(row('GET api.mailer.test/emails/<id>', 'fixed'))
        .returning('id')
        .executeTakeFirstOrThrow();

      const efficiency = await createSimulationAnalyticsReadService({
        database: runtime.db,
      }).efficiency(
        await contextOf(runtime, mailer),
        mailer.scope.workspaceId,
        {
          from: window.from.toISOString(),
          to: window.to.toISOString(),
          interval: 'week',
        },
      );

      expect(efficiency.markers.map((one) => one.recommendationId)).toEqual([
        fixed.id,
      ]);
    });
  });
});
