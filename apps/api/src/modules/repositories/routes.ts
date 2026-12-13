import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  pageNumberQuerySchema,
  starterRepositoryPageSchema,
} from './schema.js';
import type { StarterService } from './starter-service.js';

interface StarterRoutesOptions {
  starterService: StarterService;
}

export const starterRoutes: FastifyPluginAsync<StarterRoutesOptions> = (
  app,
  { starterService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Our starters are platform configuration, identical for every workspace,
  // so any member of any organization may read them, as the agent catalogue.
  typedApp.get(
    '/v1/simulation-starter-repositories',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listSimulationStarterRepositories',
        summary: 'List the starter repositories simulations can start from',
        querystring: pageNumberQuerySchema,
        response: { 200: starterRepositoryPageSchema },
      },
    },
    (request) => starterService.page(request.query),
  );
  return Promise.resolve();
};
