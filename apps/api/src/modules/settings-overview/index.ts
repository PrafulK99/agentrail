import type { FastifyPluginAsync } from 'fastify';

import { settingsOverviewRoutes } from './routes.js';
import { createSettingsOverviewService } from './service.js';

export const settingsOverviewModule: FastifyPluginAsync = async (app) => {
  await app.register(settingsOverviewRoutes, {
    service: createSettingsOverviewService(app.db),
  });
};
