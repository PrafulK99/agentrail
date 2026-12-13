import type { FastifyPluginAsync } from 'fastify';

import { starterRoutes } from './routes.js';
import type { StarterService } from './starter-service.js';

interface StarterModuleOptions {
  starterService: StarterService;
}

export const starterModule: FastifyPluginAsync<StarterModuleOptions> = async (
  app,
  options,
) => {
  await app.register(starterRoutes, options);
};

export {
  createStarterService,
  type StarterService,
} from './starter-service.js';
