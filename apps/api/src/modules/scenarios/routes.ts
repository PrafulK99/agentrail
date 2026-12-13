import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { AdminRequiredError } from '../../access/access-context-service.js';
import {
  organizationContextOf,
  organizationAdminContextOf,
} from '../../plugins/authentication.js';
import * as schema from './schema.js';
import type { ScenarioManagementService } from './management-service.js';
export const scenarioRoutes: FastifyPluginAsync<{
  scenarioService: ScenarioManagementService;
}> = (app, { scenarioService: service }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/scenarios',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listScenarios',
        summary: 'List scenarios',
        params: schema.workspaceParamsSchema,
        querystring: schema.scenarioListQuerySchema,
        response: { 200: schema.scenarioListResponseSchema },
      },
    },
    (req) =>
      service.list(
        organizationContextOf(req),
        req.params.workspaceId,
        req.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/scenario-options',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getScenarioOptions',
        summary: 'Read scenario choices',
        params: schema.workspaceParamsSchema,
        response: { 200: schema.scenarioOptionsSchema },
      },
    },
    (req) =>
      service.options(organizationContextOf(req), req.params.workspaceId),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/scenarios/:scenarioId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getScenario',
        summary: 'Read a scenario and its current text',
        params: schema.scenarioParamsSchema,
        response: { 200: schema.scenarioDetailSchema },
      },
    },
    (req) =>
      service.get(
        organizationContextOf(req),
        req.params.workspaceId,
        req.params.scenarioId,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/scenarios/:scenarioId/versions',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listScenarioVersions',
        summary: 'Read a page of saved scenario versions',
        params: schema.scenarioParamsSchema,
        querystring: schema.paginationQuerySchema,
        response: { 200: schema.scenarioVersionListResponseSchema },
      },
    },
    (req) =>
      service.versions(
        organizationContextOf(req),
        req.params.workspaceId,
        req.params.scenarioId,
        req.query,
      ),
  );
  typed.post(
    '/v1/workspaces/:workspaceId/scenarios',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createScenario',
        summary: 'Create a scenario',
        params: schema.workspaceParamsSchema,
        body: schema.scenarioWriteRequestSchema,
        response: { 201: schema.scenarioDetailSchema },
      },
    },
    async (req, reply) =>
      reply
        .code(201)
        .send(
          await service.create(
            organizationAdminContextOf(req),
            req.params.workspaceId,
            req.body,
          ),
        ),
  );
  typed.patch(
    '/v1/workspaces/:workspaceId/scenarios/:scenarioId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateScenario',
        summary: 'Edit a scenario',
        params: schema.scenarioParamsSchema,
        body: schema.scenarioUpdateRequestSchema,
        response: { 200: schema.scenarioDetailSchema },
      },
    },
    (req) =>
      service.update(
        organizationAdminContextOf(req),
        req.params.workspaceId,
        req.params.scenarioId,
        req.body,
      ),
  );
  typed.patch(
    '/v1/workspaces/:workspaceId/scenarios/agent-models',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'setScenarioAgentModels',
        summary: 'Replace agent models for selected scenarios or workflows',
        description:
          'Provide exactly one list, workflowIds or scenarioIds, with 1 to 100 IDs.',
        params: schema.workspaceParamsSchema,
        body: schema.scenarioBulkAgentModelsRequestSchema,
        response: { 200: schema.scenarioBulkAgentModelsResponseSchema },
      },
    },
    (req) =>
      service.setAgentModels(
        organizationContextOf(req),
        req.params.workspaceId,
        req.body,
      ),
  );
  typed.post(
    '/v1/workspaces/:workspaceId/scenarios/pause',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'pauseScenarios',
        summary:
          'Pause or resume scheduled runs and journey-alert replays for scenarios',
        params: schema.workspaceParamsSchema,
        body: schema.scenarioPauseRequestSchema,
        response: { 200: schema.scenarioPauseResponseSchema },
      },
    },
    (req) =>
      service.pause(
        organizationContextOf(req),
        req.params.workspaceId,
        req.body,
      ),
  );
  typed.post(
    '/v1/workspaces/:workspaceId/scenarios/archive',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'archiveScenarios',
        summary: 'Archive (soft-delete) selected scenarios and keep their runs',
        description:
          'Archiving a scenario attached to a workflow requires an Admin.',
        params: schema.workspaceParamsSchema,
        body: schema.scenarioArchiveRequestSchema,
        response: { 200: schema.scenarioArchiveResponseSchema },
      },
    },
    async (req) => {
      const outcome = await service.archiveBulk(
        organizationContextOf(req),
        req.params.workspaceId,
        req.body.scenarioIds,
      );
      if (outcome.kind === 'forbidden') throw new AdminRequiredError();
      return outcome.value;
    },
  );
  typed.delete(
    '/v1/workspaces/:workspaceId/scenarios/:scenarioId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'deleteScenario',
        summary: 'Delete a scenario and keep its runs',
        description:
          'Deleting a scenario attached to a workflow requires an Admin.',
        params: schema.scenarioParamsSchema,
        response: { 200: schema.scenarioDeletionResponseSchema },
      },
    },
    async (req) => {
      const outcome = await service.delete(
        organizationContextOf(req),
        req.params.workspaceId,
        req.params.scenarioId,
      );
      if (outcome.kind === 'forbidden') throw new AdminRequiredError();
      return outcome.value;
    },
  );
  return Promise.resolve();
};
