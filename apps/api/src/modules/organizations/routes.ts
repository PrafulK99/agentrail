import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  organizationBootstrapResponseSchema,
  organizationCreateHeadersSchema,
  organizationCreateRequestSchema,
  organizationParamsSchema,
  organizationRenameRequestSchema,
  organizationResponseSchema,
  currentUserOrganizationListResponseSchema,
  paginationQuerySchema,
} from './schema.js';
import { z } from 'zod';
import type { OrganizationService } from './service.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import { identityContextOf } from '../../plugins/authentication.js';

interface OrganizationRoutesOptions {
  organizationService: OrganizationService;
}

export const organizationRoutes: FastifyPluginAsync<
  OrganizationRoutesOptions
> = (app, { organizationService }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  typedApp.post(
    '/v1/organizations',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'createOrganization',
        summary: 'Create an organization',
        headers: organizationCreateHeadersSchema,
        body: organizationCreateRequestSchema,
        response: {
          200: authSyncOperationResponseSchema,
          201: organizationBootstrapResponseSchema,
          202: authSyncOperationPendingResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const result = await organizationService.create(
        identityContextOf(request),
        request.body,
        request.headers['idempotency-key'],
      );
      switch (result.kind) {
        case 'created':
          return reply.code(201).send(result.organization);
        case 'replayed':
          return reply.code(200).send(result.operation);
        case 'pending':
          return reply.code(202).send(result.operation);
      }
    },
  );

  typedApp.get(
    '/v1/me/organizations',
    {
      preHandler: [app.requireActiveIdentity, app.requireHumanSession],
      schema: {
        operationId: 'listMyOrganizations',
        summary: "List the signed-in user's organizations",
        querystring: paginationQuerySchema,
        response: { 200: currentUserOrganizationListResponseSchema },
      },
    },
    async (request) => {
      const page = await organizationService.listCurrentUserOrganizations(
        identityContextOf(request),
        request.query,
      );
      // The switcher shows no agent-access state; agents read it through
      // organizations_list.
      return {
        items: page.items.map((organization) => ({
          id: organization.id,
          name: organization.name,
          role: organization.role,
          normalizedDomain: organization.normalizedDomain,
        })),
        nextCursor: page.nextCursor,
      };
    },
  );

  typedApp.patch(
    '/v1/organizations/:orgId',
    {
      preHandler: app.requireActiveIdentity,
      schema: {
        operationId: 'updateOrganization',
        summary: 'Update an organization',
        headers: organizationCreateHeadersSchema,
        params: organizationParamsSchema,
        body: organizationRenameRequestSchema,
        response: {
          200: z.union([
            organizationResponseSchema,
            authSyncOperationResponseSchema,
          ]),
        },
      },
    },
    async (request) =>
      organizationService.rename(
        identityContextOf(request),
        request.params.orgId,
        request.body,
        request.headers['idempotency-key'],
      ),
  );
  return Promise.resolve();
};
