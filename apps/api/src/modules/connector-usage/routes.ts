import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import { organizationContextOf } from '../../plugins/authentication.js';
import type { ConnectorUsageService } from './service.js';
import * as schemas from './schema.js';

export const connectorUsageRoutes: FastifyPluginAsync<{
  usage: ConnectorUsageService;
}> = (app, { usage }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/plugins/:pluginId/usage',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getConnectorUsage',
        summary:
          'Read MCP calls and signed-in accounts per client over the last 30 days',
        params: schemas.pluginParamsSchema,
        response: { 200: schemas.connectorUsageSchema },
      },
    },
    (request) => usage.read(organizationContextOf(request), request.params),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/plugins/:pluginId/usage/tools',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listConnectorTools',
        summary:
          'List MCP calls and errors per tool, resource or prompt over the last 30 days, most calls first',
        params: schemas.pluginParamsSchema,
        querystring: schemas.connectorToolPageQuerySchema,
        response: { 200: schemas.connectorToolPageSchema },
      },
    },
    (request) =>
      usage.tools(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );
  return Promise.resolve();
};
