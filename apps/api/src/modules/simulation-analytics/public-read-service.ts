import {
  COMPETITOR_FUNNEL_STAGES,
  simulationAnalyticsContextSchema,
  simulationCompetitorComparisonSchema,
  type SimulationCompetitorComparisonQuery,
  simulationAnalyticsReportSchema,
  simulationAnalyticsRunsSchema,
  simulationAnalyticsReasonsSchema,
  simulationEfficiencySchema,
  simulationPlacesSchema,
  type ExecutionComparisonQuery,
  type SimulationEfficiencyQuery,
  type SimulationEfficiency,
  type SimulationPlacesQuery,
  type AnalyticsMetric,
  type SimulationAnalyticsFilter,
  type SimulationAnalyticsRunsQuery,
  type SimulationAnalyticsReasonsQuery,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  accessContextService,
  type OrganizationAccessContext,
} from '../../access/access-context-service.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { wilsonInterval } from '../../domain/wilson.js';
import { InvariantViolationError } from '../../errors/index.js';
import { readCompetitorComparison } from './competitor-repository.js';
import {
  createSimulationAnalyticsService,
  type RateFilter,
} from './service.js';
import {
  analyticsAgentModelIds,
  COUNTED_ENDINGS,
  disableJit,
  readWorkflowVersionIds,
  type RunFilter,
} from './rate-repository.js';
import { readVersionContents } from '../workflows/repository.js';
import { readAnalyticsContext } from './context-repository.js';
import { readAnalyticsBrands } from './brand-repository.js';
import { executionComparison } from './execution-comparison-service.js';
import { fixedMarkersOf, placesOf } from './optimisation-places.js';
import {
  readAskPlaces,
  readDocsRead,
  readEfficiency,
  readHeatMap,
  readPlaces,
  readRecommendationPlaces,
  readWorkflowEffort,
  readEffortHero,
} from './optimisation-repository.js';
import { simulationKpiBands } from './kpi-bands.js';

type CompetitorFunnel = NonNullable<
  Awaited<ReturnType<typeof readCompetitorComparison>>
>['rivals'];

function competitorRate({ count, runs }: { count: number; runs: number }) {
  return {
    count,
    runs,
    share: runs === 0 ? null : count / runs,
    interval: runs === 0 ? null : wilsonInterval(count, runs),
  };
}

function competitorFunnel(stages: CompetitorFunnel) {
  return {
    discovered: competitorRate(stages.discovered),
    visitedDocs: competitorRate(stages.visitedDocs),
    mentioned: competitorRate(stages.mentioned),
    usedInCode: competitorRate(stages.usedInCode),
    chosen: competitorRate(stages.chosen),
  };
}

function largestFunnelDrop(funnel: ReturnType<typeof competitorFunnel>) {
  let prior: number | null = null;
  let largest: {
    stage: keyof CompetitorFunnel;
    percentagePoints: number;
  } | null = null;
  for (const stage of COMPETITOR_FUNNEL_STAGES) {
    const { share } = funnel[stage];
    if (prior !== null && share !== null) {
      const percentagePoints = (share - prior) * 100;
      if (percentagePoints < (largest?.percentagePoints ?? 0)) {
        largest = { stage, percentagePoints };
      }
    }
    prior = share;
  }
  return largest;
}

function effortHeroOf(row: Awaited<ReturnType<typeof readEffortHero>>) {
  if (row === undefined || row.run_count === 0) return null;
  const order = ['research', 'verify', 'understand'] as const;
  const seconds = {
    research: row.research_seconds,
    verify: row.verify_seconds,
    understand: row.understand_seconds,
  };
  const total = seconds.research + seconds.verify + seconds.understand;
  const share = (part: number, whole: number) =>
    whole === 0 ? 0 : part / whole;
  const ranked = [...order].sort(
    (left, right) => seconds[right] - seconds[left],
  );
  const latest = row.latest;
  const latestTotal =
    latest === null ? 0 : latest.research + latest.verify + latest.understand;
  return {
    dominantPhase: total === 0 ? null : (ranked[0] ?? null),
    phases: {
      researchSeconds: seconds.research,
      verifySeconds: seconds.verify,
      understandSeconds: seconds.understand,
      totalSeconds: total,
      researchShare: share(seconds.research, total),
      verifyShare: share(seconds.verify, total),
      understandShare: share(seconds.understand, total),
    },
    latestRun:
      latest === null
        ? null
        : {
            runId: latest.runId,
            totalSeconds: latestTotal,
            phases: order.map((phase) => ({
              phase,
              share: share(latest[phase], latestTotal),
              seconds: latest[phase],
            })),
          },
    typicalSucceededSteps: row.succeeded_steps,
    failedSteps: row.failed_steps,
    failedDeltaPercent:
      row.succeeded_steps === null ||
      row.succeeded_steps === 0 ||
      row.failed_steps === null
        ? null
        : (row.failed_steps / row.succeeded_steps - 1) * 100,
    blockedWorkflowCount: row.blocked_count,
    blockedWorkflowSampleSteps: row.blocked_sample_steps,
    avgCostPerRunUsd: row.avg_cost,
    avgTokensPerRun: row.avg_tokens,
    runCount: row.run_count,
  };
}

function workflowMatrixOf(
  rows: Awaited<ReturnType<typeof readWorkflowEffort>>,
): SimulationEfficiency['workflowMatrix'] {
  const versions = new Map<
    string,
    SimulationEfficiency['workflowMatrix'][number]
  >();
  for (const row of rows) {
    const workflowVersionId = row.workflow_version_id;
    const idealSteps = row.ideal_steps;
    const medianSteps = row.median_steps;
    const version = versions.get(workflowVersionId) ?? {
      workflowVersionId,
      idealSteps,
      cells: [],
    };
    const ratio =
      idealSteps === null || idealSteps === 0 || medianSteps === null
        ? null
        : medianSteps / idealSteps;
    version.cells.push({
      agentModelId: row.agent_model_id,
      doneRuns: row.done_runs,
      medianSteps,
      ratio,
      band:
        ratio === null
          ? null
          : ratio <= 1.5
            ? 'up_to_1_5x'
            : ratio <= 2
              ? '1_5_to_2x'
              : 'over_2x',
    });
    versions.set(workflowVersionId, version);
  }
  return [...versions.values()];
}

export function createSimulationAnalyticsReadService(deps: {
  database: DatabaseRuntime['db'];
}) {
  const analytics = createSimulationAnalyticsService();
  async function filter(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: SimulationAnalyticsFilter,
  ): Promise<RateFilter> {
    const scope = await accessContextService.requireWorkspace(
      deps.database,
      context,
      workspaceId,
    );
    const { statuses, mcpSetting, agentModelId, ...rest } = query;
    const endingsByStatus = {
      finished: 'finished',
      failed: 'agent_failed',
      timed_out: 'time_limit_reached',
      interrupted: 'interrupted',
    } as const;
    const endings = statuses?.map((status) => endingsByStatus[status]);
    return {
      ...rest,
      agentModelIds: analyticsAgentModelIds(agentModelId),
      ...(endings === undefined ? {} : { endings }),
      ...(mcpSetting === undefined ? {} : { mcpSetting }),
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      from: new Date(query.from),
      to: query.to === undefined ? undefined : new Date(query.to),
    };
  }
  /**
   * The optimisation reads count every scheduled scenario run, with or
   * without a workflow: the found MCP setting and the
   * counted endings.
   */
  async function optimisationFilter(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: { readonly from: string; readonly to?: string | undefined },
  ): Promise<RunFilter> {
    const scope = await accessContextService.requireWorkspace(
      deps.database,
      context,
      workspaceId,
    );
    return {
      orgId: scope.orgId,
      workspaceId: scope.workspaceId,
      half: 'preference',
      endings: COUNTED_ENDINGS,
      mcpSetting: 'found',
      from: new Date(query.from),
      to: query.to === undefined ? undefined : new Date(query.to),
    };
  }
  function snapshotRead<T>(
    query: (tx: Parameters<typeof disableJit>[0]) => Promise<T>,
  ): Promise<T> {
    return deps.database
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (tx) => {
        await disableJit(tx);
        return query(tx);
      });
  }
  return {
    async competitorComparison(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationCompetitorComparisonQuery,
    ) {
      const base = await optimisationFilter(context, workspaceId, query);
      const read = await snapshotRead((tx) =>
        readCompetitorComparison(
          tx,
          {
            ...base,
            agentModelIds: analyticsAgentModelIds(query.agentModelId),
            cohort: query.cohort,
            productKey: query.productKey,
          },
          {
            competitorKey: query.competitorKey,
            cursor: decodeTimestampIdCursor(
              'simulation_competitor_reason',
              query.cursor,
            ),
            limit: query.limit,
          },
        ),
      );
      if (read === undefined)
        throw new InvariantViolationError(
          'Competitor comparison query returned no aggregate row',
        );
      const timeline = Map.groupBy(read.timeline, (row) =>
        JSON.stringify([row.kind, row.key]),
      );
      const page = read.quotes.slice(0, query.limit);
      const last = read.quotes.length > query.limit ? page.at(-1) : undefined;
      return simulationCompetitorComparisonSchema.parse({
        granularity: read.granularity,
        rivals: competitorFunnel(read.rivals),
        brands: read.funnel.map(({ stages, ...brand }) => {
          const funnel = competitorFunnel(stages);
          const periods =
            timeline.get(JSON.stringify([brand.kind, brand.key])) ?? [];
          const trend = (stage: 'chosen' | 'discovered') =>
            periods.map((row) => ({
              ...competitorRate(row[stage]),
              period: new Date(row.period).toISOString(),
            }));
          return {
            ...brand,
            funnel,
            chosenShare: trend('chosen'),
            discoveredShare: trend('discovered'),
            largestDrop: largestFunnelDrop(funnel),
          };
        }),
        headToHead: read.head_to_head,
        reasons: [...Map.groupBy(page, (row) => row.competitorKey)].map(
          ([competitorKey, rows]) => ({
            competitorKey,
            quotes: rows.map(({ runId, productKey, endedAt, quote, seq }) => ({
              runId,
              productKey,
              endedAt: new Date(endedAt).toISOString(),
              quote,
              seq,
            })),
          }),
        ),
        nextCursor:
          last === undefined
            ? null
            : encodeTimestampIdCursor('simulation_competitor_reason', {
                createdAt: new Date(last.endedAt),
                id: last.runId,
              }),
      });
    },
    /** One ask's places, bytes and docs read against not, per pair (optimisation 5.2–5.4). */
    async places(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationPlacesQuery,
    ) {
      const base = await optimisationFilter(context, workspaceId, query);
      const ask = { ...base, scenarioId: query.scenarioId };
      const read = await snapshotRead(async (tx) => ({
        ...(await readPlaces(tx, ask)),
        docsRead: await readDocsRead(tx, ask),
        recommendations: await readRecommendationPlaces(tx, base),
      }));
      return simulationPlacesSchema.parse(
        placesOf({ ...read, scenarioId: query.scenarioId }),
      );
    },
    /** The heat map's cells, and median steps and tokens per period (optimisation 5.5, 6). */
    async efficiency(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationEfficiencyQuery,
    ) {
      const base = await optimisationFilter(context, workspaceId, query);
      const filtered = {
        ...base,
        agentModelIds: analyticsAgentModelIds(query.agentModelId),
        workflowId: query.workflowId,
        scenarioId: query.scenarioId,
      };
      const {
        cells,
        points,
        askPlaces,
        recommendations,
        workflowEffort,
        effortHero,
      } = await snapshotRead(async (tx) => ({
        cells: await readHeatMap(tx, filtered),
        workflowEffort: await readWorkflowEffort(tx, filtered),
        effortHero: await readEffortHero(tx, filtered),
        points: await readEfficiency(tx, {
          ...filtered,
          interval: query.interval,
        }),
        askPlaces: await readAskPlaces(tx, filtered),
        recommendations: await readRecommendationPlaces(tx, base),
      }));
      return simulationEfficiencySchema.parse({
        cells: cells.map((row) => ({
          scenarioId: row.scenario_id,
          agentModelId: row.agent_model_id,
          workflowAsk: row.workflow_ask,
          doneRuns: row.done_runs,
          medianSteps: row.median_steps,
        })),
        markers: fixedMarkersOf(askPlaces, recommendations, {
          from: new Date(query.from),
          to: query.to === undefined ? undefined : new Date(query.to),
        }),
        workflowMatrix: workflowMatrixOf(workflowEffort),
        effortHero: effortHeroOf(effortHero),
        points: points.map((row) => ({
          scenarioId: row.scenario_id,
          scenarioVersionId: row.scenario_version_id,
          scenarioVersion: row.scenario_version,
          agentModelId: row.agent_model_id,
          workflowVersionId: row.workflow_version_id,
          modelServed: row.model_served,
          period: row.period.toISOString(),
          doneRuns: row.done_runs,
          lastEndedAt: row.last_ended_at.toISOString(),
          medianSteps: row.median_steps,
          medianTotalTokens: row.median_total_tokens,
          harnessVersions: row.harness_versions,
          pageReadsWithoutBytes: row.page_reads_without_bytes,
        })),
      });
    },
    comparison(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: ExecutionComparisonQuery,
    ) {
      return executionComparison(deps.database, context, workspaceId, query);
    },
    async context(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationAnalyticsFilter,
    ) {
      const given = await filter(context, workspaceId, query);
      const data = await deps.database
        .transaction()
        .setIsolationLevel('repeatable read')
        .execute(async (tx) => {
          await disableJit(tx);
          const contextFilter: RunFilter = {
            ...given,
            half: 'preference',
            endings: given.endings ?? COUNTED_ENDINGS,
            mcpSetting: given.mcpSetting ?? 'found',
          };
          const context = await readAnalyticsContext(tx, contextFilter);
          const contents = await readVersionContents(
            tx,
            given,
            await readWorkflowVersionIds(tx, contextFilter),
          );
          const steps = [...contents].flatMap(([workflowVersionId, content]) =>
            content.steps.map((step) => ({
              workflowVersionId,
              stepKey: step.key,
              title: step.title,
            })),
          );
          const products = await readAnalyticsBrands(tx, given);
          return { ...context, steps, products };
        });
      return simulationAnalyticsContextSchema.parse(data);
    },
    async report(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationAnalyticsFilter,
      metrics?: readonly AnalyticsMetric[],
    ) {
      const { metrics: rows, ...report } = await analytics.report(
        deps.database,
        await filter(context, workspaceId, query),
        metrics,
      );
      return simulationAnalyticsReportSchema.parse({
        kpiBands: simulationKpiBands(rows, report.research.rate),
        metrics: rows.map((metric) => ({
          ...metric,
          measure: {
            ...metric.measure,
            periods: metric.measure.periods.map((period) => ({
              ...period,
              period: period.period.toISOString(),
            })),
          },
        })),
        ...report,
      });
    },
    async runs(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationAnalyticsRunsQuery,
    ) {
      return simulationAnalyticsRunsSchema.parse(
        await analytics.metricRuns(
          deps.database,
          await filter(context, workspaceId, query),
          query,
        ),
      );
    },
    async reasons(
      context: OrganizationAccessContext,
      workspaceId: string,
      query: SimulationAnalyticsReasonsQuery,
    ) {
      const page = await analytics.reasonsAgainst(
        deps.database,
        await filter(context, workspaceId, query),
        {
          // No product: the reasons against every product of the kind.
          product: {
            kind: query.productKind,
            keys:
              typeof query.product === 'string'
                ? [query.product]
                : query.product,
          },
          limit: query.limit,
          cursor: query.cursor,
        },
      );
      return simulationAnalyticsReasonsSchema.parse({
        items: page.items.map((row) => ({
          id: row.id,
          runId: row.runId,
          agentModelId: row.agentModelId,
          productKind: row.productKind,
          productKey: row.productKey,
          seq: row.seq,
          quote: row.quote,
        })),
        nextCursor: page.nextCursor,
      });
    },
  };
}
export type SimulationAnalyticsReadService = ReturnType<
  typeof createSimulationAnalyticsReadService
>;
