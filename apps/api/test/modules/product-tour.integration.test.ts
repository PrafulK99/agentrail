import {
  journeyAlertsResponseSchema,
  journeyAlertsTableResponseSchema,
  journeyAlertStopResponseSchema,
  journeyAlertStopTableResponseSchema,
  attributeValueSchemas,
  type BrandVaultResponse,
  type SimulationAnalyticsReport,
  type SimulationRunSummaryResponse,
} from '@agentrail/contracts';
import { expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { ids, sampleId } from '../../src/modules/product-tour/data/company.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { userBuilder } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

const now = new Date('2026-08-15T12:00:00.000Z');
const config: ApiConfig = {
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
};
const externalAuthUserId = 'product-tour-person';
const token = {
  issuedAt: now,
  expiresAt: new Date('2026-08-15T13:00:00.000Z'),
  tokenId: 'tour-test',
};
const authority = { externalAuthUserId };
const otherUserId = 'product-tour-other-person';
const principals: Record<string, AuthenticatedPrincipal> = {
  human: {
    ...token,
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId },
    authority,
    externalAuthSessionId: 'tour-test',
  },
  other: {
    ...token,
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: otherUserId },
    authority: { externalAuthUserId: otherUserId },
    externalAuthSessionId: 'tour-other',
  },
  agent: {
    ...token,
    mode: 'claimed_agent',
    caller: { type: 'agent', ref: 'tour-agent' },
    authority,
    externalAuthOrgId: 'tour-org',
    scopes: [],
  },
  connected: {
    ...token,
    mode: 'connected_app',
    caller: { type: 'app', ref: 'tour-connected-app', interface: 'mcp' },
    authority,
    externalAuthOrgId: 'tour-org',
    externalAuthSessionId: 'tour-consent',
    readOnly: true,
  },
};

const paths = [
  'context',
  'onboarding',
  'ask-agentrail/conversations',
  'journeys?page=1&pageSize=3&who=agent&minSteps=2',
  'journeys/summary',
  `journeys/${ids.journey}/inspection`,
  `journeys/${ids.journey}/inspection/steps?limit=5`,
  'journey-sources',
  'agent-tools/summary',
  'recommendations?status=open',
  'workflows',
  'workflows/options',
  'scenarios',
  'scenario-options',
  'simulation-analytics/context',
  'simulation-analytics/report',
  'simulation-analytics/reasons',
  'simulation-analytics/efficiency',
  'simulation-analytics/places',
  'topics',
  'tags',
  'pr-checks',
  'agent-readiness/settings',
  'agent-readiness/scans',
  `agent-readiness/scans/${ids.scan}`,
  'simulations',
  'simulations/summary',
  'simulations/agent-models',
  'journey-alerts?period=7d',
  'plugins',
  'feedback-projects',
  `feedback-projects/${ids.project}/placements`,
  'brand-vault',
  'brand-vault/research',
  `recommendations/${ids.recommendation}`,
  `workflows/${ids.workflow}`,
  `journeys/${ids.journey}/workflow-attempts`,
  `simulations/${ids.run}`,
  `simulations/${ids.run}/attempts`,
  `simulations/${ids.run}/journey`,
  `simulations/${ids.run}/logs`,
  `simulations/${ids.run}/results`,
  `simulations/${ids.run}/diff`,
  `simulations/${ids.run}/network`,
  'simulations/repositories',
  `plugins/${sampleId(111)}`,
  `plugins/${sampleId(111)}/inspections`,
  `plugins/${sampleId(111)}/performance?environment=production`,
  'simulation-starter-repositories',
  'test-credentials',
  'access',
  `journey-alerts/stops/${ids.stop}?period=7d`,
  `journey-alerts/stops/${ids.stop}/journeys?period=7d`,
  `plugins/${sampleId(111)}/usage`,
  `plugins/${sampleId(111)}/usage/tools`,
  `brand-vault/facts/${sampleId(171)}/sources`,
  'simulations/settings',
  'simulation-analytics/runs',
  'simulation-analytics/comparison?from=2026-08-01T00:00:00Z&to=2026-08-16T00:00:00Z',
  `workflows/${ids.workflow}/tracking`,
  `workflows/${ids.workflow}/performance?environment=production`,
  'attempt-namespaces',
  'get-started',
];

// Fails if a stop loses its registered read, serves a response the contract
// rejects, or acquires a dependency on live tenant membership. Also exercises
// the queries and authentication paths that differ from the default reads.
it('serves every sample read to an active person without tenant membership', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    await userBuilder({ externalAuthId: externalAuthUserId }).insert(
      runtime.db,
    );
    const app = await buildApp({
      config,
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: (name) => {
            const principal = principals[name];
            if (!principal) throw new Error('Unexpected test credential');
            return Promise.resolve(principal);
          },
        },
        agentCredentialValidator: {
          validateCredential: ({ registrationId }) =>
            Promise.resolve({
              registrationId,
              credentialStatus: 'valid',
              registrationStatus: 'verified',
              externalAuthOrgId: 'tour-org',
            }),
        },
        externalAuth: createExternalAuthStub(),
        now: () => now,
      },
    });
    try {
      const get = (tail: string, auth: string | null = 'human') =>
        app.inject({
          method: 'GET',
          url: `/v1/product-tour/${tail}`,
          ...(auth ? { headers: { authorization: `Bearer ${auth}` } } : {}),
        });
      async function read<T>(tail: string) {
        const response = await get(tail);
        expect(response.statusCode, `${tail} ${response.body}`).toBe(200);
        return response.json<T>();
      }

      const agentProgress = await app.inject({
        method: 'GET',
        url: '/v1/me/tour-progress',
        headers: { authorization: 'Bearer agent' },
      });
      expect(agentProgress.statusCode).toBe(403);
      for (const tail of paths) await read(tail);
      expect(await read('context')).toMatchObject({
        organization: { id: ids.org, name: 'Kestrel' },
      });
      expect(await read('journeys?who=person&page=1&pageSize=3')).toMatchObject(
        { items: [], total: 0 },
      );
      expect(await read('journeys?page=2&pageSize=2')).toMatchObject({
        items: [expect.anything()],
        total: 3,
      });
      expect(await read('recommendations?status=open')).toMatchObject({
        items: [{ id: ids.recommendation, status: 'open' }],
      });
      expect(await read('recommendations?status=fixed')).toMatchObject({
        items: [{ id: ids.fixedRecommendation, status: 'fixed' }],
      });
      // The empty Muted filter still counts visible Open and Fixed rows.
      expect(await read('recommendations?status=muted')).toEqual({
        items: [],
        nextCursor: null,
        counts: {
          status: { open: 1, fixed: 1, muted: 0 },
          stage: { find: 0, choose: 0, use: 0 },
        },
      });
      for (const status of ['waiting', 'running']) {
        expect(await read(`simulations?status=${status}&pageSize=1`)).toEqual({
          page: 1,
          pageSize: 1,
          items: [],
          total: 0,
        });
      }
      const grouped = await read<SimulationRunSummaryResponse>(
        'simulations/summary?groupBy=agent',
      );
      expect(grouped.groups?.map(({ key, runs }) => ({ key, runs }))).toEqual([
        { key: 'claude-code', runs: 14 },
        { key: 'codex', runs: 14 },
      ]);
      const daily = await read<SimulationRunSummaryResponse>(
        'simulations/summary?interval=day',
      );
      expect(daily.periods?.map(({ period }) => period)).toContain(
        '2026-08-15T00:00:00.000Z',
      );
      const scans = await read<{ items: { state: string }[] }>(
        'agent-readiness/scans',
      );
      expect(scans.items).not.toHaveLength(0);
      expect(new Set(scans.items.map(({ state }) => state))).toEqual(
        new Set(['ended']),
      );
      expect(await read('brand-vault/research')).toMatchObject({
        newestRun: { status: 'finished' },
      });
      const checks = await read<{ items: { checkedAt: string }[] }>(
        'pr-checks',
      );
      expect(checks.items).not.toHaveLength(0);
      for (const { checkedAt } of checks.items) {
        expect(Date.parse(checkedAt)).toBeGreaterThan(
          now.getTime() - 14 * 86400000,
        );
        expect(Date.parse(checkedAt)).toBeLessThanOrEqual(now.getTime());
      }
      const alerts24h = await read<{
        jobs: {
          stopped: number;
          steps: { lines: { answers: { answer: string }[] }[] }[];
        }[];
        outside: { stopped: number; answer: string }[];
      }>('journey-alerts?period=24h');
      const alerts7d = await read<{
        jobs: { stopped: number; perDay: { day: string }[] }[];
        outside: { stopped: number; answer: string }[];
      }>('journey-alerts?period=7d');
      const alerts30d = await read<{
        jobs: { stopped: number; perDay: { day: string }[] }[];
        outside: { stopped: number; answer: string }[];
      }>('journey-alerts?period=30d');
      expect(
        alerts7d.jobs.flatMap(({ perDay }) => perDay.map(({ day }) => day)),
      ).toContain('2026-08-15');
      // Fails if sample alerts return identical counts for 7d and 30d, hardcode
      // the outside stop across periods, or put prose instead of status codes
      // into `answer`.
      expect(alerts24h.jobs[0]?.stopped).toBeLessThan(
        alerts7d.jobs[0]?.stopped ?? 0,
      );
      expect(alerts7d.jobs[0]?.stopped).toBeLessThan(
        alerts30d.jobs[0]?.stopped ?? 0,
      );
      expect(alerts24h.outside[0]?.stopped).toBeLessThan(
        alerts7d.outside[0]?.stopped ?? 0,
      );
      expect(alerts7d.outside[0]?.stopped).toBeLessThan(
        alerts30d.outside[0]?.stopped ?? 0,
      );
      expect(alerts24h.jobs[0]?.steps[0]?.lines[0]?.answers[0]?.answer).toBe(
        '403',
      );
      expect(alerts24h.outside[0]?.answer).toBe('404');
      // Fails if either tour route omits the opt-in projection or adds fields
      // to the strict legacy responses.
      const legacyList = journeyAlertsResponseSchema.parse(
        await read('journey-alerts'),
      );
      const tableList = journeyAlertsTableResponseSchema.parse(
        await read('journey-alerts?view=table'),
      );
      expect(tableList.jobs).toEqual(legacyList.jobs);
      expect(tableList.outside).toEqual(legacyList.outside);
      expect(tableList.alerts).toHaveLength(2);
      expect(tableList.counts).toEqual({ open: 2, resolved: 0, muted: 0 });
      const stopPath = `journey-alerts/stops/${ids.stop}`;
      const legacyStop = journeyAlertStopResponseSchema.parse(
        await read(stopPath),
      );
      const { state, muted, number, ...detail } =
        journeyAlertStopTableResponseSchema.parse(
          await read(`${stopPath}?view=table`),
        );
      expect({ state, muted, number }).toEqual({
        state: 'open',
        muted: false,
        number: 1,
      });
      expect(detail).toEqual(legacyStop);
      // Fails if a fact passes the outer response schema but crashes its Brand Vault renderer.
      const vault = await read<BrandVaultResponse>('brand-vault');
      for (const { facts } of vault.entities)
        for (const fact of facts)
          expect
            .soft(() => attributeValueSchemas[fact.attribute].parse(fact.value))
            .not.toThrow();

      const report = await read<SimulationAnalyticsReport>(
        'simulation-analytics/report',
      );
      // Fails if completion periods fall below the chart's minimum sample size.
      for (const dimension of ['product', 'agent_model']) {
        const completion = report.metrics.filter(
          (metric) =>
            metric.dimension === dimension && metric.metric === 'got_it_done',
        );
        expect(completion.length).toBeGreaterThan(0);
        for (const { measure } of completion) {
          expect(measure.periods.length).toBeGreaterThan(0);
          expect
            .soft(
              measure.periods.every(
                ({ rate }) => rate.enoughRuns && rate.pooled.runs >= 10,
              ),
            )
            .toBe(true);
        }
      }
      // Fails if the default cohort lacks the rows used by Who wins, the table or the per-agent chart.
      for (const name of ['choice', 'chosen'])
        for (const dimension of ['total', 'product', 'agent_model'])
          expect
            .soft(
              report.metrics.some(
                (metric) =>
                  metric.metric === name &&
                  metric.dimension === dimension &&
                  metric.cohort === 'not_named' &&
                  metric.measure.periods.some(({ rate }) => rate.enoughRuns),
              ),
            )
            .toBe(true);

      const missing = sampleId(900);
      for (const tail of [
        `journeys/${missing}/inspection`,
        `journeys/${missing}/inspection/steps`,
        `agent-readiness/scans/${missing}`,
        `feedback-projects/${missing}/placements`,
      ])
        expect((await get(tail)).statusCode).toBe(404);
      expect((await get('context', null)).statusCode).toBe(401);
      expect((await get('context', 'agent')).statusCode).toBe(403);
      // The REST authentication guard rejects MCP-only credentials before the human guard.
      expect((await get('context', 'connected')).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});

// Fails if a person can read another person's progress, if Skip ends another
// tour, or if a late progress write implicitly replays an ended tour.
it('stores progress independently for each person and tour', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    for (const person of [externalAuthUserId, otherUserId]) {
      await userBuilder({ externalAuthId: person }).insert(runtime.db);
    }
    const app = await buildApp({
      config,
      database: { ...runtime, close: () => Promise.resolve() },
      authTenant: {
        accessTokenVerifier: {
          verifyAccessToken: (name) => {
            const principal = principals[name];
            if (!principal) throw new Error('Unexpected test credential');
            return Promise.resolve(principal);
          },
        },
        externalAuth: createExternalAuthStub(),
        now: () => now,
      },
    });
    const base = '/v1/me/tour-progress';
    const human = { authorization: 'Bearer human' };
    const other = { authorization: 'Bearer other' };
    const save = (tourId: string, status: string, lastStepId?: string) =>
      app.inject({
        method: 'PATCH',
        url: `${base}/${tourId}`,
        headers: human,
        payload: { status, lastStepId },
      });
    try {
      expect((await save('home', 'in_progress', 'composer')).statusCode).toBe(
        200,
      );
      expect(
        (await save('journeys', 'in_progress', 'stopped')).statusCode,
      ).toBe(200);
      expect((await save('home', 'skipped')).statusCode).toBe(200);
      expect((await save('home', 'in_progress', 'homeShort')).json()).toEqual({
        tourId: 'home',
        status: 'skipped',
        lastStepId: null,
      });
      const progress = await app.inject({
        method: 'GET',
        url: base,
        headers: human,
      });
      expect(progress.json()).toEqual({
        tours: [
          { tourId: 'home', status: 'skipped', lastStepId: null },
          { tourId: 'journeys', status: 'in_progress', lastStepId: 'stopped' },
        ],
      });
      expect(
        (await app.inject({ method: 'GET', url: base, headers: other })).json(),
      ).toEqual({ tours: [] });
      const replay = `${base}/home/replay`;
      expect(
        (await app.inject({ method: 'POST', url: replay, headers: other }))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({ method: 'POST', url: replay, headers: human })
        ).json(),
      ).toEqual({
        tourId: 'home',
        status: 'in_progress',
        lastStepId: null,
      });
      expect((await save('home', 'completed', 'homeShort')).json()).toEqual({
        tourId: 'home',
        status: 'completed',
        lastStepId: null,
      });
      const stored = await runtime.db
        .selectFrom('user_tour_progress')
        .select(['completed_at', 'replay_count'])
        .where('tour_id', '=', 'home')
        .executeTakeFirstOrThrow();
      expect(stored).toEqual({ completed_at: now, replay_count: 1 });
    } finally {
      await app.close();
    }
  });
});
