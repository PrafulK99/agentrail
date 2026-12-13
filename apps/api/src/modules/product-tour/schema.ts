import { z } from 'zod';
import {
  agentReadinessScanParamsSchema,
  feedbackProjectParamsSchema,
  journeyParamsSchema,
  canonicalUuidSchema,
  pluginEnvironmentSchema,
} from '@agentrail/contracts';

export {
  workflowPerformanceQuerySchema,
  workflowTrackingSchema,
  workflowPerformanceSchema,
  attemptNamespaceListSchema,
  executionComparisonQuerySchema,
  brandVaultFactSourcesResponseSchema,
  simulationSettingsResponseSchema,
  simulationAnalyticsRunsSchema,
  executionComparisonSchema,
  journeyAlertPeriodSchema,
  journeyAlertStopJourneysQuerySchema,
  journeyAlertStopReadResponseSchema,
  journeyAlertStopReadQuerySchema,
  journeyAlertStopJourneysResponseSchema,
  workflowAttemptListSchema,
  recommendationDetailSchema,
  workflowDetailSchema,
  simulationRunHeaderSchema,
  simulationAttemptListResponseSchema,
  simulationJourneyResponseSchema,
  simulationLogsResponseSchema,
  simulationRunResultsSchema,
  simulationDiffResponseSchema,
  simulationNetworkResponseSchema,
  simulationRunRepositoryListResponseSchema,
  pluginDetailSchema,
  pluginPerformanceSchema,
  starterRepositoryPageSchema,
  testCredentialListResponseSchema,
  accessReadResponseSchema,
  agentReadinessScanDetailSchema,
  agentReadinessScanPageSchema,
  agentReadinessSettingsSchema,
  agentToolSummarySchema,
  brandVaultResearchResponseSchema,
  brandVaultResponseSchema,
  conversationListResponseSchema,
  currentContextResponseSchema,
  feedbackPlacementListResponseSchema,
  feedbackProjectPageQuerySchema,
  feedbackProjectPageSchema,
  getStartedChecklistSchema,
  journeyAlertsReadQuerySchema,
  journeyAlertsReadResponseSchema,
  journeyInspectionReadSchema,
  journeyListQuerySchema,
  journeyListResponseSchema,
  journeySourceListResponseSchema,
  journeyStepPageSchema,
  journeySummaryResponseSchema,
  onboardingResponseSchema,
  pageNumberQuerySchema,
  paginationQuerySchema,
  pluginListSchema,
  prCheckListQuerySchema,
  prCheckListResponseSchema,
  recommendationListQuerySchema,
  recommendationListResponseSchema,
  scenarioListResponseSchema,
  scenarioOptionsSchema,
  simulationAnalyticsContextSchema,
  simulationAnalyticsReasonsSchema,
  simulationAnalyticsReportSchema,
  simulationEfficiencySchema,
  simulationExecutionPageQuerySchema,
  simulationExecutionPageSchema,
  simulationPlacesSchema,
  simulationRunAgentModelListResponseSchema,
  simulationRunSummaryQuerySchema,
  simulationRunSummaryResponseSchema,
  tagPageQuerySchema,
  tagPageSchema,
  topicPageSchema,
  workflowListResponseSchema,
  workflowOptionsSchema,
  connectorUsageSchema,
  connectorToolPageSchema,
  connectorInspectionListSchema,
} from '@agentrail/contracts';

export const noTourInput = z.undefined();
export const tourJourneyParams = z.object({
  journeyId: journeyParamsSchema.shape.journeyId,
});
export const tourScanParams = z.object({
  scanId: agentReadinessScanParamsSchema.shape.scanId,
});
export const tourProjectParams = z.object({
  projectId: feedbackProjectParamsSchema.shape.projectId,
});

export { pluginEnvironmentSchema };
export const tourRecordParams = z.object({ id: canonicalUuidSchema });
export const tourPluginPerformanceQuery = z.object({
  environment: pluginEnvironmentSchema.default('production'),
});

export const tourStopParams = z.object({ stopId: canonicalUuidSchema });
