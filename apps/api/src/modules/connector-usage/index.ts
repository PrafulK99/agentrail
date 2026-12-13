import type { FastifyPluginAsync } from 'fastify';

import { connectorUsageRoutes } from './routes.js';
import type { ConnectorUsageService } from './service.js';

export {
  createConnectorUsageService,
  type ConnectorUsageService,
  type UsageUnit,
} from './service.js';
export { CONNECTOR_USAGE_DUE, connectorUsageDueSchema } from './events.js';

export const connectorUsageModule: FastifyPluginAsync<{
  usage: ConnectorUsageService;
}> = async (app, options) => {
  await app.register(connectorUsageRoutes, options);
};
