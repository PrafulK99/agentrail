import type { FastifyPluginCallback } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import fastifyPlugin from 'fastify-plugin';

import type { AgentAuthService } from './service.js';
import {
  authMdResponseSchema,
  protectedResourceMetadataResponseSchema,
} from './schema.js';

interface AgentAuthRouteOptions {
  service: AgentAuthService;
}

const registerAgentAuthRoutes: FastifyPluginCallback<AgentAuthRouteOptions> = (
  app,
  { service },
  done,
) => {
  app.addHook('onSend', (request, reply, _payload, next) => {
    if (request.url.startsWith('/v1/') && reply.statusCode === 401) {
      void reply.header(
        'www-authenticate',
        `Bearer resource_metadata="${service.resourceMetadataUrl()}"`,
      );
    }
    next();
  });

  app.withTypeProvider<ZodTypeProvider>().get(
    '/.well-known/oauth-protected-resource',
    {
      schema: {
        operationId: 'getProtectedResourceMetadata',
        summary: 'Read the OAuth protected-resource metadata',
        response: { 200: protectedResourceMetadataResponseSchema },
      },
    },
    () => service.protectedResourceMetadata(),
  );
  app.withTypeProvider<ZodTypeProvider>().get(
    '/auth.md',
    {
      schema: {
        operationId: 'getAuthInstructions',
        summary: 'Read the authentication instructions for agents',
        response: { 200: authMdResponseSchema },
      },
    },
    async (_request, reply) => {
      const instructions = await service.loadAuthMd();
      return reply.type('text/markdown; charset=utf-8').send(instructions);
    },
  );
  done();
};

export const agentAuthRoutes = fastifyPlugin(registerAgentAuthRoutes, {
  name: 'agent-auth-routes',
});
