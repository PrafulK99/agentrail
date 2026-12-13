import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import {
  pageNumberQuerySchema,
  topicCreateRequestSchema,
  topicDeleteRequestSchema,
  topicDeletionResponseSchema,
  topicPageSchema,
  topicParamsSchema,
  topicSchema,
  topicUpdateRequestSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { TopicService } from './service.js';

interface TopicRoutesOptions {
  topicService: TopicService;
}

export const topicRoutes: FastifyPluginAsync<TopicRoutesOptions> = (
  app,
  { topicService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/workspaces/:workspaceId/topics',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listTopics',
        summary: "List the workspace's topics",
        params: workspaceParamsSchema,
        querystring: pageNumberQuerySchema,
        response: { 200: topicPageSchema },
      },
    },
    (request) =>
      topicService.page(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/topics',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createTopic',
        summary: 'Create a topic',
        params: workspaceParamsSchema,
        body: topicCreateRequestSchema,
        response: { 201: topicSchema },
      },
    },
    async (request, reply) => {
      const created = await topicService.create(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      );
      return reply.code(201).send(created);
    },
  );

  typedApp.patch(
    '/v1/workspaces/:workspaceId/topics/:topicId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateTopic',
        summary: 'Update a topic',
        params: topicParamsSchema,
        body: topicUpdateRequestSchema,
        response: { 200: topicSchema },
      },
    },
    (request) =>
      topicService.update(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/topics/:topicId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteTopic',
        summary: 'Delete a topic',
        params: topicParamsSchema,
        // Nullish rather than optional: a DELETE sent with no body at all
        // arrives here as null, and an empty topic must still delete without
        // an instruction. The service refuses one with scenarios that carries
        // no choice.
        body: topicDeleteRequestSchema.nullish(),
        response: { 200: topicDeletionResponseSchema },
      },
    },
    (request) =>
      topicService.delete(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );
  return Promise.resolve();
};
