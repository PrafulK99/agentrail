import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import * as schema from './schema.js';
import type { ProductTourService } from './service.js';

interface TourRoutesOptions {
  service: ProductTourService;
}

export const productTourRoutes: FastifyPluginAsync<TourRoutesOptions> = (
  app,
  { service },
) => {
  function registerTourRead<
    Params extends z.ZodType,
    Query extends z.ZodType,
    Response extends z.ZodType,
  >(
    tail: string,
    operationId: string,
    response: Response,
    params: Params,
    querystring: Query,
    read: (
      params: z.output<Params>,
      query: z.output<Query>,
    ) => NoInfer<z.output<Response>>,
  ) {
    app.get<{ Params: z.output<Params>; Querystring: z.output<Query> }>(
      `/v1/product-tour/${tail}`,
      {
        exposeHeadRoute: false,
        preHandler: [app.requireActiveIdentity, app.requireHumanSession],
        schema: {
          operationId,
          summary: `Read product tour sample data for ${tail}`,
          ...(params instanceof z.ZodUndefined ? {} : { params }),
          ...(querystring instanceof z.ZodUndefined ? {} : { querystring }),
          response: { 200: response },
        },
      },
      (request) =>
        // Fastify's generic type resolution cannot infer the validated input here.
        read(
          request.params as z.output<Params>,
          request.query as z.output<Query>,
        ),
    );
  }

  const none = schema.noTourInput;
  registerTourRead(
    'context',
    'getProductTourContext',
    schema.currentContextResponseSchema,
    none,
    none,
    service.buildTourContext,
  );
  registerTourRead(
    'onboarding',
    'getProductTourOnboarding',
    schema.onboardingResponseSchema,
    none,
    none,
    service.onboarding,
  );
  registerTourRead(
    'ask-agentrail/conversations',
    'getProductTourConversations',
    schema.conversationListResponseSchema,
    none,
    none,
    service.conversations,
  );
  registerTourRead(
    'journeys',
    'getProductTourJourneys',
    schema.journeyListResponseSchema,
    none,
    schema.journeyListQuerySchema,
    (_, query) => service.journeys(query),
  );
  registerTourRead(
    'journeys/summary',
    'getProductTourJourneySummary',
    schema.journeySummaryResponseSchema,
    none,
    none,
    service.journeySummary,
  );
  registerTourRead(
    'journeys/:journeyId/inspection',
    'getProductTourJourneyInspection',
    schema.journeyInspectionReadSchema,
    schema.tourJourneyParams,
    none,
    ({ journeyId }) => service.journeyInspection(journeyId),
  );
  registerTourRead(
    'journeys/:journeyId/inspection/steps',
    'getProductTourJourneySteps',
    schema.journeyStepPageSchema,
    schema.tourJourneyParams,
    schema.paginationQuerySchema,
    ({ journeyId }, query) => service.journeySteps(journeyId, query),
  );
  registerTourRead(
    'journeys/:journeyId/workflow-attempts',
    'getProductTourJourneyAttempts',
    schema.workflowAttemptListSchema,
    schema.tourJourneyParams,
    none,
    ({ journeyId }) => service.journeyAttempts(journeyId),
  );
  registerTourRead(
    'journey-sources',
    'getProductTourJourneySources',
    schema.journeySourceListResponseSchema,
    none,
    none,
    service.journeySources,
  );
  registerTourRead(
    'agent-tools/summary',
    'getProductTourAgentToolSummary',
    schema.agentToolSummarySchema,
    none,
    none,
    service.agentToolSummary,
  );
  registerTourRead(
    'recommendations',
    'getProductTourRecommendations',
    schema.recommendationListResponseSchema,
    none,
    schema.recommendationListQuerySchema,
    (_, query) => service.recommendations(query),
  );
  registerTourRead(
    'workflows',
    'getProductTourWorkflows',
    schema.workflowListResponseSchema,
    none,
    none,
    service.workflows,
  );
  registerTourRead(
    'workflows/options',
    'getProductTourWorkflowOptions',
    schema.workflowOptionsSchema,
    none,
    none,
    service.workflowOptions,
  );
  registerTourRead(
    'scenarios',
    'getProductTourScenarios',
    schema.scenarioListResponseSchema,
    none,
    none,
    service.scenarios,
  );
  registerTourRead(
    'scenario-options',
    'getProductTourScenarioOptions',
    schema.scenarioOptionsSchema,
    none,
    none,
    service.scenarioOptions,
  );
  registerTourRead(
    'simulation-analytics/context',
    'getProductTourAnalyticsContext',
    schema.simulationAnalyticsContextSchema,
    none,
    none,
    service.analyticsContext,
  );
  registerTourRead(
    'simulation-analytics/report',
    'getProductTourAnalyticsReport',
    schema.simulationAnalyticsReportSchema,
    none,
    none,
    service.analyticsReport,
  );
  registerTourRead(
    'simulation-analytics/reasons',
    'getProductTourAnalyticsReasons',
    schema.simulationAnalyticsReasonsSchema,
    none,
    none,
    service.analyticsReasons,
  );
  registerTourRead(
    'simulation-analytics/efficiency',
    'getProductTourEfficiency',
    schema.simulationEfficiencySchema,
    none,
    none,
    service.efficiency,
  );
  registerTourRead(
    'simulation-analytics/places',
    'getProductTourPlaces',
    schema.simulationPlacesSchema,
    none,
    none,
    service.places,
  );
  registerTourRead(
    'topics',
    'getProductTourTopics',
    schema.topicPageSchema,
    none,
    schema.pageNumberQuerySchema,
    (_, query) => service.topics(query),
  );
  registerTourRead(
    'tags',
    'getProductTourTags',
    schema.tagPageSchema,
    none,
    schema.tagPageQuerySchema,
    (_, query) => service.tags(query),
  );
  registerTourRead(
    'pr-checks',
    'getProductTourPrChecks',
    schema.prCheckListResponseSchema,
    none,
    schema.prCheckListQuerySchema,
    (_, query) => service.prChecks(query),
  );
  registerTourRead(
    'agent-readiness/settings',
    'getProductTourReadinessSettings',
    schema.agentReadinessSettingsSchema,
    none,
    none,
    service.readinessSettings,
  );
  registerTourRead(
    'agent-readiness/scans',
    'getProductTourReadinessScans',
    schema.agentReadinessScanPageSchema,
    none,
    schema.pageNumberQuerySchema,
    (_, query) => service.readinessScans(query),
  );
  registerTourRead(
    'agent-readiness/scans/:scanId',
    'getProductTourReadinessScan',
    schema.agentReadinessScanDetailSchema,
    schema.tourScanParams,
    none,
    ({ scanId }) => service.readinessScan(scanId),
  );
  registerTourRead(
    'simulations',
    'getProductTourExecutions',
    schema.simulationExecutionPageSchema,
    none,
    schema.simulationExecutionPageQuerySchema,
    (_, query) => service.executions(query),
  );
  registerTourRead(
    'simulations/summary',
    'getProductTourExecutionSummary',
    schema.simulationRunSummaryResponseSchema,
    none,
    schema.simulationRunSummaryQuerySchema,
    (_, query) => service.executionSummary(query),
  );
  registerTourRead(
    'simulations/agent-models',
    'getProductTourExecutionAgentModels',
    schema.simulationRunAgentModelListResponseSchema,
    none,
    none,
    service.executionAgentModels,
  );
  registerTourRead(
    'journey-alerts',
    'getProductTourAlerts',
    schema.journeyAlertsReadResponseSchema,
    none,
    schema.journeyAlertsReadQuerySchema,
    (_, query) => service.alerts(query),
  );
  registerTourRead(
    'plugins',
    'getProductTourPlugins',
    schema.pluginListSchema,
    none,
    none,
    service.plugins,
  );
  registerTourRead(
    'feedback-projects',
    'getProductTourFeedbackProjects',
    schema.feedbackProjectPageSchema,
    none,
    schema.feedbackProjectPageQuerySchema,
    (_, query) => service.feedbackProjects(query),
  );
  registerTourRead(
    'feedback-projects/:projectId/placements',
    'getProductTourFeedbackPlacements',
    schema.feedbackPlacementListResponseSchema,
    schema.tourProjectParams,
    none,
    ({ projectId }) => service.feedbackPlacements(projectId),
  );
  registerTourRead(
    'brand-vault',
    'getProductTourBrandVault',
    schema.brandVaultResponseSchema,
    none,
    none,
    service.brandVault,
  );
  registerTourRead(
    'brand-vault/research',
    'getProductTourVaultResearch',
    schema.brandVaultResearchResponseSchema,
    none,
    none,
    service.vaultResearch,
  );
  registerTourRead(
    'get-started',
    'getProductTourGettingStarted',
    schema.getStartedChecklistSchema,
    none,
    none,
    service.gettingStarted,
  );
  const record = schema.tourRecordParams;
  registerTourRead(
    'recommendations/:id',
    'getProductTourRecommendationDetail',
    schema.recommendationDetailSchema,
    record,
    none,
    ({ id }) => service.recommendationDetail(id),
  );
  registerTourRead(
    'workflows/:id',
    'getProductTourWorkflowDetail',
    schema.workflowDetailSchema,
    record,
    none,
    ({ id }) => service.workflowDetail(id),
  );
  registerTourRead(
    'simulations/:id',
    'getProductTourExecution',
    schema.simulationRunHeaderSchema,
    record,
    none,
    ({ id }) => service.runHeader(id),
  );
  registerTourRead(
    'simulations/:id/attempts',
    'getProductTourExecutionAttempts',
    schema.simulationAttemptListResponseSchema,
    record,
    none,
    ({ id }) => service.runAttempts(id),
  );
  registerTourRead(
    'simulations/:id/journey',
    'getProductTourExecutionJourney',
    schema.simulationJourneyResponseSchema,
    record,
    none,
    ({ id }) => service.runJourney(id),
  );
  registerTourRead(
    'simulations/:id/logs',
    'getProductTourExecutionLogs',
    schema.simulationLogsResponseSchema,
    record,
    none,
    ({ id }) => service.runLogs(id),
  );
  registerTourRead(
    'simulations/:id/results',
    'getProductTourExecutionResults',
    schema.simulationRunResultsSchema,
    record,
    none,
    ({ id }) => service.runResults(id),
  );
  registerTourRead(
    'simulations/:id/diff',
    'getProductTourExecutionDiff',
    schema.simulationDiffResponseSchema,
    record,
    none,
    ({ id }) => service.runDiff(id),
  );
  registerTourRead(
    'simulations/:id/network',
    'getProductTourExecutionNetwork',
    schema.simulationNetworkResponseSchema,
    record,
    none,
    ({ id }) => service.runNetwork(id),
  );
  registerTourRead(
    'simulations/repositories',
    'getProductTourExecutionRepositories',
    schema.simulationRunRepositoryListResponseSchema,
    none,
    none,
    service.executionRepositories,
  );
  registerTourRead(
    'plugins/:id',
    'getProductTourPluginDetail',
    schema.pluginDetailSchema,
    record,
    none,
    ({ id }) => service.pluginDetail(id),
  );
  registerTourRead(
    'plugins/:id/inspections',
    'getProductTourPluginInspections',
    schema.connectorInspectionListSchema,
    record,
    none,
    ({ id }) => service.pluginInspections(id),
  );
  registerTourRead(
    'plugins/:id/performance',
    'getProductTourPluginPerformance',
    schema.pluginPerformanceSchema,
    record,
    schema.tourPluginPerformanceQuery,
    ({ id }, { environment }) => service.pluginPerformance(id, environment),
  );
  registerTourRead(
    'simulation-starter-repositories',
    'getProductTourStarterRepositories',
    schema.starterRepositoryPageSchema,
    none,
    schema.pageNumberQuerySchema,
    (_, { page, pageSize }) => service.starterRepositories(page, pageSize),
  );
  registerTourRead(
    'test-credentials',
    'getProductTourTestCredentials',
    schema.testCredentialListResponseSchema,
    none,
    none,
    service.testCredentials,
  );
  registerTourRead(
    'access',
    'getProductTourRunAccess',
    schema.accessReadResponseSchema,
    none,
    none,
    service.access,
  );
  registerTourRead(
    'journey-alerts/stops/:stopId',
    'getProductTourAlertStop',
    schema.journeyAlertStopReadResponseSchema,
    schema.tourStopParams,
    schema.journeyAlertStopReadQuerySchema,
    ({ stopId }, query) => service.alertStop(stopId, query),
  );
  registerTourRead(
    'journey-alerts/stops/:stopId/journeys',
    'getProductTourAlertStopJourneys',
    schema.journeyAlertStopJourneysResponseSchema,
    schema.tourStopParams,
    schema.journeyAlertStopJourneysQuerySchema,
    ({ stopId }, { period }) => service.alertStopJourneys(stopId, period),
  );
  registerTourRead(
    'plugins/:id/usage',
    'getProductTourPluginUsage',
    schema.connectorUsageSchema,
    record,
    none,
    ({ id }) => service.pluginUsage(id),
  );
  registerTourRead(
    'plugins/:id/usage/tools',
    'getProductTourPluginTools',
    schema.connectorToolPageSchema,
    record,
    schema.paginationQuerySchema,
    ({ id }) => service.pluginTools(id),
  );
  registerTourRead(
    'brand-vault/facts/:id/sources',
    'getProductTourFactSources',
    schema.brandVaultFactSourcesResponseSchema,
    record,
    none,
    ({ id }) => service.factSources(id),
  );
  registerTourRead(
    'simulations/settings',
    'getProductTourSimulationSettings',
    schema.simulationSettingsResponseSchema,
    none,
    none,
    service.simulationSettings,
  );
  registerTourRead(
    'simulation-analytics/runs',
    'getProductTourAnalyticsRuns',
    schema.simulationAnalyticsRunsSchema,
    none,
    none,
    service.analyticsRuns,
  );
  registerTourRead(
    'simulation-analytics/comparison',
    'getProductTourExecutionComparison',
    schema.executionComparisonSchema,
    none,
    schema.executionComparisonQuerySchema,
    (_, query) => service.executionComparison(query),
  );
  registerTourRead(
    'workflows/:id/tracking',
    'getProductTourWorkflowTracking',
    schema.workflowTrackingSchema,
    record,
    none,
    ({ id }) => service.workflowTracking(id),
  );
  registerTourRead(
    'workflows/:id/performance',
    'getProductTourWorkflowPerformance',
    schema.workflowPerformanceSchema,
    record,
    schema.workflowPerformanceQuerySchema,
    ({ id }, query) => service.workflowPerformance(id, query),
  );
  registerTourRead(
    'attempt-namespaces',
    'getProductTourAttemptNamespaces',
    schema.attemptNamespaceListSchema,
    none,
    schema.paginationQuerySchema,
    service.attemptNamespaces,
  );
  return Promise.resolve();
};
