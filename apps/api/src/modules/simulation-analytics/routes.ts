import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { z } from 'zod';
import {
  executionComparisonQuerySchema,
  simulationCompetitorComparisonQuerySchema,
  simulationCompetitorComparisonSchema,
  executionComparisonSchema,
  simulationAnalyticsFilterSchema,
  simulationAnalyticsContextSchema,
  simulationAnalyticsReportSchema,
  simulationAnalyticsReportQuerySchema,
  simulationAnalyticsReportMetricsSchema,
  simulationAnalyticsRunsQuerySchema,
  simulationAnalyticsRunsSchema,
  simulationAnalyticsReasonsQuerySchema,
  simulationAnalyticsReasonsSchema,
  simulationEfficiencyQuerySchema,
  simulationEfficiencySchema,
  simulationPlacesQuerySchema,
  simulationPlacesSchema,
} from '@agentrail/contracts';
import { organizationContextOf } from '../../plugins/authentication.js';
import type { SimulationAnalyticsReadService } from './public-read-service.js';
const params = z.object({ workspaceId: z.uuid() }).strict();
const commaList = (value: unknown) =>
  typeof value === 'string' ? value.split(',') : value;
const filter = simulationAnalyticsFilterSchema.extend({
  statuses: z.preprocess(
    commaList,
    simulationAnalyticsFilterSchema.shape.statuses,
  ),
});
export const simulationAnalyticsRoutes: FastifyPluginAsync<{
  analytics: SimulationAnalyticsReadService;
}> = (app, { analytics }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/comparison',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationExecutionComparison',
        summary:
          'Compare run endings on shared scenarios within the same setup',
        params,
        querystring: executionComparisonQuerySchema,
        response: { 200: executionComparisonSchema },
      },
    },
    (request) =>
      analytics.comparison(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/competitor-comparison',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationCompetitorComparison',
        summary:
          'Read competitor funnel counts, choice trends, head-to-head results and quotes',
        params,
        querystring: simulationCompetitorComparisonQuerySchema,
        response: { 200: simulationCompetitorComparisonSchema },
      },
    },
    (request) =>
      analytics.competitorComparison(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/context',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationAnalyticsContext',
        summary: 'Read simulation analytics context and candidate counts',
        params,
        querystring: filter,
        response: { 200: simulationAnalyticsContextSchema },
      },
    },
    (request) =>
      analytics.context(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/report',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationAnalyticsReport',
        summary:
          'Read scenario-weighted simulation analytics with pooled counts',
        params,
        querystring: simulationAnalyticsReportQuerySchema.extend({
          statuses: filter.shape.statuses,
          metrics: z.preprocess(
            commaList,
            simulationAnalyticsReportMetricsSchema.optional(),
          ),
        }),
        response: { 200: simulationAnalyticsReportSchema },
      },
    },
    (request) => {
      const { metrics, ...query } = request.query;
      return analytics.report(
        organizationContextOf(request),
        request.params.workspaceId,
        query,
        metrics,
      );
    },
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/runs',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationAnalyticsRuns',
        summary: 'Read the runs contributing to one analytical measure',
        params,
        querystring: simulationAnalyticsRunsQuerySchema.extend({
          statuses: filter.shape.statuses,
        }),
        response: { 200: simulationAnalyticsRunsSchema },
      },
    },
    (request) =>
      analytics.runs(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/reasons',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationAnalyticsReasons',
        summary:
          'Read recorded reasons against a product, several products (comma-separated), or every product of the kind',
        params,
        querystring: simulationAnalyticsReasonsQuerySchema.extend({
          statuses: filter.shape.statuses,
          // Several products arrive comma-separated, as statuses do.
          product: z.preprocess(
            (value) =>
              typeof value === 'string' && value.includes(',')
                ? value.split(',')
                : value,
            simulationAnalyticsReasonsQuerySchema.shape.product,
          ),
        }),
        response: { 200: simulationAnalyticsReasonsSchema },
      },
    },
    (request) =>
      analytics.reasons(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/places',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationPlaces',
        summary:
          'Read where one ask’s done runs spent their product steps and bytes, and docs read against not, per agent and model',
        params,
        querystring: simulationPlacesQuerySchema,
        response: { 200: simulationPlacesSchema },
      },
    },
    (request) =>
      analytics.places(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/simulation-analytics/efficiency',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationEfficiency',
        summary:
          'Read median product steps per done run per ask and agent, and median steps and tokens over time',
        params,
        querystring: simulationEfficiencyQuerySchema,
        response: { 200: simulationEfficiencySchema },
      },
    },
    (request) =>
      analytics.efficiency(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  return Promise.resolve();
};
