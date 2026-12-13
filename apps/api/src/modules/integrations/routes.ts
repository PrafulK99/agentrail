import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import {
  integrationCallbackRequestSchema,
  integrationCallbackResultSchema,
  integrationConnectionListSchema,
  integrationConnectionParamsSchema,
  integrationConnectionSchema,
  integrationConnectLinkRequestSchema,
  integrationConnectLinkSchema,
  integrationProviderParamsSchema,
  slackAlertChannelRequestSchema,
  slackAlertChannelSchema,
  slackChannelListSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { IntegrationService } from './service.js';

interface IntegrationRoutesOptions {
  integrationService: IntegrationService;
}

/**
 * the design §3. Workspace-scoped, like
 * `competitors/routes.ts`: every member reads; Admins change.
 */
export const integrationRoutes: FastifyPluginAsync<IntegrationRoutesOptions> = (
  app,
  { integrationService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  const writes = {
    preHandler: [
      app.requireOrganizationAdmin,
      app.rateLimit(authenticatedRouteRateLimit),
    ],
    config: authenticatedRateLimitedRouteConfig,
  };

  typedApp.get(
    '/v1/workspaces/:workspaceId/integrations',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listIntegrationConnections',
        summary: "List a workspace's Slack, Linear and GitHub connections",
        params: workspaceParamsSchema,
        response: { 200: integrationConnectionListSchema },
      },
    },
    (request) =>
      integrationService.list(
        organizationContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/integrations/:provider/connect-link',
    {
      ...writes,
      schema: {
        operationId: 'createIntegrationConnectLink',
        summary: "Get the vendor page that approves Agentrail's app",
        params: integrationProviderParamsSchema,
        // Optional: a connect that names no page sends no body, which
        // arrives here as null, and the callback goes where it always has.
        body: integrationConnectLinkRequestSchema.nullish(),
        response: { 200: integrationConnectLinkSchema },
      },
    },
    (request) =>
      integrationService.connectLink(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.params.provider,
        request.body?.returnTo,
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/integrations/:provider/callback',
    {
      ...writes,
      schema: {
        operationId: 'completeIntegrationConnection',
        summary: 'Finish connecting a vendor account after its approval page',
        params: integrationProviderParamsSchema,
        body: integrationCallbackRequestSchema,
        response: { 200: integrationCallbackResultSchema },
      },
    },
    (request) =>
      integrationService.complete(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.params.provider,
        request.body,
      ),
  );

  // The journey-alert channel on the workspace's Slack: Admins only.
  typedApp.get(
    '/v1/workspaces/:workspaceId/integrations/slack/channels',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'listSlackAlertChannels',
        summary:
          "List the Slack workspace's public channels and the journey alerts channel",
        params: workspaceParamsSchema,
        response: { 200: slackChannelListSchema },
      },
    },
    (request) =>
      integrationService.slackChannels(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.put(
    '/v1/workspaces/:workspaceId/integrations/slack/alert-channel',
    {
      ...writes,
      schema: {
        operationId: 'setSlackAlertChannel',
        summary: 'Pick the Slack channel journey alerts go to',
        params: workspaceParamsSchema,
        body: slackAlertChannelRequestSchema,
        response: { 200: slackAlertChannelSchema },
      },
    },
    (request) =>
      integrationService.setSlackAlertChannel(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body.channelId,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/integrations/slack/alert-channel',
    {
      ...writes,
      schema: {
        operationId: 'clearSlackAlertChannel',
        summary: 'Clear the journey alerts channel, which stops Slack messages',
        params: workspaceParamsSchema,
        response: { 200: slackAlertChannelSchema },
      },
    },
    (request) =>
      integrationService.setSlackAlertChannel(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        null,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/integrations/:connectionId',
    {
      ...writes,
      schema: {
        operationId: 'disconnectIntegrationConnection',
        summary: "Disconnect a connection and remove Agentrail's app from it",
        params: integrationConnectionParamsSchema,
        response: { 200: integrationConnectionSchema },
      },
    },
    (request) =>
      integrationService.disconnect(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.params.connectionId,
      ),
  );

  return Promise.resolve();
};
