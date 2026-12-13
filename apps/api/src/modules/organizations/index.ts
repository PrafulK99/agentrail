import type { FastifyPluginAsync } from 'fastify';

import { organizationRoutes } from './routes.js';
import type { OrganizationService } from './service.js';

interface OrganizationModuleOptions {
  organizationService: OrganizationService;
}

export const organizationModule: FastifyPluginAsync<
  OrganizationModuleOptions
> = async (app, options) => {
  await app.register(organizationRoutes, options);
};

export {
  createOrganizationService,
  type CurrentUserOrganizationPage,
  type OrganizationService,
} from './service.js';
