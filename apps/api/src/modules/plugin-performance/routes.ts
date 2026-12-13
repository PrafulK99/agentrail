import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import { pluginForReader } from './plugin-reader.js';
import type { PluginRegistryService } from './plugin-registry-service.js';
import * as schemas from './schema.js';
export const pluginRegistryRoutes: FastifyPluginAsync<{
  registry: PluginRegistryService;
}> = (app, { registry }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const base = '/v1/workspaces/:workspaceId/plugins';
  typed.get(
    base,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listPlugins',
        summary: 'List configured plugins',
        params: schemas.workspaceParamsSchema,
        querystring: schemas.paginationQuerySchema,
        response: { 200: schemas.pluginListSchema },
      },
    },
    (request) =>
      registry.list(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  typed.post(
    base,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createPlugin',
        summary: 'Register a plugin identity',
        params: schemas.workspaceParamsSchema,
        body: schemas.pluginCreateSchema,
        response: { 201: schemas.pluginSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await registry.create(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );
  typed.get(
    `${base}/:pluginId`,
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        headers: schemas.pluginReadHeadersSchema,
        operationId: 'getPlugin',
        summary: 'Inspect a plugin and its most recent 100 deployments',
        params: schemas.pluginParamsSchema,
        response: { 200: schemas.pluginDetailSchema },
      },
    },
    async (request) =>
      pluginForReader(
        await registry.get(organizationContextOf(request), request.params),
        request.headers[schemas.PLUGIN_MCP_SURFACE_HEADER] === 'true',
      ),
  );
  typed.post(
    `${base}/:pluginId/deployments`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createPluginBinding',
        summary: 'Bind a plugin deployment to an authenticated source',
        params: schemas.pluginParamsSchema,
        body: schemas.pluginBindingCreateSchema,
        response: { 201: schemas.pluginBindingSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await registry.bind(
            organizationAdminContextOf(request),
            request.params,
            request.body,
          ),
        ),
  );
  typed.put(
    `${base}/:pluginId/mcp-surface`,
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        headers: schemas.pluginReadHeadersSchema,
        operationId: 'setPluginMcpSurface',
        summary:
          "Choose the Brand Vault MCP server a plugin's submission check signs in to",
        params: schemas.pluginParamsSchema,
        body: schemas.pluginMcpSurfacePutSchema,
        response: { 200: schemas.pluginDetailSchema },
      },
    },
    async (request) =>
      pluginForReader(
        await registry.setMcpSurface(
          organizationAdminContextOf(request),
          request.params,
          request.body,
        ),
        request.headers[schemas.PLUGIN_MCP_SURFACE_HEADER] === 'true',
      ),
  );
  return Promise.resolve();
};
