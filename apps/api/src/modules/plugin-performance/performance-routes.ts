import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { organizationContextOf } from '../../plugins/authentication.js';
import type { PerformanceReadService } from './performance-read-service.js';
import * as schemas from './schema.js';
export const performanceRoutes: FastifyPluginAsync<{
  performance: PerformanceReadService;
}> = (app, { performance }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/workflows/:workflowId/performance',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflowPerformance',
        summary:
          'Inspect observed workflow completion for one immutable tracking configuration',
        params: schemas.workflowParamsSchema,
        querystring: schemas.workflowPerformanceQuerySchema,
        response: { 200: schemas.workflowPerformanceSchema },
      },
    },
    (request) =>
      performance.workflow(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/plugins/:pluginId/performance',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getPluginPerformance',
        summary: 'Inspect plugin participation across workflow attempts',
        params: schemas.pluginParamsSchema,
        querystring: schemas.performanceWindowQuerySchema,
        response: { 200: schemas.pluginPerformanceSchema },
      },
    },
    (request) =>
      performance.plugin(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/workflow-attempts/:attemptId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflowAttempt',
        summary: 'Inspect attempt evidence and its current journey membership',
        params: schemas.workflowAttemptParamsSchema,
        querystring: schemas.paginationQuerySchema,
        response: { 200: schemas.workflowAttemptDetailSchema },
      },
    },
    (request) =>
      performance.attempt(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/journeys/:journeyId/workflow-attempts',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listJourneyWorkflowAttempts',
        summary:
          'List distinct workflow attempts with evidence in this current journey',
        params: schemas.journeyParamsSchema,
        querystring: schemas.paginationQuerySchema,
        response: { 200: schemas.workflowAttemptListSchema },
      },
    },
    (request) =>
      performance.journey(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );
  return Promise.resolve();
};
