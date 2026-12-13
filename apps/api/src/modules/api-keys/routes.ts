import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationAdminContextOf } from '../../plugins/authentication.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import * as schemas from './schema.js';
import type { ApiKeyService } from './service.js';

/**
 * Key management: web app routes for an Admin
 * signed in as a person. No API key, agent or connected app reaches them.
 */
export const apiKeyRoutes: FastifyPluginAsync<{
  apiKeyService: ApiKeyService;
  accountObserver?: AccountObserver;
}> = (app, { apiKeyService, accountObserver }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/api-keys';

  typed.get(
    base,
    {
      preHandler: [app.requireOrganizationAdmin, app.requireHumanSession],
      schema: {
        operationId: 'listApiKeys',
        summary: "List the workspace's Customer API keys",
        params: schemas.apiKeyWorkspaceParamsSchema,
        response: { 200: schemas.apiKeyListResponseSchema },
      },
    },
    (request) =>
      apiKeyService.list(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.post(
    base,
    {
      preHandler: [
        app.requireOrganizationAdmin,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'createApiKey',
        summary: 'Create a Customer API key; its secret is shown only now',
        params: schemas.apiKeyWorkspaceParamsSchema,
        body: schemas.apiKeyCreateRequestSchema,
        response: { 201: schemas.apiKeyCreatedResponseSchema },
      },
    },
    async (request, reply) => {
      const admin = organizationAdminContextOf(request);
      const created = await apiKeyService.create(
        admin,
        request.params.workspaceId,
        request.body,
      );
      accountObserver?.observe(request, () => ({
        surface: 'browser',
        checkpoint: 'api_key_created',
        authMethod: 'unknown',
        principalId: admin.userId,
        account: { kind: 'org', id: admin.orgId },
        credentialKind: 'api_key',
        idempotencyKey: `api_key_created:${created.id}`,
      }));
      return reply.code(201).send(created);
    },
  );

  typed.delete(
    `${base}/:apiKeyId`,
    {
      preHandler: [
        app.requireOrganizationAdmin,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'revokeApiKey',
        summary: 'Revoke a Customer API key at once and for good',
        params: schemas.apiKeyParamsSchema,
        response: { 200: schemas.apiKeyRevokeResponseSchema },
      },
    },
    (request) =>
      apiKeyService.revoke(organizationAdminContextOf(request), request.params),
  );

  return Promise.resolve();
};
