import type { AgentSetup } from '@agentrail/contracts';
import type { FastifyPluginAsync } from 'fastify';

import { agentAccessRoutes } from './routes.js';
import type { AgentAccessService } from './service.js';

export const agentAccessModule: FastifyPluginAsync<{
  readonly service: AgentAccessService;
  readonly setup: AgentSetup;
}> = async (app, options) => {
  await app.register(agentAccessRoutes, options);
};

export {
  createAgentAccessService,
  type AgentAccessService,
} from './service.js';
