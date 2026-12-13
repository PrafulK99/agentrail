import type { FastifyPluginAsync } from 'fastify';

import { getStartedRoutes } from './routes.js';
import type { GetStartedService } from './service.js';

interface GetStartedModuleOptions {
  getStartedService: GetStartedService;
}

export const getStartedModule: FastifyPluginAsync<
  GetStartedModuleOptions
> = async (app, options) => {
  await app.register(getStartedRoutes, options);
};

export { createGetStartedService, type GetStartedService } from './service.js';
