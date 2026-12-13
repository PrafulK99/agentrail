import type { FastifyPluginAsync } from 'fastify';
import { productTourRoutes } from './routes.js';
import { tourProgressRoutes } from './progress/routes.js';
import { createTourProgressService } from './progress/service.js';
import { createProductTourService } from './service.js';

export const productTourModule: FastifyPluginAsync<{
  now?: () => Date;
}> = async (app, options) => {
  await app.register(tourProgressRoutes, {
    service: createTourProgressService(app.db, options.now),
  });
  await app.register(productTourRoutes, {
    service: createProductTourService(options),
  });
};
