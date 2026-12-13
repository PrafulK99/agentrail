import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import {
  currentContextResponseSchema,
  organizationSwitchPreparationResponseSchema,
  organizationSwitchRequestSchema,
} from './schema.js';
import type { OrganizationSwitchService } from './service.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import {
  identityContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';

interface OrganizationSwitchRoutesOptions {
  organizationSwitchService: OrganizationSwitchService;
}

export const organizationSwitchRoutes: FastifyPluginAsync<
  OrganizationSwitchRoutesOptions
> = (app, { organizationSwitchService }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  typedApp.post(
    '/v1/organization-switches/prepare',
    {
      preHandler: [
        app.requireActiveIdentity,
        app.requireHumanSession,
        app.rateLimit(authenticatedRouteRateLimit),
      ],
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'prepareOrganizationSwitch',
        summary: 'Prepare a switch to another organization',
        body: organizationSwitchRequestSchema,
        response: { 200: organizationSwitchPreparationResponseSchema },
      },
    },
    async (request) =>
      organizationSwitchService.prepare(
        identityContextOf(request),
        request.body,
      ),
  );

  typedApp.post(
    '/v1/organization-switches/validate',
    {
      preHandler: [app.requireOrganizationMember, app.requireHumanSession],
      schema: {
        operationId: 'validateOrganizationSwitch',
        summary: "Confirm a switched session's organization",
        body: organizationSwitchRequestSchema,
        response: { 200: currentContextResponseSchema },
      },
    },
    async (request) =>
      organizationSwitchService.validate(
        organizationContextOf(request),
        request.body,
      ),
  );

  typedApp.get(
    '/v1/me/context',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getMyContext',
        summary: "Read the signed-in user's current organization and workspace",
        response: { 200: currentContextResponseSchema },
      },
    },
    async (request) =>
      organizationSwitchService.validate(organizationContextOf(request), {
        targetOrgId: organizationContextOf(request).orgId,
      }),
  );
  return Promise.resolve();
};
