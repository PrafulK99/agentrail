import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { organizationContextOf } from '../../plugins/authentication.js';
import {
  recommendationListQuerySchema,
  recommendationsBadgeResponseSchema,
  recommendationParamsSchema,
  recommendationListResponseSchema,
  recommendationDetailSchema,
  recommendationMuteBodySchema,
  recommendationTestStartedSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { RecommendationReadService } from './read-service.js';
import type { RecommendationTestService } from './test-service.js';

/**
 * The list, recommendation detail, and a person's mute, unmute and Recheck.
 */
export const recommendationRoutes: FastifyPluginAsync<{
  service: RecommendationReadService;
  tests?: RecommendationTestService | undefined;
}> = (app, { service, tests }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/recommendations',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listRecommendations',
        summary: 'List product recommendations',
        params: workspaceParamsSchema,
        querystring: recommendationListQuerySchema,
        response: { 200: recommendationListResponseSchema },
      },
    },
    (request) =>
      service.list(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/recommendations/badge',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getRecommendationsBadge',
        summary: 'Count open recommendations visible in this workspace',
        params: workspaceParamsSchema,
        response: { 200: recommendationsBadgeResponseSchema },
      },
    },
    (request) =>
      service.badge(organizationContextOf(request), request.params.workspaceId),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/recommendations/:recommendationId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getRecommendation',
        summary: 'Read a recommendation and the runs behind it',
        params: recommendationParamsSchema,
        response: { 200: recommendationDetailSchema },
      },
    },
    (request) =>
      service.get(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.recommendationId,
      ),
  );
  typed.post(
    '/v1/workspaces/:workspaceId/recommendations/:recommendationId/mute',
    {
      preValidation: (request, _reply, done) => {
        // Fastify passes an absent body to its validator as null.
        if (request.body === undefined) request.body = {};
        done();
      },
      // A person mutes; agents read.
      preHandler: [app.requireOrganizationMember, app.requireHumanSession],
      schema: {
        operationId: 'muteRecommendation',
        summary: 'Mute a recommendation',
        params: recommendationParamsSchema,
        body: recommendationMuteBodySchema,
        response: { 200: recommendationDetailSchema },
      },
    },
    (request) =>
      service.mute(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.recommendationId,
        request.body,
      ),
  );
  typed.post(
    '/v1/workspaces/:workspaceId/recommendations/:recommendationId/unmute',
    {
      // A person mutes; agents read.
      preHandler: [app.requireOrganizationMember, app.requireHumanSession],
      schema: {
        operationId: 'unmuteRecommendation',
        summary: 'Set a muted recommendation back to open',
        params: recommendationParamsSchema,
        response: { 200: recommendationDetailSchema },
      },
    },
    (request) =>
      service.unmute(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.recommendationId,
      ),
  );
  if (tests !== undefined) {
    typed.post(
      '/v1/workspaces/:workspaceId/recommendations/:recommendationId/recheck',
      {
        preHandler: [app.requireOrganizationMember, app.requireHumanSession],
        schema: {
          operationId: 'recheckRecommendation',
          summary: "Rerun a recommendation's asks on the live product",
          params: recommendationParamsSchema,
          response: { 202: recommendationTestStartedSchema },
        },
      },
      async (request, reply) =>
        reply
          .code(202)
          .send(
            await tests.recheck(
              organizationContextOf(request),
              request.params.workspaceId,
              request.params.recommendationId,
            ),
          ),
    );
  }
  return Promise.resolve();
};
