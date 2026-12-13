import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import {
  connectorInspectionListSchema,
  connectorInspectionParamsSchema,
  connectorInspectionSchema,
  paginationQuerySchema,
  pluginParamsSchema,
} from './schema.js';
import type { ConnectorInspectionService } from './service.js';

/**
 * A plugin's submission checks, for anyone in the workspace: run one, list
 * them, read one. HTTP only.
 */
export const connectorInspectionRoutes: FastifyPluginAsync<{
  readonly inspections: ConnectorInspectionService;
}> = (app, { inspections }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/plugins/:pluginId/inspections';

  typed.post(
    base,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'requestPluginInspection',
        summary:
          "Check a plugin's MCP server against its directory's submission rules",
        params: pluginParamsSchema,
        response: {
          200: connectorInspectionSchema,
          201: connectorInspectionSchema,
        },
      },
    },
    async (request, reply) => {
      const outcome = await inspections.request(
        organizationContextOf(request),
        request.params,
      );
      return reply
        .code(outcome.kind === 'created' ? 201 : 200)
        .send(outcome.inspection);
    },
  );

  typed.get(
    base,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listPluginInspections',
        summary: "List a plugin's submission checks, newest first",
        params: pluginParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: connectorInspectionListSchema },
      },
    },
    (request) =>
      inspections.list(
        organizationContextOf(request),
        request.params,
        request.query,
      ),
  );

  typed.get(
    `${base}/:inspectionId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getPluginInspection',
        summary: "Read one of a plugin's submission checks",
        params: connectorInspectionParamsSchema,
        response: { 200: connectorInspectionSchema },
      },
    },
    (request) =>
      inspections.get(organizationContextOf(request), request.params),
  );

  return Promise.resolve();
};
