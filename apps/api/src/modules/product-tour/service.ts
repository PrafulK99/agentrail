import { EXECUTION_COMPARISON_LIMITS } from '@agentrail/contracts';
import { recordNotFound } from '../../errors/index.js';
import type { z } from 'zod';
import type * as schema from './schema.js';
import { buildTourContext, ids, sampleId, utcDay } from './data/company.js';
import { onboarding, conversations } from './data/home.js';
import {
  journeys,
  journeySummary,
  journeyInspection,
  journeySteps,
  journeySources,
  agentToolSummary,
} from './data/journeys.js';
import {
  recommendationDetail,
  recommendations,
} from './data/recommendations.js';
import {
  workflows,
  workflowDetail,
  workflowOptions,
  scenarios,
  scenarioOptions,
} from './data/workflows.js';
import {
  analyticsContext,
  analyticsReport,
  analyticsReasons,
  efficiency,
  places,
  topics,
  tags,
} from './data/analytics.js';
import { prChecks } from './data/pr-checks.js';
import {
  readinessSettings,
  readinessScans,
  readinessScan,
} from './data/agent-readiness.js';
import {
  executions,
  executionSummary,
  executionAgentModels,
  executionRepositories,
  runHeader,
  runAttempts,
  runJourney,
  runLogs,
  runResults,
  runDiff,
  runNetwork,
} from './data/executions.js';
import { alertStop, alertsRead } from './data/alerts.js';
import {
  plugins,
  pluginDetail,
  pluginInspections,
  pluginPerformance,
} from './data/plugins.js';
import { feedbackProjects, feedbackPlacements } from './data/feedback.js';
import { brandVault, vaultResearch } from './data/brand-vault.js';
import { access, starterRepositories, testCredentials } from './data/setup.js';
import { gettingStarted } from './data/getting-started.js';

function required<T>(value: T | undefined, record: string): T {
  if (value === undefined) throw recordNotFound(record);
  return value;
}

export function createProductTourService({
  now = () => new Date(),
}: { now?: () => Date } = {}) {
  return {
    buildTourContext,
    onboarding,
    conversations,
    journeys(query: z.infer<typeof schema.journeyListQuerySchema>) {
      return journeys(now(), query);
    },
    journeySummary: () => journeySummary(now()),
    journeyInspection(journeyId: string) {
      return required(journeyInspection(now(), journeyId), 'journey');
    },
    journeySteps(
      journeyId: string,
      query: z.infer<typeof schema.paginationQuerySchema>,
    ) {
      return required(journeySteps(now(), journeyId, query.limit), 'journey');
    },
    journeyAttempts(journeyId: string) {
      required(journeyInspection(now(), journeyId), 'journey');
      return required(
        pluginPerformance(now(), sampleId(111), 'production'),
        'plugin',
      ).attempts;
    },
    journeySources: () => journeySources(now()),
    agentToolSummary: () => agentToolSummary(now()),
    recommendations(
      query: z.infer<typeof schema.recommendationListQuerySchema>,
    ) {
      return recommendations(now(), query);
    },
    workflows,
    workflowOptions,
    scenarios,
    scenarioOptions,
    analyticsContext,
    analyticsReport: () => analyticsReport(now()),
    analyticsReasons,
    efficiency: () => efficiency(now()),
    places,
    topics(query: z.infer<typeof schema.pageNumberQuerySchema>) {
      return topics(query.page, query.pageSize);
    },
    tags(query: z.infer<typeof schema.tagPageQuerySchema>) {
      return tags(now(), query.page, query.pageSize);
    },
    prChecks(query: z.infer<typeof schema.prCheckListQuerySchema>) {
      return prChecks(now(), query);
    },
    readinessSettings,
    readinessScans(query: z.infer<typeof schema.pageNumberQuerySchema>) {
      return readinessScans(now(), query.page, query.pageSize);
    },
    readinessScan(scanId: string) {
      return required(readinessScan(now(), scanId), 'readiness scan');
    },
    executions(
      query: z.infer<typeof schema.simulationExecutionPageQuerySchema>,
    ) {
      return executions(now(), query);
    },
    executionSummary(
      query: z.infer<typeof schema.simulationRunSummaryQuerySchema>,
    ) {
      return executionSummary(now(), query);
    },
    executionAgentModels,
    alerts(query: z.infer<typeof schema.journeyAlertsReadQuerySchema>) {
      return alertsRead(now(), query);
    },
    alertStop(
      id: string,
      query: z.infer<typeof schema.journeyAlertStopReadQuerySchema>,
    ) {
      return required(alertStop(now(), query, id), 'alert stop');
    },
    alertStopJourneys(
      id: string,
      period: z.infer<typeof schema.journeyAlertPeriodSchema>,
    ) {
      const stop = required(alertStop(now(), { period }, id), 'alert stop');
      const recent = stop.recentJourney;
      return {
        items: recent
          ? [
              {
                journeyId: recent.journeyId,
                endedAt: recent.endedAt,
                request:
                  stop.kind === 'job' ? null : 'POST /repositories/connect',
              },
            ]
          : [],
        nextCursor: null,
      };
    },
    pluginUsage(id: string) {
      required(pluginDetail(id), 'plugin');
      const instant = now();
      return {
        window: { from: utcDay(instant, 29), to: utcDay(instant, 0) },
        countedThrough: null,
        days: [],
        clients: [],
        totals: { calls: 0, accounts: 0, newAccounts: 0 },
        unknownToolCalls: 0,
      };
    },
    pluginTools(id: string) {
      required(pluginDetail(id), 'plugin');
      return { items: [], nextCursor: null };
    },
    plugins,
    feedbackProjects(
      query: z.infer<typeof schema.feedbackProjectPageQuerySchema>,
    ) {
      return feedbackProjects(now(), query.page, query.pageSize);
    },
    feedbackPlacements(projectId: string) {
      if (projectId !== ids.project) throw recordNotFound('feedback project');
      return feedbackPlacements(now());
    },
    brandVault,
    vaultResearch,
    gettingStarted,
    workflowTracking(id: string) {
      required(workflowDetail(id), 'workflow');
      return { current: null, versions: [] };
    },
    workflowPerformance(
      id: string,
      query: z.infer<typeof schema.workflowPerformanceQuerySchema>,
    ) {
      required(workflowDetail(id), 'workflow');
      const end = now();
      return {
        tracking: null,
        environment: query.environment,
        window: {
          from: new Date(end.getTime() - 7 * 86400000).toISOString(),
          to: end.toISOString(),
        },
        status: 'not_configured' as const,
        freshness: {
          pendingEvents: 0,
          overdueAttempts: 0,
          oldestPendingAt: null,
          projectedAt: null,
          runId: null,
          runState: null,
          stale: false,
        },
        counts: {
          starts: 0,
          mature: 0,
          pending: 0,
          completedWithinWindow: 0,
          completedEventually: 0,
          failed: 0,
          unknown: 0,
        },
        completionRate: null,
        attempts: { items: [], nextCursor: null },
      };
    },
    attemptNamespaces: () => ({ items: [], nextCursor: null }),

    factSources(id: string) {
      required(
        brandVault()
          .entities.flatMap((entity) => entity.facts)
          .find((fact) => fact.id === id),
        'Brand Vault fact',
      );
      return {
        items: [
          {
            origin: 'page' as const,
            url: 'https://kestrel.example.com/docs/github',
            readAt: now().toISOString(),
            excerpt: 'Kestrel connects and syncs GitHub repositories.',
            simulationRunId: null,
          },
        ],
      };
    },
    simulationSettings: () => ({ samples: 1, cadence: 'weekly' as const }),
    analyticsRuns: () => ({ items: [], nextCursor: null }),
    executionComparison(
      query: z.infer<typeof schema.executionComparisonQuerySchema>,
    ) {
      return {
        period: { from: query.from, to: query.to },
        candidateRuns: 0,
        totalGroups: 0,
        overflow: false,
        limits: EXECUTION_COMPARISON_LIMITS,
        groups: [],
      };
    },

    recommendationDetail: (id: string) =>
      required(recommendationDetail(now(), id), 'recommendation'),
    workflowDetail: (id: string) => required(workflowDetail(id), 'workflow'),
    runHeader: (id: string) => required(runHeader(now(), id), 'execution'),
    runAttempts: (id: string) => required(runAttempts(now(), id), 'execution'),
    runJourney: (id: string) => required(runJourney(now(), id), 'execution'),
    runLogs: (id: string) => required(runLogs(now(), id), 'execution'),
    runResults: (id: string) => required(runResults(now(), id), 'execution'),
    runDiff: (id: string) => required(runDiff(now(), id), 'execution'),
    runNetwork: (id: string) => required(runNetwork(now(), id), 'execution'),
    executionRepositories: () => executionRepositories(now()),
    pluginDetail: (id: string) => required(pluginDetail(id), 'plugin'),
    pluginInspections: (id: string) =>
      required(pluginInspections(now(), id), 'plugin'),
    pluginPerformance: (
      id: string,
      environment: z.infer<typeof schema.pluginEnvironmentSchema>,
    ) => required(pluginPerformance(now(), id, environment), 'plugin'),
    starterRepositories,
    testCredentials,
    access,
  };
}

export type ProductTourService = ReturnType<typeof createProductTourService>;
