import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import {
  tagPageQuerySchema,
  tagCreateRequestSchema,
  tagDeletionResponseSchema,
  tagPageSchema,
  tagParamsSchema,
  tagSchema,
  tagUpdateRequestSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { TagService } from './service.js';

interface TagRoutesOptions {
  tagService: TagService;
}

export const tagRoutes: FastifyPluginAsync<TagRoutesOptions> = (
  app,
  { tagService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Members read; an Admin adds, renames and deletes. Assigning a tag still
  // happens through the owning prompt or evaluation.
  typedApp.get(
    '/v1/workspaces/:workspaceId/tags',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listTags',
        summary: "List the workspace's tags",
        params: workspaceParamsSchema,
        querystring: tagPageQuerySchema,
        response: { 200: tagPageSchema },
      },
    },
    (request) =>
      tagService.page(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/tags',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createTag',
        summary: 'Create a tag',
        params: workspaceParamsSchema,
        body: tagCreateRequestSchema,
        response: { 201: tagSchema },
      },
    },
    async (request, reply) => {
      const created = await tagService.create(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply.code(201).send(created);
    },
  );

  typedApp.patch(
    '/v1/workspaces/:workspaceId/tags/:tagId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateTag',
        summary: 'Update a tag',
        params: tagParamsSchema,
        body: tagUpdateRequestSchema,
        response: { 200: tagSchema },
      },
    },
    (request) =>
      tagService.update(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/tags/:tagId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteTag',
        summary: 'Delete a tag',
        params: tagParamsSchema,
        response: { 200: tagDeletionResponseSchema },
      },
    },
    (request) =>
      tagService.delete(organizationAdminContextOf(request), request.params),
  );
  return Promise.resolve();
};
