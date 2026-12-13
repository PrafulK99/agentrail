import { expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  executionComparisonQuerySchema,
  executionComparisonSchema,
} from '@agentrail/contracts';
import { accessContextService } from '../../src/access/access-context-service.js';
import { createSimulationAnalyticsReadService } from '../../src/modules/simulation-analytics/index.js';
import { readExecutionComparison } from '../../src/modules/simulation-analytics/execution-comparison-repository.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  day,
  window,
  insertMailer,
  insertScenario,
  insertPair,
  insertEndedRun,
  type Mailer,
} from '../support/analytics-builders.js';
import { workspaceBuilder } from '../support/auth-tenancy-builders.js';
import type { DatabaseRuntime } from '@agentrail/db';

const query = executionComparisonQuerySchema.parse({
  from: window.from.toISOString(),
  to: window.to.toISOString(),
});
async function caller(runtime: DatabaseRuntime, workspace: Mailer) {
  return accessContextService.requireOrganization(runtime.db, {
    mode: 'direct_user',
    caller: {
      type: 'user',
      externalAuthUserId: workspace.graph.user.external_auth_id,
    },
    authority: { externalAuthUserId: workspace.graph.user.external_auth_id },
    externalAuthOrgId: workspace.graph.organization.external_auth_id ?? '',
    externalAuthSessionId: 'comparison-fixture',
    tokenId: 'comparison-token',
    issuedAt: day(1),
    expiresAt: day(20),
  });
}
async function hardware(runtime: DatabaseRuntime, workspace: Mailer) {
  await runtime.db
    .updateTable('simulation_executions')
    .set({ cpus: 4, memory_bytes: 8_000_000_000n })
    .where('org_id', '=', workspace.scope.orgId)
    .where('workspace_id', '=', workspace.scope.workspaceId)
    .execute();
}

// Fails if the matched-scenario predicate is removed, or the period follows creation instead of ending.
it('counts only the exact shared scenario versions and ending period, excluding gates and mismatched scenarios', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const workspace = await insertMailer(runtime.db);
    const shared = await insertScenario(runtime.db, workspace, 'named', true);
    const unmatched = await insertScenario(
      runtime.db,
      workspace,
      'named',
      true,
    );
    const first = await insertPair(runtime.db, 'codex');
    const second = await insertPair(runtime.db, 'claude-code');
    const normal = await insertEndedRun(runtime, workspace, {
      pair: first,
      scenario: shared,
      at: day(3),
      judging: [],
    });
    const failure = await insertEndedRun(runtime, workspace, {
      pair: second,
      scenario: shared,
      at: day(4),
      ending: 'agent_failed',
      judging: [],
    });
    const servedVariant = await insertEndedRun(runtime, workspace, {
      pair: first,
      scenario: shared,
      at: day(4),
      served: 'another-served-model',
      judging: [],
    });
    const excluded = await insertEndedRun(runtime, workspace, {
      pair: first,
      scenario: unmatched,
      at: day(5),
      judging: [],
    });
    const gate = await insertEndedRun(runtime, workspace, {
      pair: first,
      scenario: shared,
      at: day(6),
      judging: [],
    });
    await runtime.db
      .updateTable('simulation_runs')
      .set({
        run_kind: 'gate',
        gate_run: 'known_good',
        scenario_version_id: null,
        scenario_kind: null,
      })
      .where('id', '=', gate)
      .execute();
    const outside = await insertEndedRun(runtime, workspace, {
      pair: second,
      scenario: shared,
      at: day(20),
      judging: [],
    });
    await runtime.db
      .updateTable('simulation_runs')
      .set({ created_at: day(1) })
      .where('id', '=', outside)
      .execute();
    await runtime.db
      .updateTable('simulation_runs')
      .set({ created_at: new Date('2026-10-01T00:00:00Z') })
      .where('id', '=', normal)
      .execute();
    await hardware(runtime, workspace);
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const report = executionComparisonSchema.parse(
      await service.comparison(
        await caller(runtime, workspace),
        workspace.scope.workspaceId,
        query,
      ),
    );
    expect(report).toMatchObject({
      candidateRuns: 4,
      totalGroups: 1,
      overflow: false,
    });
    const group = report.groups[0];
    expect(group).toMatchObject({
      status: 'comparable',
      countedRuns: 3,
      excludedRuns: 1,
      seriesCount: 3,
      sharedScenarioVersions: 1,
      scenarioVersions: 2,
    });
    expect(
      group?.sharedScenarios.map((scenario) => scenario.scenarioVersionId),
    ).toEqual([shared.id]);
    expect(
      group?.series.find(
        (series) =>
          series.agentModelId === first.model.id &&
          series.servedModel !== 'another-served-model',
      ),
    ).toMatchObject({
      candidateRuns: 2,
      countedRuns: 1,
      excludedRuns: 1,
      endings: { finished: 1, agent_failed: 0 },
      runSamples: [{ runId: normal }],
    });
    expect(
      group?.series.find(
        (series) => series.servedModel === 'another-served-model',
      ),
    ).toMatchObject({
      candidateRuns: 1,
      countedRuns: 1,
      runSamples: [{ runId: servedVariant }],
    });
    expect(new Set(group?.series.map((series) => series.id)).size).toBe(3);
    expect(
      group?.series.find((series) => series.agentModelId === second.model.id),
    ).toMatchObject({
      endings: { finished: 0, agent_failed: 1 },
      runSamples: [{ runId: failure }],
    });
    expect(
      group?.series.flatMap((series) =>
        series.runSamples.map((run) => run.runId),
      ),
    ).not.toContain(excluded);
    const context = await caller(runtime, workspace);
    const app = await buildApp({
      config: {
        appEnv: 'test',
        host: '0.0.0.0',
        port: 3001,
        corsAllowedOrigins: [],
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
          recordRoot: '/tmp/argus-comparison-test',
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
      const url = `/v1/workspaces/${workspace.scope.workspaceId}/simulation-analytics/comparison?${new URLSearchParams({ from: query.from, to: query.to }).toString()}`;
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
      const response = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer comparison-test-token' },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        executionComparisonSchema.parse(JSON.parse(response.body)),
      ).toEqual(report);
    } finally {
      await app.close();
    }
  });
});

// Fails if either organization/workspace predicate is removed or the service accepts another tenant's workspace.
it('scopes every comparison to the authorized organization and workspace', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const workspace = await insertMailer(runtime.db);
    const other = await insertMailer(runtime.db);
    const sibling = await workspaceBuilder({
      orgId: workspace.scope.orgId,
      createdBy: workspace.graph.user.id,
    }).insert(runtime.db);
    const scenario = await insertScenario(runtime.db, workspace, 'named', true);
    const pair = await insertPair(runtime.db, 'codex');
    await insertEndedRun(runtime, workspace, {
      pair,
      scenario,
      at: day(4),
      judging: [],
    });
    await hardware(runtime, workspace);
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const context = await caller(runtime, workspace);
    await expect(
      service.comparison(context, other.scope.workspaceId, query),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await service.comparison(context, sibling.id, query)).toMatchObject({
      candidateRuns: 0,
      groups: [],
    });
    expect(
      await readExecutionComparison(
        runtime.db,
        { orgId: other.scope.orgId, workspaceId: workspace.scope.workspaceId },
        query,
      ),
    ).toMatchObject({ candidateRuns: 0, groups: [] });
  });
});

// Fails if harness releases are merged, setup differences are ignored, or incomplete setup reports are treated as equal.
it('keeps harness releases, MCP settings, cohorts and incomplete setup evidence separate', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const workspace = await insertMailer(runtime.db);
    const shared = await insertScenario(runtime.db, workspace, 'named', true);
    const distinct = await insertScenario(runtime.db, workspace, 'named', true);
    const pair = await insertPair(runtime.db, 'codex');
    await insertEndedRun(runtime, workspace, {
      pair,
      scenario: shared,
      at: day(3),
      judging: [],
    });
    const second = await insertEndedRun(runtime, workspace, {
      pair,
      scenario: distinct,
      at: day(4),
      judging: [],
    });
    await runtime.db
      .updateTable('simulation_executions')
      .set({ agent_reported_version: '0.167.0' })
      .where('run_id', '=', second)
      .execute();
    const mcp = await insertEndedRun(runtime, workspace, {
      pair,
      scenario: shared,
      at: day(5),
      judging: [],
    });
    await runtime.db
      .updateTable('simulation_runs')
      .set({ mcp_setting: 'preinstalled' })
      .where('id', '=', mcp)
      .execute();
    const organic = await insertEndedRun(runtime, workspace, {
      pair,
      scenario: shared,
      at: day(6),
      judging: [],
    });
    await runtime.db
      .updateTable('simulation_runs')
      .set({ scenario_kind: 'not_named' })
      .where('id', '=', organic)
      .execute();
    await hardware(runtime, workspace);
    await insertEndedRun(runtime, workspace, {
      pair,
      scenario: shared,
      at: day(7),
      judging: [],
    });
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const report = await service.comparison(
      await caller(runtime, workspace),
      workspace.scope.workspaceId,
      query,
    );
    expect(report).toMatchObject({ candidateRuns: 5, totalGroups: 4 });
    const unmatched = report.groups.find(
      (group) => group.status === 'no_shared_scenarios',
    );
    expect(unmatched).toMatchObject({
      candidateRuns: 2,
      countedRuns: 0,
      excludedRuns: 2,
      seriesCount: 2,
    });
    expect(
      unmatched?.series.map((series) => series.harnessVersion).toSorted(),
    ).toEqual(['0.166.0', '0.167.0']);
    expect(
      report.groups.find((group) => group.status === 'incomplete_setup'),
    ).toMatchObject({ candidateRuns: 1, countedRuns: 0 });
    expect(
      report.groups.filter((group) => group.status === 'single_series'),
    ).toHaveLength(2);
    expect(
      report.groups.flatMap((group) =>
        group.series.flatMap((series) => series.runSamples),
      ),
    ).toEqual([]);
  });
});

// Fails if an oversized set silently compares only the returned series instead of reporting incomplete coverage.
it('marks overflowing series coverage as noncomparable and bounds the response', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const workspace = await insertMailer(runtime.db);
    const scenario = await insertScenario(runtime.db, workspace, 'named', true);
    const pair = await insertPair(runtime.db, 'codex');
    for (let version = 0; version < 13; version++) {
      const runId = await insertEndedRun(runtime, workspace, {
        pair,
        scenario,
        at: day(4),
        judging: [],
      });
      await runtime.db
        .updateTable('simulation_executions')
        .set({ agent_reported_version: `release-${version}` })
        .where('run_id', '=', runId)
        .execute();
    }
    await hardware(runtime, workspace);
    const service = createSimulationAnalyticsReadService({
      database: runtime.db,
    });
    const report = await service.comparison(
      await caller(runtime, workspace),
      workspace.scope.workspaceId,
      query,
    );
    expect(report).toMatchObject({
      overflow: true,
      candidateRuns: 13,
      groups: [
        {
          status: 'coverage_limit',
          seriesCount: 13,
          countedRuns: 0,
          excludedRuns: 13,
        },
      ],
    });
    expect(report.groups[0]?.series).toHaveLength(12);
    expect(
      report.groups[0]?.series.flatMap((series) => series.runSamples),
    ).toEqual([]);
    await runtime.db
      .updateTable('simulation_executions')
      .set({ cpus: null })
      .where('org_id', '=', workspace.scope.orgId)
      .where('workspace_id', '=', workspace.scope.workspaceId)
      .execute();
    expect(
      await service.comparison(
        await caller(runtime, workspace),
        workspace.scope.workspaceId,
        query,
      ),
    ).toMatchObject({
      overflow: true,
      groups: [{ status: 'incomplete_setup', seriesCount: 13 }],
    });
  });
});
