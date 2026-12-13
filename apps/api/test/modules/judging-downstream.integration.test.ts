import { expect, it } from 'vitest';

import {
  simulationCompetitorComparisonSchema,
  simulationExecutionPageSchema,
} from '@agentrail/contracts';
import { buildApp } from '../../src/app.js';
import { createSimulationAnalyticsService } from '../../src/modules/simulation-analytics/index.js';
import { backfillJudgingBatch } from '../../src/modules/simulation-judging/backfill-service.js';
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
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  endedRunFingerprints,
  insertQueuedRun,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';

const page = { after: null, limit: 50 };

// Fails if someone ignores the current pass or leaves historical provider refusals
// and runs that never reached a model queued for judging.
it('lists judged, excluded, ended unjudged and waiting runs separately', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'not_named', false);
    const pair = await insertPair(db, 'codex');
    const judgedId = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(2),
      judging: [chose('competitor', 'postmark')],
    });
    const unjudged = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(3),
      judging: [],
    });
    const refused = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(4),
      ending: 'interrupted',
      judging: [],
    });
    await db
      .updateTable('simulation_executions')
      .set({
        provider_refusal: JSON.stringify({ reason: 'quota' }),
        provider_refused_at: day(4),
      })
      .where('run_id', '=', refused)
      .execute();
    const neverReached = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(5),
      usage: null,
      judging: [],
    });
    const baseline = await insertQueuedRun(db, {
      ...mailer.scope,
      createdBy: mailer.graph.user.id,
    });
    const waiting = await insertQueuedRun(db, {
      ...mailer.scope,
      createdBy: mailer.graph.user.id,
    });
    await db
      .updateTable('simulation_runs')
      .set({
        state: 'ended',
        ...endedRunFingerprints,
        ending: 'cancelled',
        ending_cause: 'test cancellation',
        ended_at: day(3),
      })
      .where('id', '=', baseline.run.id)
      .execute();
    await backfillJudgingBatch(
      db,
      {
        schemaVersion: 1,
        ...mailer.scope,
        reason: 'conclusions',
      },
      page,
    );

    const context = memberContextFor(mailer.graph);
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
          recordRoot: '/tmp/argus-judging-downstream-test',
          recordStorageProfile: 'local',
        },
      },
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant: {
        externalAuth: createExternalAuthStub(),
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve({
              mode: 'direct_user' as const,
              externalAuthOrgId: context.externalAuthOrgId,
              externalAuthSessionId: 'mailer-judging',
              tokenId: 'mailer-test-token',
              issuedAt: day(1),
              expiresAt: day(20),
              caller: {
                type: 'user' as const,
                externalAuthUserId: mailer.graph.user.external_auth_id,
              },
              authority: {
                externalAuthUserId: mailer.graph.user.external_auth_id,
              },
            }),
        },
      },
    });
    try {
      const response = await app.inject({
        method: 'GET',
        url: `/v1/workspaces/${mailer.scope.workspaceId}/simulations`,
        headers: { authorization: 'Bearer mailer-test-token' },
      });
      expect(response.statusCode, response.body).toBe(200);
      const { items, total } = simulationExecutionPageSchema.parse(
        response.json(),
      );
      expect(total).toBe(6);
      const byId = new Map(items.map((item) => [item.runId, item]));
      expect(byId.get(judgedId)).toMatchObject({
        judgingStatus: 'judged',
        runValidity: 'valid',
        conclusion: { kind: 'competitor', label: 'Chose a competitor' },
      });
      expect(byId.get(unjudged)).toMatchObject({
        judgingStatus: 'queued',
        conclusion: null,
      });
      expect(byId.get(refused)).toMatchObject({
        judgingStatus: 'skipped',
        runValidity: 'excluded_provider_refusal',
        conclusion: null,
      });
      expect(byId.get(neverReached)).toMatchObject({
        judgingStatus: 'skipped',
        runValidity: 'excluded_never_reached_model',
        conclusion: null,
      });
      expect(byId.get(baseline.run.id)).toMatchObject({
        judgingStatus: 'skipped',
        runValidity: 'excluded_baseline',
        conclusion: null,
      });
      expect(byId.get(waiting.run.id)).toMatchObject({
        judgingStatus: null,
        conclusion: null,
      });
    } finally {
      await app.close();
    }
  });
});

// Fails if the completion denominator admits an unknown outcome, or the used stage requires mention.
it('excludes unmeasurable completion and retains use independent of mention', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    await db
      .updateTable('workflow_versions')
      .set({
        content: JSON.stringify({
          schemaVersion: 1,
          steps: [
            {
              key: 'send',
              title: 'Send an email',
              cites: ['01a1a517-edb6-7b77-8b3a-4e69cb9b0001'],
              alternatives: [
                {
                  key: 'send_api',
                  surface: 'api',
                  match: {
                    kind: 'request',
                    method: 'POST',
                    host: 'api.example.com',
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
                  key: 'request_ok',
                  kind: 'request',
                  method: 'POST',
                  host: 'api.example.com',
                  path: '/emails',
                  status: '2xx',
                },
              ],
            },
          ],
          claimKeys: [],
          seed: [],
        }),
      })
      .where('id', '=', mailer.workflowVersionId)
      .execute();
    const ask = await insertScenario(db, mailer, 'named', true);
    const pair = await insertPair(db, 'codex');
    const product = { kind: 'workspace_product', key: 'mailer' } as const;
    for (const [at, value] of [
      [day(2), 'done_expected_route'],
      [day(3), 'undetermined'],
      [day(4), 'unobservable'],
      [day(5), 'didnt_get_there'],
    ] as const) {
      await insertEndedRun(runtime, mailer, {
        pair,
        scenario: ask,
        at,
        judging: [
          {
            coverage: [
              ...outcome(value).coverage,
              judged('step_reached'),
              judged('surface_used'),
              judged('mentioned'),
              judged('used_product'),
            ],
            dataPoints: [
              ...outcome(value).dataPoints,
              point('step_reached', {
                subjectStepKey: 'send',
                subjectSurface: 'api',
                flag: true,
              }),
              point('surface_used', { subjectSurface: 'api', count: 1 }),
              ...(value === 'done_expected_route'
                ? [point('used_product', { subjectProduct: product })]
                : []),
            ],
            failures: [],
          },
        ],
      });
    }
    const analytics = createSimulationAnalyticsService();
    const surfaces = await analytics.surfaces(db, {
      ...mailer.scope,
      ...window,
    });
    expect(
      surfaces.find((r) => r.surface === 'api')?.didTheJobThrough,
    ).toMatchObject({
      pooled: { showed: 1, runs: 2 },
      notCounted: { excluded: 2 },
    });
    const report = await analytics.report(db, { ...mailer.scope, ...window });
    expect(
      report.metrics.find(
        (metric) => metric.metric === 'used_product' && metric.cohort === 'all',
      )?.measure.pooled,
    ).toEqual({ rate: 0.25, showed: 1, runs: 4 });
  });
});

// Fails if reason quotes use the named alternative rather than the actual choice,
// or if lookup ignores docs coverage, the filter, or the observed date span.
// Fails if pooled rivals deduplicate brand-run counts or depend on the quote page,
// if discovery inherits the choice denominator, or if the drop changes sign.
it('serves the comparison with independent stages, a daily fallback, and competitor quotes', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'head_to_head', false);
    const pair = await insertPair(db, 'codex');
    const other = await insertPair(db, 'claude-code');
    const product = { kind: 'workspace_product', key: 'mailer' } as const;
    const mailgun = { kind: 'competitor', key: 'mailgun' } as const;
    const choice = chose('competitor', 'mailgun');
    const quote = 'Mailer has a shorter retention window.';
    const lost = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(2),
      judging: [
        {
          coverage: [
            ...choice.coverage,
            judged('visited_docs'),
            judged('used_product'),
            judged('discovered'),
            judged('mentioned'),
            judged('reason_against'),
          ],
          dataPoints: [
            ...choice.dataPoints,
            point('visited_docs', {
              subjectProduct: mailgun,
              evidenceSeq: 5,
              evidenceText: 'docs.example.com/send',
            }),
            point('used_product', { subjectProduct: mailgun }),
            point('discovered', { subjectProduct: mailgun, flag: true }),
            point('discovered', {
              subjectProduct: { kind: 'competitor', key: 'postmark' },
              flag: true,
            }),
            point('reason_against', {
              subjectProduct: product,
              flag: true,
              evidenceSeq: 25,
              evidenceText: quote,
              modelAnswered: 'model',
            }),
          ],
          failures: [],
        },
      ],
    });
    await insertEndedRun(runtime, mailer, {
      pair: other,
      scenario: ask,
      at: day(3),
      judging: [chose('workspace_product', 'mailer')],
    });
    const context = memberContextFor(mailer.graph);
    const { createSimulationAnalyticsReadService, simulationAnalyticsRoutes } =
      await import('../../src/modules/simulation-analytics/index.js');
    const { default: Fastify } = await import('fastify');
    const { serializerCompiler, validatorCompiler } =
      await import('@fastify/type-provider-zod');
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
    try {
      const from = day(1).toISOString();
      const to = day(20).toISOString();
      const url = `/v1/workspaces/${mailer.scope.workspaceId}/simulation-analytics/competitor-comparison?from=${from}&to=${to}&agentModelId=${pair.model.id}`;
      async function read(path = url) {
        const response = await app.inject({ method: 'GET', url: path });
        expect(response.statusCode, response.body).toBe(200);
        return simulationCompetitorComparisonSchema.parse(response.json());
      }
      const daily = await read();
      expect(daily).toMatchObject({
        granularity: 'day',
        headToHead: [
          {
            productKey: 'mailer',
            competitorKey: 'postmark',
            won: 0,
            lost: 0,
            neither: 1,
          },
        ],
        reasons: [
          {
            competitorKey: 'mailgun',
            quotes: [{ runId: lost, quote, seq: 25 }],
          },
        ],
      });
      expect(daily.brands.find((r) => r.key === 'mailgun')).toMatchObject({
        funnel: {
          discovered: { count: 1, runs: 1 },
          visitedDocs: { count: 1, runs: 1 },
          mentioned: { count: 0, runs: 1 },
          usedInCode: { count: 1, runs: 1 },
          chosen: { count: 1, runs: 1, share: 1, interval: { high: 1 } },
        },
        largestDrop: { stage: 'mentioned', percentagePoints: -100 },
        discoveredShare: [
          { count: 1, runs: 1, period: '2026-11-02T00:00:00.000Z' },
        ],
        chosenShare: [
          { count: 1, runs: 1, period: '2026-11-02T00:00:00.000Z' },
        ],
      });
      expect(daily.rivals.discovered).toMatchObject({
        count: 2,
        runs: 2,
        share: 1,
      });
      expect(
        daily.brands.find((r) => r.key === 'mailer')?.largestDrop,
      ).toBeNull();
      const noQuotes = await read(`${url}&competitorKey=postmark&limit=1`);
      expect(noQuotes.reasons).toEqual([]);
      expect(noQuotes.rivals).toEqual(daily.rivals);
      const combined = await read(`${url},${other.model.id}`);
      expect(combined.brands.find((r) => r.key === 'mailgun')).toMatchObject({
        discoveredShare: [
          { count: 1, runs: 1, period: '2026-11-02T00:00:00.000Z' },
          {
            count: 0,
            runs: 0,
            share: null,
            period: '2026-11-03T00:00:00.000Z',
          },
        ],
        chosenShare: [
          { count: 1, runs: 1, period: '2026-11-02T00:00:00.000Z' },
          { count: 0, runs: 1, period: '2026-11-03T00:00:00.000Z' },
        ],
      });
      const report = await app.inject({
        method: 'GET',
        url:
          url.replace('/competitor-comparison?', '/report?') +
          `,${other.model.id}`,
      });
      expect(report.statusCode, report.body).toBe(200);
      expect(report.json()).toMatchObject({
        kpiBands: { headToHeadWinRate: 'winning' },
      });
      await insertEndedRun(runtime, mailer, {
        pair,
        scenario: ask,
        at: day(17),
        judging: [chose('workspace_product', 'mailer')],
      });
      expect(await read()).toMatchObject({
        granularity: 'week',
        headToHead: [{ won: 1, lost: 0, neither: 1 }],
      });
    } finally {
      await app.close();
    }
  });
});

// Fails if a classified non-product error or a legacy not_a_problem reaches Recommendations.
it('removes protocol probes, agent mistakes and cleared gates from legacy failures', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'named', true);
    const pair = await insertPair(db, 'codex');
    const faultClasses = [
      'agent_mistake',
      'expected_gate_cleared',
      'protocol_probe',
      'product_bug',
    ] as const;
    const failures = faultClasses.flatMap((faultClass, index) => {
      const seq = index + 1;
      return [
        point('failure_kind', {
          subjectStepSeq: seq,
          subjectPlace: 'POST /emails',
          failureKind: 'product_api_error',
        }),
        point('product_error', {
          subjectStepSeq: seq,
          faultClass,
          requestSummary: 'POST /emails',
        }),
      ];
    });
    await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(2),
      judging: [
        {
          coverage: [
            judged('failure_kind'),
            judged('product_error'),
            judged('company_host_visited'),
          ],
          dataPoints: [
            ...failures,
            point('failure_kind', {
              subjectStepSeq: 8,
              subjectPlace: 'GET /made-up',
              failureKind: 'not_a_problem',
            }),
            point('company_host_visited', {}),
          ],
          failures: [],
        },
      ],
    });
    const rows = await createSimulationAnalyticsService().readPassRuns(
      db,
      mailer.scope,
      { since: day(1) },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      companyHostVisited: false,
      failures: [{ seq: 4, failureKind: 'product_api_error' }],
    });
  });
});

// Fails if someone treats every standing refusal as the run's ending, or uses
// code use as the previous stage for a choice made in a comparison.
it('counts an agent_failed comparison that stored a provider refusal', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const db = runtime.db;
    const mailer = await insertMailer(db);
    const ask = await insertScenario(db, mailer, 'not_named', false);
    const pair = await insertPair(db, 'codex');
    const postmark = { kind: 'competitor', key: 'postmark' } as const;
    const choice = chose(postmark.kind, postmark.key);
    const failed = await insertEndedRun(runtime, mailer, {
      pair,
      scenario: ask,
      at: day(2),
      ending: 'agent_failed',
      judging: [
        {
          coverage: [...choice.coverage, judged('mentioned')],
          dataPoints: [
            ...choice.dataPoints,
            point('mentioned', { subjectProduct: postmark, flag: true }),
          ],
          failures: [],
        },
      ],
    });
    await db
      .updateTable('simulation_executions')
      .set({
        provider_refusal: JSON.stringify({ reason: 'quota' }),
        provider_refused_at: day(2),
      })
      .where('run_id', '=', failed)
      .execute();

    const report = await createSimulationAnalyticsService().report(db, {
      ...mailer.scope,
      ...window,
    });
    const chosen = report.metrics.find(
      (metric) =>
        metric.metric === 'chosen' &&
        metric.cohort === 'all' &&
        metric.productKey === postmark.key,
    );
    expect(chosen?.measure).toMatchObject({
      pooled: { showed: 1, runs: 1 },
      ofPrevious: { reached: 1, of: 1 },
    });
  });
});
