import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import {
  organizationParamsSchema,
  paginationQuerySchema,
  workspaceCreateRequestSchema,
  workspaceDeletionResponseSchema,
  workspaceListResponseSchema,
  workspaceParamsSchema,
  workspaceRenameRequestSchema,
  workspaceResponseSchema,
} from './schema.js';
import type { WorkspaceService } from './service.js';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';

interface WorkspaceRoutesOptions {
  workspaceService: WorkspaceService;
}

export const workspaceRoutes: FastifyPluginAsync<WorkspaceRoutesOptions> = (
  app,
  { workspaceService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/organizations/:orgId/workspaces',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listWorkspaces',
        summary: "List an organization's workspaces",
        params: organizationParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: workspaceListResponseSchema },
      },
    },
    async (request) =>
      workspaceService.list(
        organizationContextOf(request),
        request.params.orgId,
        request.query,
      ),
  );

  typedApp.post(
    '/v1/organizations/:orgId/workspaces',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createWorkspace',
        summary: 'Create a workspace',
        params: organizationParamsSchema,
        body: workspaceCreateRequestSchema,
        response: { 201: workspaceResponseSchema },
      },
    },
    async (request, reply) => {
      const workspace = await workspaceService.create(
        organizationAdminContextOf(request),
        request.params.orgId,
        request.body,
      );
      return reply.code(201).send(workspace);
    },
  );

  typedApp.get(
    '/v1/workspaces/:workspaceId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getWorkspace',
        summary: 'Read a workspace',
        params: workspaceParamsSchema,
        response: { 200: workspaceResponseSchema },
      },
    },
    async (request) =>
      workspaceService.get(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.patch(
    '/v1/workspaces/:workspaceId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateWorkspace',
        summary: 'Update a workspace',
        params: workspaceParamsSchema,
        body: workspaceRenameRequestSchema,
        response: { 200: workspaceResponseSchema },
      },
    },
    async (request) =>
      workspaceService.rename(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteWorkspace',
        summary: 'Delete a workspace',
        params: workspaceParamsSchema,
        response: { 200: workspaceDeletionResponseSchema },
      },
    },
    async (request) =>
      workspaceService.delete(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );
  return Promise.resolve();
};
