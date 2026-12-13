import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import * as schemas from './schema.js';
import type { WorkflowManagementService } from './management-service.js';

export const workflowRoutes: FastifyPluginAsync<{
  workflowService: WorkflowManagementService;
}> = (app, { workflowService }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/workflows';
  const namespaces = '/v1/workspaces/:workspaceId/attempt-namespaces';
  typed.get(
    namespaces,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listAttemptNamespaces',
        summary: 'List operation namespaces and their active producers',
        params: schemas.workspaceParamsSchema,
        querystring: schemas.paginationQuerySchema,
        response: { 200: schemas.attemptNamespaceListSchema },
      },
    },
    (request) =>
      workflowService.tracking.listAttemptNamespaces(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.post(
    namespaces,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createAttemptNamespace',
        summary: 'Authorize server producers for a shared operation namespace',
        params: schemas.workspaceParamsSchema,
        body: schemas.attemptNamespaceCreateSchema,
        response: { 201: schemas.attemptNamespaceSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await workflowService.tracking.createAttemptNamespace(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );
  typed.post(
    `${namespaces}/:namespaceId/producers`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'authorizeAttemptProducers',
        summary:
          'Add server producer permissions without replacing historical grants',
        params: schemas.attemptNamespaceParamsSchema,
        body: schemas.attemptNamespaceProducersSchema,
        response: { 200: schemas.attemptNamespaceSchema },
      },
    },
    (request) =>
      workflowService.tracking.authorizeAttemptProducers(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );
  typed.get(
    `${base}/:workflowId/tracking`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflowTracking',
        summary:
          'Read production tracking and its 20 most recent configurations',
        params: schemas.workflowParamsSchema,
        response: { 200: schemas.workflowTrackingSchema },
      },
    },
    (request) =>
      workflowService.tracking.getTracking(
        organizationContextOf(request),
        request.params,
      ),
  );
  typed.put(
    `${base}/:workflowId/tracking`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'saveWorkflowTracking',
        summary: 'Save an immutable production tracking configuration',
        params: schemas.workflowParamsSchema,
        body: schemas.workflowTrackingWriteSchema,
        response: { 200: schemas.workflowTrackingSchema },
      },
    },
    (request) =>
      workflowService.tracking.saveTracking(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );
  typed.get(
    base,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listWorkflows',
        summary: 'List workflow definitions',
        params: schemas.workspaceParamsSchema,
        querystring: schemas.workflowListQuerySchema,
        response: { 200: schemas.workflowListResponseSchema },
      },
    },
    (request) =>
      workflowService.list(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    `${base}/options`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflowOptions',
        querystring: schemas.workflowOptionsQuerySchema,
        summary:
          'Read products and the Brand Vault version for a workflow definition',
        params: schemas.workspaceParamsSchema,
        response: { 200: schemas.workflowOptionsSchema },
      },
    },
    (request) =>
      workflowService.options(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query.brandVaultVersionId,
      ),
  );
  typed.get(
    `${base}/:workflowId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflow',
        summary:
          'Inspect a workflow, its scenarios, last attempt and definition history',
        params: schemas.workflowParamsSchema,
        response: { 200: schemas.workflowDetailSchema },
      },
    },
    (request) =>
      workflowService.get(organizationContextOf(request), request.params),
  );
  typed.post(
    base,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createWorkflow',
        summary: 'Add a workflow from its full definition',
        params: schemas.workspaceParamsSchema,
        body: schemas.workflowDefinitionRequestSchema,
        response: { 201: schemas.workflowDetailSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await workflowService.create(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );
  typed.put(
    `${base}/:workflowId/surface`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'changeWorkflowSurface',
        summary:
          "Move a workflow's job to another surface of its product, and try it there",
        params: schemas.workflowParamsSchema,
        body: schemas.workflowSurfaceRequestSchema,
        response: { 200: schemas.workflowDetailSchema },
      },
    },
    (request) =>
      workflowService.changeSurface(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );
  typed.post(
    `${base}/jobs`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'addWorkflowJob',
        summary:
          'Add a job in one sentence: one workflow on each surface, each tried there',
        params: schemas.workspaceParamsSchema,
        body: schemas.workflowJobRequestSchema,
        response: { 201: schemas.workflowJobAddedSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await workflowService.addJob(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );
  typed.patch(
    `${base}/:workflowId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateWorkflow',
        summary: 'Create an immutable workflow definition',
        params: schemas.workflowParamsSchema,
        body: schemas.workflowUpdateRequestSchema,
        response: { 200: schemas.workflowDetailSchema },
      },
    },
    (request) =>
      workflowService.update(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );
  typed.post(
    `${base}/pause`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'pauseWorkflows',
        summary:
          'Pause or resume scheduled runs and journey-alert replays for workflows',
        params: schemas.workspaceParamsSchema,
        body: schemas.workflowPauseRequestSchema,
        response: { 200: schemas.workflowPauseResponseSchema },
      },
    },
    (req) =>
      workflowService.pause(
        organizationContextOf(req),
        req.params.workspaceId,
        req.body,
      ),
  );
  typed.delete(
    `${base}/:workflowId`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'archiveWorkflow',
        summary: 'Archive a workflow and its scenarios, preserving runs',
        params: schemas.workflowParamsSchema,
        response: { 200: schemas.workflowArchiveResponseSchema },
      },
    },
    (request) =>
      workflowService.archive(
        organizationAdminContextOf(request),
        request.params,
      ),
  );
  typed.get(
    `${base}/:workflowId/versions/:workflowVersionId/check-readiness`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'checkWorkflowReadiness',
        summary: "Read what a workflow's last attempt met; starts nothing",
        params: schemas.workflowVersionParamsSchema,
        response: { 200: schemas.workflowReadinessResponseSchema },
      },
    },
    (request) =>
      workflowService.readiness(
        organizationAdminContextOf(request),
        request.params,
      ),
  );
  typed.get(
    `${base}/:workflowId/last-attempt`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkflowLastAttempt',
        summary:
          "Read what Agentrail's last attempt at a workflow's job did and met",
        params: schemas.workflowParamsSchema,
        response: { 200: schemas.workflowLastAttemptDetailSchema },
      },
    },
    (request) =>
      workflowService.lastAttemptDetail(
        organizationContextOf(request),
        request.params,
      ),
  );
  typed.post(
    `${base}/:workflowId/regenerate`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'regenerateWorkflow',
        summary: "Ask for the workflow's job to be attempted again",
        params: schemas.workflowParamsSchema,
        response: { 200: schemas.workflowActionResponseSchema },
      },
    },
    (request) =>
      workflowService.regenerate(
        organizationAdminContextOf(request),
        request.params,
      ),
  );
  return Promise.resolve();
};
