import type { FastifyPluginCallback } from 'fastify';
import fastifyPlugin from 'fastify-plugin';

import { agentAuthRoutes } from './routes.js';
import type { AgentAuthService } from './service.js';

interface AgentAuthModuleOptions {
  service: AgentAuthService;
}

const registerAgentAuth: FastifyPluginCallback<AgentAuthModuleOptions> = (
  app,
  { service },
  done,
) => {
  app.register(agentAuthRoutes, { service });
  done();
};

export const agentAuthModule = fastifyPlugin(registerAgentAuth, {
  name: 'agent-auth',
});

export {
  createAgentAuthService,
  createAgentCredentialSecurityFacts,
} from './service.js';
export type {
  AgentAuthServiceConfig,
  AgentCredentialSecurityFacts,
} from './service.js';
