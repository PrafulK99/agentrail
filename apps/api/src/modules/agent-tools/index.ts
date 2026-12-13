import type { FastifyPluginAsync } from 'fastify';

import type { AgentToolServices } from './handlers.js';
import type { AgentToolRegistry } from './registry.js';
import { mcpRoutes, type McpRouteOptions } from './routes.js';
import { loadViews } from './views.js';

interface AgentToolsModuleOptions extends Omit<
  McpRouteOptions,
  'tools' | 'handlers' | 'views' | 'agentrailFeedback' | 'sdkSetupAvailable'
> {
  readonly services: AgentToolServices;
  /** The catalog and its handlers, checked to agree when they were composed. */
  readonly registry: AgentToolRegistry;
}

/**
 * The MCP server over the application's agent tool catalog: Core's tools and
 * its extensions'.
 */
export const agentToolsModule: FastifyPluginAsync<
  AgentToolsModuleOptions
> = async (app, { services, registry, ...routeOptions }) => {
  await app.register(mcpRoutes, {
    ...routeOptions,
    tools: registry.tools,
    handlers: registry.handlers,
    views: await loadViews(),
    agentrailFeedback: services.agentrailReports !== undefined,
    sdkSetupAvailable: (orgId) => services.sdkSetup.availableTo(orgId),
  });
};
