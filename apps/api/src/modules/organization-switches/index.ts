import type { FastifyPluginAsync } from 'fastify';

import { organizationSwitchRoutes } from './routes.js';
import type { OrganizationSwitchService } from './service.js';

interface OrganizationSwitchModuleOptions {
  organizationSwitchService: OrganizationSwitchService;
}

export const organizationSwitchModule: FastifyPluginAsync<
  OrganizationSwitchModuleOptions
> = async (app, options) => {
  await app.register(organizationSwitchRoutes, options);
};

export {
  createOrganizationSwitchService,
  type OrganizationSwitchService,
} from './service.js';
