import type { AgentSetup } from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { identityContextOf } from '../../plugins/authentication.js';
import {
  authenticatedRateLimitedRouteConfig,
  authenticatedRouteRateLimit,
} from '../../plugins/rate-limit.js';
import {
  agentAccessSchema,
  agentAccessUpdateRequestSchema,
  agentSetupSchema,
  connectedAppListQuerySchema,
  connectedAppDisconnectResponseSchema,
  connectedAppListResponseSchema,
  connectedAppParamsSchema,
  organizationParamsSchema,
} from './schema.js';
import type { AgentAccessService } from './service.js';

interface AgentAccessRoutesOptions {
  readonly service: AgentAccessService;
  readonly setup: AgentSetup;
}

/**
 * Agent access controls. People only: an agent does not
 * switch its own access or disconnect a connection.
 */
export const agentAccessRoutes: FastifyPluginAsync<AgentAccessRoutesOptions> = (
  app,
  { service, setup },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const people = [app.requireActiveIdentity, app.requireHumanSession];
  const peopleChanging = [
    ...people,
    app.rateLimit(authenticatedRouteRateLimit),
  ];

  // How to connect an agent to this deployment: the same for everyone here.
  typed.get(
    '/v1/agent-setup',
    {
      preHandler: people,
      schema: {
        operationId: 'getAgentSetup',
        summary: 'How to connect a coding agent to Agentrail',
        response: { 200: agentSetupSchema },
      },
    },
    () => setup,
  );

  typed.get(
    '/v1/organizations/:orgId/agent-access',
    {
      preHandler: people,
      schema: {
        operationId: 'getAgentAccess',
        summary:
          'Whether connected apps and agents may act for the organization',
        params: organizationParamsSchema,
        response: { 200: agentAccessSchema },
      },
    },
    (request) => service.get(identityContextOf(request), request.params.orgId),
  );

  typed.put(
    '/v1/organizations/:orgId/agent-access',
    {
      preHandler: peopleChanging,
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'setAgentAccess',
        summary: 'Turn agent access on or off for the organization',
        params: organizationParamsSchema,
        body: agentAccessUpdateRequestSchema,
        response: { 200: agentAccessSchema },
      },
    },
    (request) =>
      service.set(
        identityContextOf(request),
        request.params.orgId,
        request.body,
      ),
  );

  typed.get(
    '/v1/organizations/:orgId/connected-apps',
    {
      preHandler: people,
      schema: {
        operationId: 'listConnectedApps',
        summary: 'List the apps connected to Agentrail for people here',
        params: organizationParamsSchema,
        querystring: connectedAppListQuerySchema,
        response: { 200: connectedAppListResponseSchema },
      },
    },
    (request) =>
      service.listConnectedApps(
        identityContextOf(request),
        request.params.orgId,
        request.query,
      ),
  );

  typed.delete(
    '/v1/organizations/:orgId/connected-apps/:connectedAppId',
    {
      preHandler: peopleChanging,
      config: authenticatedRateLimitedRouteConfig,
      schema: {
        operationId: 'disconnectConnectedApp',
        summary: 'Disconnect an app from Agentrail',
        params: connectedAppParamsSchema,
        response: { 200: connectedAppDisconnectResponseSchema },
      },
    },
    (request) =>
      service.disconnect(
        identityContextOf(request),
        request.params.orgId,
        request.params.connectedAppId,
      ),
  );
  return Promise.resolve();
};
