import {
  executionComparisonSchema,
  simulationAnalyticsReportSchema,
  simulationAnalyticsRunsSchema,
  simulationCompetitorComparisonSchema,
  simulationEfficiencySchema,
} from '@agentrail/contracts';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { expect, it } from 'vitest';

import {
  createSimulationAnalyticsReadService,
  simulationAnalyticsRoutes,
} from '../../src/modules/simulation-analytics/index.js';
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
} from '../support/analytics-builders.js';
import { workspaceBuilder } from '../support/auth-tenancy-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { insertWorkflowVersion } from '../support/simulation-builders.js';

function steps(count: number | null) {
  return {
    coverage: [
      judged('product_step'),
      ...(count === null ? [] : [judged('product_touching_steps')]),
    ],
    dataPoints:
      count === null ? [] : [point('product_touching_steps', { count })],
    failures: [],
  };
}

// Fails if a model filter is lost in any of the five reads, or if it moves
// the effort baseline. Also fails if an unusable count becomes a success,
// if zero is divided through, or if the ratio bands move at either boundary.
it('filters five analytics reads while keeping effort baselines scoped to all models', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const sibling = await workspaceBuilder({
      orgId: mailer.scope.orgId,
      createdBy: mailer.graph.user.id,
    }).insert(db);
    const foreign = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'not_named', true);
    const otherAsk = await insertScenario(db, mailer, 'not_named', true);
    const fast = await insertPair(db, 'codex');
    const slow = await insertPair(db, 'claude-code');
    const failing = await insertPair(db, 'cursor');
    const run = (
      agent: typeof fast,
      count: number | null,
      scenario = ask,
      done = true,
    ) =>
      insertEndedRun(runtime, mailer, {
        pair: agent,
        scenario,
        at: day(2),
        judging: [
          outcome(done ? 'used_the_product' : 'didnt_get_there'),
          steps(count),
          chose('workspace_product', 'mailer'),
        ],
      });
    await run(fast, 4);
    await run(slow, 1);
    await run(slow, 4);
    await run(slow, 6);
    await run(slow, 8, otherAsk);
    await run(slow, 10, otherAsk);
    await run(slow, null, otherAsk);
    await run(failing, 0, ask, false);

    const context = memberContextFor(mailer.graph);
    const app = Fastify()
      .setValidatorCompiler(validatorCompiler)
      .setSerializerCompiler(serializerCompiler);
    app.decorate('requireOrganizationMember', (request) => {
      request.organizationContext = context;
      return Promise.resolve();
    });
    await app.register(simulationAnalyticsRoutes, {
      analytics: createSimulationAnalyticsReadService({ database: db }),
    });
    const get = (
      route: string,
      models?: string,
      workspaceId = mailer.scope.workspaceId,
    ) => {
      const search = new URLSearchParams({
        from: day(1).toISOString(),
        to: day(20).toISOString(),
      });
      if (models !== undefined) search.set('agentModelId', models);
      if (route === 'efficiency') search.set('interval', 'day');
      if (route === 'runs') search.set('metric', 'got_it_done');
      return app.inject({
        method: 'GET',
        url: `/v1/workspaces/${workspaceId}/simulation-analytics/${route}?${search.toString()}`,
      });
    };
    const read = async (
      route: string,
      models?: string,
      workspaceId?: string,
    ): Promise<unknown> => {
      const response = await get(route, models, workspaceId);
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    };
    try {
      const models = [
        fast.model.id,
        slow.model.id,
        fast.model.id.toUpperCase(),
      ].join(',');
      for (const route of [
        'report',
        'runs',
        'comparison',
        'competitor-comparison',
        'efficiency',
      ]) {
        expect((await get(route, `${fast.model.id},bad`)).statusCode).toBe(400);
        expect(
          (await get(route, models, foreign.scope.workspaceId)).statusCode,
        ).toBe(404);
      }
      expect(
        executionComparisonSchema.parse(await read('comparison')).candidateRuns,
      ).toBe(8);
      expect(
        executionComparisonSchema.parse(await read('comparison', models))
          .candidateRuns,
      ).toBe(7);
      const report = simulationAnalyticsReportSchema.parse(
        await read('report', models),
      );
      expect(report.kpiBands).toEqual({
        researchedBeforeAnswering: null,
        organicChoice: 'strong',
        headToHeadWinRate: null,
        jobCompletion: 'strong',
      });
      expect(
        report.metrics
          .filter(
            (row) =>
              row.metric === 'got_it_done' && row.dimension === 'agent_model',
          )
          .map((row) => row.group)
          .sort(),
      ).toEqual([fast.model.id, slow.model.id].sort());
      const runs = simulationAnalyticsRunsSchema.parse(
        await read('runs', models),
      );
      expect(runs.items).toHaveLength(7);
      expect(
        runs.items.every((item) => item.agentModelId !== failing.model.id),
      ).toBe(true);
      const brands = simulationCompetitorComparisonSchema.parse(
        await read('competitor-comparison', models),
      );
      expect(brands.brands).toMatchObject([
        { key: 'mailer', funnel: { chosen: { count: 7, runs: 7 } } },
      ]);

      const efficiency = simulationEfficiencySchema.parse(
        await read('efficiency', models),
      );
      expect(
        efficiency.cells.every(
          (cell) => cell.agentModelId !== failing.model.id,
        ),
      ).toBe(true);
      expect(
        efficiency.points.every(
          (point) => point.agentModelId !== failing.model.id,
        ),
      ).toBe(true);
      expect(efficiency.workflowMatrix).toHaveLength(1);
      const [matrix] = efficiency.workflowMatrix;
      expect(matrix).toMatchObject({
        workflowVersionId: mailer.workflowVersionId,
        idealSteps: 1,
      });
      expect(matrix?.cells).toHaveLength(2);
      expect(
        matrix?.cells.find((cell) => cell.agentModelId === fast.model.id),
      ).toMatchObject({
        doneRuns: 1,
        medianSteps: 4,
        ratio: 4,
        band: 'over_2x',
      });
      expect(
        matrix?.cells.find((cell) => cell.agentModelId === slow.model.id),
      ).toMatchObject({
        doneRuns: 5,
        medianSteps: 6,
        ratio: 6,
        band: 'over_2x',
      });
      const justFast = simulationEfficiencySchema.parse(
        await read('efficiency', fast.model.id),
      );
      expect(justFast.points.map((row) => row.agentModelId)).toEqual([
        fast.model.id,
      ]);
      expect(justFast.workflowMatrix).toMatchObject([
        { idealSteps: 1, cells: [{ agentModelId: fast.model.id, ratio: 4 }] },
      ]);
      expect(
        simulationEfficiencySchema.parse(
          await read('efficiency', failing.model.id),
        ).workflowMatrix,
      ).toMatchObject([
        {
          idealSteps: 1,
          cells: [{ doneRuns: 0, medianSteps: null, ratio: null, band: null }],
        },
      ]);
      expect(
        simulationEfficiencySchema.parse(
          await read('efficiency', models, sibling.id),
        ).workflowMatrix,
      ).toEqual([]);

      const version = await insertWorkflowVersion(db, {
        ...mailer.scope,
        content: { schemaVersion: 1 },
      });
      const emptyBaseline = {
        ...ask,
        workflowVersionId: version.workflowVersionId,
      };
      await run(failing, 0, emptyBaseline, false);
      const byVersion = async () => {
        const result = simulationEfficiencySchema.parse(
          await read('efficiency'),
        );
        return result.workflowMatrix.find(
          (row) => row.workflowVersionId === version.workflowVersionId,
        );
      };
      expect(await byVersion()).toMatchObject({
        idealSteps: null,
        cells: [{ doneRuns: 0, ratio: null, band: null }],
      });
      await run(fast, 4, emptyBaseline);
      await run(slow, 6, emptyBaseline);
      await run(failing, 8, emptyBaseline);
      const positive = await byVersion();
      expect(positive?.idealSteps).toBe(4);
      expect(
        positive?.cells.find((cell) => cell.agentModelId === slow.model.id),
      ).toMatchObject({
        ratio: 1.5,
        band: 'up_to_1_5x',
      });
      expect(
        positive?.cells.find((cell) => cell.agentModelId === failing.model.id),
      ).toMatchObject({
        ratio: 2,
        band: '1_5_to_2x',
      });
      await run(failing, 0, emptyBaseline);
      const zero = await byVersion();
      expect(zero?.idealSteps).toBe(0);
      expect(
        zero?.cells.find((cell) => cell.agentModelId === fast.model.id),
      ).toMatchObject({
        ratio: null,
        band: null,
      });
    } finally {
      await app.close();
    }
  });
});

// Fails if bands use rounded percentages or exclude an inclusive boundary.
it('assigns report bands using exact research counts', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const ask = await insertScenario(runtime.db, mailer, 'not_named', false);
    const pair = await insertPair(runtime.db, 'codex');
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const context = memberContextFor(mailer.graph);
    const bands = [
      'losing',
      'light',
      'light',
      'winning',
      'winning',
      'strong',
    ] as const;
    // 0/1, 1/5, 2/5, 3/6, 7/9 and 8/10 exercise the transitions.
    const samples = [
      [0, 1],
      [1, 5],
      [2, 5],
      [3, 6],
      [7, 9],
      [8, 10],
    ] as const;
    for (const [index, [researched, total]] of samples.entries()) {
      const from = day(index + 2);
      for (let i = 0; i < total; i += 1) {
        await insertEndedRun(runtime, mailer, {
          pair,
          scenario: ask,
          at: from,
          judging: [
            {
              coverage: [judged('searches_before_answer')],
              dataPoints: [
                point('searches_before_answer', {
                  count: i < researched ? 1 : 0,
                }),
              ],
              failures: [],
            },
          ],
        });
      }
      const report = await service.report(context, mailer.scope.workspaceId, {
        from: from.toISOString(),
        to: day(index + 3).toISOString(),
      });
      expect(report.kpiBands.researchedBeforeAnswering).toBe(bands[index]);
    }
  });
});

// Fails if the context stops counting each pair's runs, or counts a run
// outside the window: the Agents filter shows these counts beside each model.
it('counts each pair’s runs in the window on the analytics context', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'not_named', false);
    const codex = await insertPair(db, 'codex');
    const claude = await insertPair(db, 'claude-code');
    const cursor = await insertPair(db, 'cursor');
    const run = (pair: typeof codex, at: Date) =>
      insertEndedRun(runtime, mailer, {
        pair,
        scenario: ask,
        at,
        judging: [
          outcome('used_the_product'),
          chose('workspace_product', 'mailer'),
        ],
      });
    await run(codex, day(2));
    await run(codex, day(3));
    await run(claude, day(4));
    // Outside the window: Cursor is still offered, with no runs.
    await run(cursor, day(30));

    const service = createSimulationAnalyticsReadService({ database: db });
    const context = await service.context(
      memberContextFor(mailer.graph),
      mailer.scope.workspaceId,
      { from: day(1).toISOString(), to: day(20).toISOString() },
    );
    const runs = Object.fromEntries(
      context.pairs.map((pair) => [pair.id, pair.runs]),
    );
    expect(runs).toEqual({
      [codex.model.id]: 2,
      [claude.model.id]: 1,
      [cursor.model.id]: 0,
    });
    expect(context.counts.runs).toBe(3);
  });
});
