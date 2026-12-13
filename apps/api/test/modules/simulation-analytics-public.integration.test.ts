import { expect, it } from 'vitest';
import {
  parseWorkflowContentV1,
  simulationAnalyticsFilterSchema,
  simulationAnalyticsRunsQuerySchema,
} from '@agentrail/contracts';
import { buildApp } from '../../src/app.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  simulationAnalyticsContextSchema,
  simulationAnalyticsReportSchema,
  simulationAnalyticsRunsSchema,
} from '@agentrail/contracts';
import { accessContextService } from '../../src/access/access-context-service.js';
import {
  createSimulationAnalyticsService,
  createSimulationAnalyticsReadService,
} from '../../src/modules/simulation-analytics/index.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  day,
  ids,
  window,
  insertMailer,
  insertScenario,
  insertPair,
  insertEndedRun,
  outcome,
  judged,
  point,
  type Mailer,
} from '../support/analytics-builders.js';
import { workspaceBuilder } from '../support/auth-tenancy-builders.js';

// Stored as version 1, as every workflow is today.
const content = parseWorkflowContentV1({
  schemaVersion: 1,
  steps: [
    {
      key: 'send',
      title: 'Send email',
      cites: ['01a1a517-edb6-7b77-8b3a-4e69cb9b0001'],
      alternatives: [
        {
          key: 'send_api',
          surface: 'api',
          match: {
            kind: 'request',
            method: 'POST',
            host: 'api.mailer.test',
            path: '/emails',
          },
        },
      ],
    },
  ],
  results: [
    {
      key: 'accepted',
      title: 'Email accepted',
      confirms: 'send',
      signals: [
        {
          key: 'accepted_request',
          kind: 'request',
          method: 'POST',
          host: 'api.mailer.test',
          path: '/emails',
          status: '2xx',
        },
      ],
    },
  ],
  claimKeys: [],
  seed: [],
});
const analytics = createSimulationAnalyticsService();

// Fails if the inspector uses ended runs instead of the rate's coverage,
// applies-when and current-series predicates, or pages in the wrong order.
it('Mailer analytics reports and inspectors count the same eligible runs, including each exclusion and older setups', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    await runtime.db
      .updateTable('workflow_versions')
      .set({ content: JSON.stringify(content) })
      .where('id', '=', mailer.workflowVersionId)
      .execute();
    const named = await insertScenario(runtime.db, mailer, 'named', true);
    const organic = await insertScenario(runtime.db, mailer, 'not_named', true);
    const pair = await insertPair(runtime.db, 'claude-code');
    const successful = [];
    for (const at of [day(2), day(3), day(4)])
      successful.push(
        await insertEndedRun(runtime, mailer, {
          pair,
          scenario: named,
          at,
          judging: [outcome('used_the_product')],
        }),
      );
    const failed = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: organic,
      at: day(5),
      judging: [outcome('didnt_get_there')],
    });
    const old = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: organic,
      at: day(2),
      served: 'older-model',
      judging: [outcome('used_the_product')],
    });
    const undetermined = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: organic,
      at: day(6),
      judging: [outcome('undetermined')],
    });
    const pending = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: organic,
      at: day(7),
      judging: [],
    });
    const interrupted = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: organic,
      at: day(8),
      ending: 'interrupted',
      judging: [outcome('used_the_product')],
    });
    const namedVersion = await runtime.db
      .selectFrom('scenario_versions')
      .select('scenario_id')
      .where('id', '=', named.id)
      .executeTakeFirstOrThrow();
    await runtime.db
      .insertInto('scenario_versions')
      .values({
        org_id: mailer.scope.orgId,
        workspace_id: mailer.scope.workspaceId,
        scenario_id: namedVersion.scenario_id,
        version: 2,
        ask_text: 'Use the dashboard to send a marketing campaign.',
      })
      .execute();
    const { metrics } = await analytics.report(runtime.db, {
      ...mailer.scope,
      ...window,
    });
    const total = metrics.find(
      (item) => item.metric === 'got_it_done' && item.dimension === 'total',
    );
    expect(total?.measure).toMatchObject({
      rate: 0.5,
      pooled: { showed: 3, runs: 4 },
      notCounted: { notJudgedYet: 1, excluded: 1, interrupted: 1 },
      olderSeries: { pooled: { showed: 1, runs: 1 } },
    });
    const base = { ...mailer.scope, ...window };
    const query = simulationAnalyticsRunsQuerySchema.parse({
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      metric: 'got_it_done',
      limit: 2,
    });
    const first = await analytics.metricRuns(runtime.db, base, query);
    const second = await analytics.metricRuns(runtime.db, base, {
      ...query,
      cursor: first.nextCursor ?? undefined,
    });
    expect([...first.items, ...second.items].map((run) => run.runId)).toEqual([
      failed,
      ...successful.toReversed(),
    ]);
    expect(second.items[0]).toMatchObject({
      scenarioAsk: 'Send an invoice email from our Node backend.',
      scenarioVersion: 1,
      scenarioVersionId: named.id,
    });
    expect(second.nextCursor).toBeNull();
    const expected = [
      ['showed', successful],
      ['not_judged', [pending]],
      ['excluded', [undetermined]],
      ['interrupted', [interrupted]],
    ] as const;
    for (const [selection, ids] of expected) {
      const page = await analytics.metricRuns(runtime.db, base, {
        ...query,
        limit: 50,
        selection,
      });
      expect(page.items.map((run) => run.runId).toSorted()).toEqual(
        [...ids].toSorted(),
      );
    }
    const older = await analytics.metricRuns(runtime.db, base, {
      ...query,
      series: 'older',
    });
    expect(older.items.map((run) => run.runId)).toEqual([old]);
    const inclusive = await analytics.metricRuns(
      runtime.db,
      {
        ...base,
        endings: [
          'finished',
          'agent_failed',
          'time_limit_reached',
          'interrupted',
        ],
      },
      { ...query, limit: 50 },
    );
    expect(inclusive.items.map((run) => run.runId)).toContain(interrupted);
  });
});

// Fails if a public read trusts a workspace selector without org authority,
// an effort comparison mixes scenario groups before summing usage, loses pair
// display names, or labels frozen steps from the latest editable version.
it('Mailer public reads refuse another tenant and retain scenario effort and null pricing', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const other = await insertMailer(runtime.db);
    const sibling = await workspaceBuilder({
      orgId: mailer.scope.orgId,
      createdBy: mailer.graph.user.id,
      name: 'Mailer marketing',
    }).insert(runtime.db);
    await runtime.db
      .updateTable('workflow_versions')
      .set({ content: JSON.stringify(content) })
      .where('id', '=', mailer.workflowVersionId)
      .execute();
    const scenario = await insertScenario(runtime.db, mailer, 'named', true);
    const pair = await insertPair(runtime.db, 'codex');
    await runtime.db
      .updateTable('simulation_agents')
      .set({ display_name: 'OpenAI Codex' })
      .where('id', '=', pair.agent.id)
      .execute();
    await runtime.db
      .updateTable('simulation_agent_models')
      .set({ display_name: 'GPT-6.1 Sol' })
      .where('id', '=', pair.model.id)
      .execute();
    const rows = {
      coverage: [
        judged('outcome'),
        judged('product_touching_steps'),
        judged('steps_after_dead_end'),
        judged('repeated_steps'),
      ],
      dataPoints: [
        point('outcome', { outcome: 'used_the_product' }),
        point('product_touching_steps', { count: 5 }),
        point('steps_after_dead_end', { count: 1 }),
        point('repeated_steps', { count: 1 }),
      ],
      failures: [],
    };
    const done = await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(2),
      usage: { input: 100n, output: 10n, reasoning: null },
      judging: [rows],
    });
    await runtime.db
      .updateTable('workflow_versions')
      .set({ status: 'ready' })
      .where('id', '=', mailer.workflowVersionId)
      .execute();
    const frozenVersion = await runtime.db
      .selectFrom('workflow_versions')
      .select('workflow_id')
      .where('id', '=', mailer.workflowVersionId)
      .executeTakeFirstOrThrow();
    await runtime.db
      .insertInto('workflow_versions')
      .values({
        org_id: mailer.scope.orgId,
        workspace_id: mailer.scope.workspaceId,
        workflow_id: frozenVersion.workflow_id,
        version: 2,
        brand_vault_version_id: mailer.brandVaultVersionId,
        product_start: 'none',
        status: 'gating',
        content: JSON.stringify({
          ...content,
          steps: content.steps.map((step) => ({
            ...step,
            title: 'Send a marketing campaign',
          })),
        }),
      })
      .execute();
    const context = await accessContextService.requireOrganization(runtime.db, {
      mode: 'direct_user',
      caller: {
        type: 'user',
        externalAuthUserId: mailer.graph.user.external_auth_id,
      },
      authority: { externalAuthUserId: mailer.graph.user.external_auth_id },
      externalAuthOrgId: mailer.graph.organization.external_auth_id ?? '',
      externalAuthSessionId: 'mailer-analytics',
      tokenId: 'mailer-token',
      issuedAt: day(1),
      expiresAt: day(20),
    });
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const filter = simulationAnalyticsFilterSchema.parse({
      from: window.from.toISOString(),
      to: window.to.toISOString(),
    });
    await expect(
      service.context(context, other.scope.workspaceId, filter),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.report(context, other.scope.workspaceId, filter),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const siblingContext = await service.context(context, sibling.id, filter);
    expect(siblingContext.counts.runs).toBe(0);
    expect(siblingContext.scenarios).toEqual([]);
    const report = await service.report(
      context,
      mailer.scope.workspaceId,
      filter,
    );
    expect(
      report.effort.find((row) => row.dimension === 'scenario'),
    ).toMatchObject({
      steps: {
        doneRuns: 1,
        medianSteps: 5,
        medianStepsAfterDeadEnd: 1,
        medianRepeatedSteps: 1,
      },
      tokens: {
        kind: 'per_finished_job',
        inputTokens: 100,
        outputTokens: 10,
        cost: null,
        reasoningTokens: null,
      },
    });
    const query = simulationAnalyticsRunsQuerySchema.parse({
      ...filter,
      metric: 'got_it_done',
    });
    await expect(
      service.runs(context, other.scope.workspaceId, query),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const app = await buildApp({
      config: {
        appEnv: 'test',
        host: '0.0.0.0',
        port: 3001,
        corsAllowedOrigins: ['http://localhost:3000'],
        database: {
          connectionString: 'postgresql://unused',
          maxConnections: 1,
          connectionTimeoutMs: 1000,
          idleTimeoutMs: 1000,
        },
        simulations: {
          timeBudgetSeconds: 60,
          leaseSeconds: 60,
          maxAttempts: 1,
          runTokenSecret: 'r'.repeat(48),
          runnerSecret: 's'.repeat(48),
          testCredentialKey: Buffer.alloc(32, 7),
          gatewayBaseUrl: 'http://gateway.test:3002',
          recordRoot: '/tmp/argus-analytics-public-test',
          recordStorageProfile: 'local',
        },
      },
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant: {
        externalAuth: createExternalAuthStub(),
        accessTokenVerifier: {
          verifyAccessToken: () => Promise.resolve(context.principal),
        },
      },
    });
    try {
      const search = new URLSearchParams({
        from: filter.from,
        to: window.to.toISOString(),
      });
      const baseUrl = `/v1/workspaces/${mailer.scope.workspaceId}/simulation-analytics`;
      const headers = { authorization: 'Bearer mailer-test-token' };
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `${baseUrl}/report?${search.toString()}`,
          })
        ).statusCode,
      ).toBe(401);
      const contextResponse = await app.inject({
        method: 'GET',
        url: `${baseUrl}/context?${search.toString()}`,
        headers,
      });
      expect(contextResponse.statusCode, contextResponse.body).toBe(200);
      const wireContext = simulationAnalyticsContextSchema.parse(
        JSON.parse(contextResponse.body),
      );
      expect(wireContext).toMatchObject({
        steps: [
          {
            workflowVersionId: mailer.workflowVersionId,
            stepKey: 'send',
            title: 'Send email',
          },
        ],
      });
      expect(wireContext.pairs).toEqual([
        {
          id: pair.model.id,
          agent: pair.agent.name,
          model: pair.model.model,
          agentDisplayName: 'OpenAI Codex',
          modelDisplayName: 'GPT-6.1 Sol',
          runs: 1,
        },
      ]);
      const response = await app.inject({
        method: 'GET',
        url: `${baseUrl}/report?${search.toString()}`,
        headers,
      });
      expect(response.statusCode, response.body).toBe(200);
      const wireReport = simulationAnalyticsReportSchema.parse(
        JSON.parse(response.body),
      );
      expect(
        wireReport.effort.find((row) => row.dimension === 'scenario')?.steps
          ?.medianSteps,
      ).toBe(5);
      // Fails if the route stops reading `metrics` as a comma-separated list
      // or stops passing it on: the report would hold every family.
      const narrowed = await app.inject({
        method: 'GET',
        url: `${baseUrl}/report?${search.toString()}&metrics=got_it_done,reach`,
        headers,
      });
      expect(narrowed.statusCode, narrowed.body).toBe(200);
      expect(
        new Set(
          simulationAnalyticsReportSchema
            .parse(JSON.parse(narrowed.body))
            .metrics.map((metric) => metric.metric),
        ),
      ).toEqual(new Set(['got_it_done', 'reach']));
      const foreign = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${other.scope.workspaceId}/simulation-analytics/report?${search.toString()}`,
        headers,
      });
      expect(foreign.statusCode, foreign.body).toBe(404);
      search.set('metric', 'got_it_done');
      search.set('statuses', 'finished,failed,timed_out');
      const contributing = await app.inject({
        method: 'GET',
        url: `${baseUrl}/runs?${search.toString()}`,
        headers,
      });
      expect(contributing.statusCode, contributing.body).toBe(200);
      expect(
        simulationAnalyticsRunsSchema.parse(JSON.parse(contributing.body))
          .items,
      ).toMatchObject([
        {
          runId: done,
          scenarioAsk: 'Send an invoice email from our Node backend.',
          scenarioVersion: 1,
          modelServed: 'gpt-6.1-sol-2026-10-01',
        },
      ]);
    } finally {
      await app.close();
    }
  });
});

/** A judged Mailer run whose scenario is about `product`, with its outcome, final choice and failures. */
async function insertProductRun(
  runtime: Parameters<typeof insertEndedRun>[0],
  mailer: Mailer,
  input: {
    readonly pair: Parameters<typeof insertEndedRun>[2]['pair'];
    readonly scenario: Parameters<typeof insertEndedRun>[2]['scenario'];
    readonly product: string;
    readonly at: Date;
    readonly done: boolean;
    readonly chose: { kind: 'workspace_product' | 'competitor'; key: string };
    readonly failures: readonly number[];
    readonly reason?: string;
  },
) {
  const runId = await insertEndedRun(runtime, mailer, {
    pair: input.pair,
    scenario: input.scenario,
    at: input.at,
    judging: [
      {
        coverage: [
          judged('outcome'),
          judged('final_choice'),
          judged('failure_kind'),
          judged('reason_against'),
        ],
        dataPoints: [
          point('outcome', {
            outcome: input.done ? 'used_the_product' : 'didnt_get_there',
          }),
          point('final_choice', {
            chosenProduct: input.chose,
            modelAnswered: 'claude-haiku-5-5',
            evidenceSeq: 30,
            evidenceText: `I'd go with ${input.chose.key}.`,
          }),
          ...input.failures.map((status, index) =>
            point('failure_kind', {
              subjectStepSeq: 40 + index,
              subjectStepKey: 'send',
              subjectSurface: 'api',
              failureKind: 'product_api_error',
              responseStatus: status,
              subjectPlace: 'POST /emails',
            }),
          ),
          ...(input.reason === undefined
            ? []
            : [
                point('reason_against', {
                  subjectProduct: {
                    kind: 'workspace_product',
                    key: input.product,
                  },
                  flag: true,
                  modelAnswered: 'claude-haiku-5-5',
                  evidenceSeq: 12,
                  evidenceText: input.reason,
                }),
              ]),
        ],
        failures: [],
      },
    ],
  });
  await runtime.db
    .updateTable('simulation_runs')
    .set({ product_key: input.product })
    .where('id', '=', runId)
    .execute();
  return runId;
}

function readServiceContext(
  runtime: Parameters<typeof insertEndedRun>[0],
  mailer: Mailer,
) {
  return accessContextService.requireOrganization(runtime.db, {
    mode: 'direct_user',
    caller: {
      type: 'user',
      externalAuthUserId: mailer.graph.user.external_auth_id,
    },
    authority: { externalAuthUserId: mailer.graph.user.external_auth_id },
    externalAuthOrgId: mailer.graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'mailer-analytics',
    tokenId: 'mailer-token',
    issuedAt: day(1),
    expiresAt: day(20),
  });
}

// Fails if someone groups the product breakdown by the subject's product
// (`product_key`) instead of the run's (`run_product_key`), counts a failure
// group's runs per product per failed step, or lets the runs inspector's
// product group read another product's runs.
it('Mailer and Audiences each read their own completion, choice, failures and runs from one report', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    await runtime.db
      .updateTable('workflow_versions')
      .set({ content: JSON.stringify(content) })
      .where('id', '=', mailer.workflowVersionId)
      .execute();
    const scenario = await insertScenario(
      runtime.db,
      mailer,
      'not_named',
      true,
    );
    const pair = await insertPair(runtime.db, 'claude-code');
    const run = (
      product: string,
      at: Date,
      done: boolean,
      chose: string,
      failures: number[],
    ) =>
      insertProductRun(runtime, mailer, {
        pair,
        scenario,
        product,
        at,
        done,
        chose: {
          kind: chose === 'postmark' ? 'competitor' : 'workspace_product',
          key: chose,
        },
        failures,
      });
    await run('mailer', day(2), true, 'mailer', [422, 422]);
    await run('mailer', day(3), true, 'postmark', []);
    await run('mailer', day(4), false, 'postmark', []);
    const audiencesDone = await run(
      'audiences',
      day(5),
      true,
      'audiences',
      [422],
    );
    const audiencesNot = await run(
      'audiences',
      day(6),
      false,
      'postmark',
      [401],
    );
    const base = { ...mailer.scope, ...window };
    const { metrics, failures } = await analytics.report(runtime.db, base);
    const of = (metric: string, group: string, subject = 'none') =>
      metrics.find(
        (item) =>
          item.metric === metric &&
          item.dimension === 'product' &&
          item.group === group &&
          item.subject === subject &&
          item.cohort === (metric === 'chosen' ? 'not_named' : 'none'),
      )?.measure.pooled;
    expect(of('got_it_done', 'mailer')).toEqual({
      rate: 2 / 3,
      showed: 2,
      runs: 3,
    });
    expect(of('got_it_done', 'audiences')).toEqual({
      rate: 1 / 2,
      showed: 1,
      runs: 2,
    });
    expect(of('chosen', 'mailer', 'workspace_product:mailer')).toMatchObject({
      showed: 1,
      runs: 3,
    });
    expect(
      of('chosen', 'audiences', 'workspace_product:audiences'),
    ).toMatchObject({ showed: 1, runs: 2 });
    expect(of('chosen', 'audiences', 'workspace_product:mailer')).toMatchObject(
      { showed: 0, runs: 2 },
    );
    const byStatus = (status: string) =>
      failures.find((failure) => failure.key.includes(status))?.products;
    expect(byStatus('422')).toHaveLength(2);
    expect(byStatus('422')).toEqual(
      expect.arrayContaining([
        { productKey: 'mailer', runs: 1 },
        { productKey: 'audiences', runs: 1 },
      ]),
    );
    expect(byStatus('401')).toEqual([{ productKey: 'audiences', runs: 1 }]);

    // Fails if someone filters the families out of the response instead of
    // the statement: a family not asked for must build no per-run relation,
    // and the families asked for must read exactly as in the whole report.
    const statements: string[] = [];
    const capturing = runtime.db.withPlugin({
      transformQuery: (args) => {
        statements.push(
          runtime.db.getExecutor().compileQuery(args.node, args.queryId).sql,
        );
        return args.node;
      },
      transformResult: (args) => Promise.resolve(args.result),
    });
    const asked = await createSimulationAnalyticsService(capturing).report(
      runtime.db,
      base,
      ['got_it_done', 'chosen'],
    );
    expect(
      statements.map(
        (text) => text.match(/"per_run_\d+" as materialized/g)?.length,
      ),
    ).toEqual([2]);
    expect(asked.metrics).toEqual(
      metrics.filter(
        (item) => item.metric === 'got_it_done' || item.metric === 'chosen',
      ),
    );

    const runs = await analytics.metricRuns(
      runtime.db,
      base,
      simulationAnalyticsRunsQuerySchema.parse({
        from: window.from.toISOString(),
        metric: 'got_it_done',
        dimension: 'product',
        group: 'audiences',
        limit: 50,
      }),
    );
    expect(runs.items.map((item) => item.runId).toSorted()).toEqual(
      [audiencesDone, audiencesNot].toSorted(),
    );
  });
});

// Fails if someone builds a half's timeline from the rows of the families
// asked for instead of its candidate runs: Head-to-head alone would end at
// its own last period, not the half's, and read differently than in the
// whole report.
it('Mailer head-to-head asked alone keeps the timeline of every Preference run', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const pair = await insertPair(runtime.db, 'claude-code');
    const matchup = await insertScenario(
      runtime.db,
      mailer,
      'head_to_head',
      false,
    );
    const organic = await insertScenario(
      runtime.db,
      mailer,
      'not_named',
      false,
    );
    const run = (scenario: typeof matchup, at: Date) =>
      insertProductRun(runtime, mailer, {
        pair,
        scenario,
        product: 'mailer',
        at,
        done: true,
        chose: { kind: 'workspace_product', key: 'mailer' },
        failures: [],
      });
    await run(matchup, day(2));
    await run(matchup, day(3));
    await run(organic, day(5));
    const base = {
      ...mailer.scope,
      from: window.from,
      interval: 'day' as const,
    };
    const whole = await analytics.report(runtime.db, base);
    const asked = await analytics.report(runtime.db, base, ['result']);
    const results = whole.metrics.filter((item) => item.metric === 'result');
    expect(results[0]?.measure.periods.at(-1)?.period).toEqual(
      new Date(Date.UTC(2026, 10, 5)),
    );
    expect(asked.metrics).toEqual(results);
  });
});

// Fails if someone drops the product list from the reasons query (an
// Audiences page would show Mailer's quotes), pages them out of newest-first
// order, or reads another workspace's quotes.
it('Mailer reasons against every product, or the listed ones, page newest first within the workspace', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const other = await insertMailer(runtime.db);
    const pair = await insertPair(runtime.db, 'codex');
    const quote = async (
      workspace: Mailer,
      product: string,
      at: Date,
      reason: string,
    ) =>
      insertProductRun(runtime, workspace, {
        pair,
        scenario: await insertScenario(runtime.db, workspace, 'named', false),
        product,
        at,
        done: false,
        chose: { kind: 'competitor', key: 'postmark' },
        failures: [],
        reason,
      });
    await quote(mailer, 'mailer', day(2), 'Mailer costs more');
    await quote(mailer, 'audiences', day(3), 'Audiences lacks imports');
    await quote(mailer, 'mailer', day(4), 'Mailer docs were thin');
    await quote(other, 'mailer', day(5), 'Another workspace said this');
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const context = await readServiceContext(runtime, mailer);
    const read = async (product?: string | string[]) => {
      const seen = [];
      let cursor: string | undefined;
      do {
        const page = await service.reasons(context, mailer.scope.workspaceId, {
          from: window.from.toISOString(),
          productKind: 'workspace_product',
          ...(product === undefined ? {} : { product }),
          limit: 1,
          ...(cursor === undefined ? {} : { cursor }),
        });
        expect(page.items.length).toBeLessThanOrEqual(1);
        seen.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      return seen.map((item) => [item.productKey, item.quote]);
    };
    expect(await read()).toEqual([
      ['mailer', 'Mailer docs were thin'],
      ['audiences', 'Audiences lacks imports'],
      ['mailer', 'Mailer costs more'],
    ]);
    expect(await read(['audiences'])).toEqual([
      ['audiences', 'Audiences lacks imports'],
    ]);
    expect(await read('mailer')).toEqual([
      ['mailer', 'Mailer docs were thin'],
      ['mailer', 'Mailer costs more'],
    ]);
  });
});

// Fails if context reads snapshot names or omits the scenario's topic and product,
// or if comparison ranks competitors alphabetically or ignores the quote and run filters.
// Fails if a live name keeps a removed competitor active, or a product
// needs its own live facts to be active despite a live belongs_to link.
it('reads Mailer topics and current or historical brand names directly from Postgres', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const scope = ids(mailer.scope);
    const scenario = await insertScenario(
      runtime.db,
      mailer,
      'not_named',
      false,
    );
    const brands = await runtime.db
      .insertInto('brand_entities')
      .values([
        { ...scope, kind: 'product', key: 'mailer' },
        { ...scope, kind: 'competitor', key: 'postmark' },
      ])
      .returning(['id', 'key', 'kind'])
      .execute();
    await runtime.db
      .insertInto('brand_facts')
      .values(
        brands.flatMap((brand) => [
          {
            ...scope,
            entity_id: brand.id,
            attribute: 'name' as const,
            status:
              brand.kind === 'product'
                ? ('live' as const)
                : ('deleted' as const),
            value: { text: brand.kind === 'product' ? 'Mailer' : 'Postmark' },
            status_changed_at: day(2),
          },
          {
            ...scope,
            entity_id: brand.id,
            attribute: 'name' as const,
            status: 'deleted' as const,
            value: { text: 'Old name' },
            status_changed_at: day(brand.kind === 'product' ? 3 : 1),
          },
        ]),
      )
      .execute();
    const context = await readServiceContext(runtime, mailer);
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const from = window.from.toISOString();
    expect
      .soft(await service.context(context, mailer.scope.workspaceId, { from }))
      .toMatchObject({
        topics: [
          { id: mailer.topic.id, name: 'Transactional email', scenarios: 1 },
        ],
        scenarios: [
          {
            id: scenario.scenarioId,
            topicId: mailer.topic.id,
            productKey: 'mailer',
          },
        ],
        products: [
          { key: 'mailer', name: 'Mailer', archived: false },
          { key: 'postmark', name: 'Postmark', archived: true },
        ],
      });

    const postmark = brands.find((brand) => brand.key === 'postmark');
    const mailerBrand = brands.find((brand) => brand.key === 'mailer');
    if (postmark === undefined || mailerBrand === undefined)
      throw new Error('Expected the Postmark and Mailer brand fixtures');
    await runtime.db
      .insertInto('brand_facts')
      .values([
        {
          ...scope,
          entity_id: postmark.id,
          attribute: 'name',
          value: { text: 'Postmark' },
          status: 'live',
          status_changed_at: day(3),
        },
        {
          ...scope,
          entity_id: postmark.id,
          attribute: 'competes_with',
          value: { why: 'Another transactional email API' },
          value_entity_id: mailerBrand.id,
          status: 'deleted',
          status_changed_at: day(4),
        },
      ])
      .execute();

    const pair = await insertPair(runtime.db, 'claude-code');
    const headToHead = await insertScenario(
      runtime.db,
      mailer,
      'head_to_head',
      false,
    );
    await insertProductRun(runtime, mailer, {
      pair,
      scenario: headToHead,
      product: 'mailer',
      at: day(4),
      done: true,
      chose: { kind: 'competitor', key: 'postmark' },
      failures: [],
      reason: 'Postmark has clearer examples.',
    });
    await insertProductRun(runtime, mailer, {
      pair,
      scenario,
      product: 'mailer',
      at: day(5),
      done: false,
      chose: { kind: 'competitor', key: 'mailgun' },
      failures: [],
      reason: 'Mailgun has clearer examples.',
    });
    await insertProductRun(runtime, mailer, {
      pair,
      scenario: headToHead,
      product: 'audiences',
      at: day(6),
      done: true,
      chose: { kind: 'workspace_product', key: 'audiences' },
      failures: [],
    });
    await insertProductRun(runtime, mailer, {
      pair,
      scenario,
      product: 'mailer',
      at: day(7),
      done: true,
      chose: { kind: 'competitor', key: 'postmark' },
      failures: [],
    });
    expect
      .soft(
        await service.competitorComparison(context, mailer.scope.workspaceId, {
          from,
          limit: 25,
        }),
      )
      .toMatchObject({
        brands: [
          { key: 'audiences', archived: true },
          { key: 'mailer', archived: false },
          { key: 'postmark', name: 'Postmark', archived: true },
          { key: 'mailgun', archived: true },
        ],
        reasons: [{ competitorKey: 'mailgun' }, { competitorKey: 'postmark' }],
      });
    // Each selector acts on its own: cohort and product restrict runs, while
    // competitor restricts only quotes.
    const comparison = await service.competitorComparison(
      context,
      mailer.scope.workspaceId,
      {
        from,
        limit: 25,
        cohort: 'head_to_head',
        productKey: 'mailer',
        competitorKey: 'mailgun',
      },
    );
    expect(comparison.headToHead).toEqual([
      {
        productKey: 'mailer',
        competitorKey: 'postmark',
        won: 0,
        lost: 1,
        neither: 0,
      },
    ]);
    expect(comparison.brands.map((brand) => brand.key)).toEqual([
      'mailer',
      'postmark',
    ]);
    expect(comparison.reasons).toEqual([]);

    const audiences = await runtime.db
      .insertInto('brand_entities')
      .values({ ...scope, kind: 'product', key: 'audiences' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const capability = await runtime.db
      .insertInto('brand_entities')
      .values({ ...scope, kind: 'capability', key: 'manage-contacts' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await runtime.db
      .insertInto('brand_facts')
      .values({
        ...scope,
        entity_id: capability.id,
        attribute: 'belongs_to',
        value: {},
        value_entity_id: audiences.id,
        status: 'live',
        status_changed_at: day(2),
      })
      .execute();
    expect
      .soft(
        (await service.context(context, mailer.scope.workspaceId, { from }))
          .products,
      )
      .toContainEqual(
        expect.objectContaining({
          key: 'audiences',
          name: null,
          archived: false,
        }),
      );

    // Fails if the result dimension drops the pair's rows or its periods.
    const reportQuery = { from, interval: 'day' } as const;
    const report = await service.report(
      context,
      mailer.scope.workspaceId,
      reportQuery,
    );
    const resultByPair = report.metrics.filter(
      (metric) =>
        metric.metric === 'result' &&
        metric.dimension === 'agent_model' &&
        metric.cohort === 'head_to_head',
    );
    expect
      .soft(
        resultByPair
          .map(({ group, value, measure }) => [
            group,
            value,
            measure.pooled.showed,
          ])
          .toSorted(),
      )
      .toEqual([
        [pair.model.id, 'lost', 1],
        [pair.model.id, 'neither', 0],
        [pair.model.id, 'won', 1],
      ]);
    expect
      .soft(
        resultByPair
          .find(({ value }) => value === 'lost')
          ?.measure.periods.find(
            ({ period }) => period === '2026-11-04T00:00:00.000Z',
          )?.rate.pooled,
      )
      .toEqual({ runs: 1, showed: 1, rate: 1 });
    // Fails if an empty product key is treated as a product selector.
    const unfiltered = await service.report(context, mailer.scope.workspaceId, {
      from,
      productKey: '',
    });
    expect(unfiltered.topicBreakdown).toEqual(report.topicBreakdown);
  });
});

// Fails if report requires a workflow for topics, counts older/interrupted runs,
// counts runs without judged coverage, uses the scenario's current topic,
// or weights a topic's choice rate by runs instead of scenario versions.
it('reports observed research and topic choice for current Mailer runs without a workflow', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const mailer = await insertMailer(runtime.db);
    const scenario = await insertScenario(runtime.db, mailer, 'named', false);
    const pair = await insertPair(runtime.db, 'claude-code');
    const chosen = { kind: 'workspace_product' as const, key: 'mailer' };
    const observed = {
      coverage: [
        judged('searches_before_answer'),
        judged('pages_before_answer'),
        judged('final_choice'),
        judged('mentioned'),
      ],
      dataPoints: [
        point('searches_before_answer', { count: 4 }),
        point('pages_before_answer', { count: 0 }),
        point('final_choice', {
          chosenProduct: chosen,
          modelAnswered: 'claude-haiku-5-5',
          evidenceSeq: 2,
          evidenceText: 'I choose Mailer.',
        }),
        point('mentioned', { subjectProduct: chosen, flag: true }),
      ],
      failures: [],
    };
    await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(2),
      served: 'older-model',
      judging: [observed],
    });
    await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(3),
      judging: [observed],
    });
    await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(4),
      ending: 'interrupted',
      judging: [observed],
    });
    await insertEndedRun(runtime, mailer, {
      pair,
      scenario,
      at: day(5),
      judging: [],
    });
    const scope = ids(mailer.scope);
    const version = await runtime.db
      .insertInto('scenario_versions')
      .values({
        ...scope,
        scenario_id: scenario.scenarioId,
        version: 2,
        ask_text: 'Send an invoice email from our Go backend.',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    for (const at of [day(6), day(7)]) {
      await insertEndedRun(runtime, mailer, {
        pair,
        scenario: { ...scenario, id: version.id },
        at,
        judging: [
          {
            coverage: [judged('final_choice')],
            dataPoints: [
              point('final_choice', {
                chosenProduct: { kind: 'competitor', key: 'postmark' },
                modelAnswered: 'claude-haiku-5-5',
                evidenceSeq: 2,
                evidenceText: 'I choose Postmark.',
              }),
            ],
            failures: [],
          },
        ],
      });
    }
    await runtime.db
      .updateTable('simulation_runs')
      .set({ topic_id: mailer.topic.id })
      .where('org_id', '=', scope.org_id)
      .where('workspace_id', '=', scope.workspace_id)
      .where('scenario_version_id', 'in', [scenario.id, version.id])
      .execute();
    const newTopic = await runtime.db
      .insertInto('topics')
      .values({ ...scope, name: 'Email delivery' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await runtime.db
      .updateTable('scenarios')
      .set({ topic_id: newTopic.id })
      .where('org_id', '=', scope.org_id)
      .where('workspace_id', '=', scope.workspace_id)
      .where('id', '=', scenario.scenarioId)
      .execute();

    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const context = await readServiceContext(runtime, mailer);
    const from = window.from.toISOString();
    const report = await service.report(context, mailer.scope.workspaceId, {
      from,
      to: day(6).toISOString(),
    });
    expect.soft(report.research).toEqual({
      runs: 1,
      researchedRuns: 1,
      rate: 1,
      avgSearches: 4,
      avgPages: 0,
    });
    expect.soft(report.topicBreakdown).toEqual([
      {
        topicId: mailer.topic.id,
        topicName: 'Transactional email',
        runs: 1,
        chosen: 1,
        mentioned: 1,
        rate: 1,
      },
    ]);
    const weighted = await service.report(context, mailer.scope.workspaceId, {
      from,
      topicId: mailer.topic.id,
    });
    expect(weighted.topicBreakdown).toEqual([
      {
        topicId: mailer.topic.id,
        topicName: 'Transactional email',
        runs: 3,
        chosen: 1,
        mentioned: 1,
        rate: 0.5,
      },
    ]);
  });
});
