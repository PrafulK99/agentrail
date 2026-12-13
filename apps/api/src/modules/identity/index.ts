import type { FastifyPluginAsync } from 'fastify';

import { identityRoutes } from './routes.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import type { IdentityService } from './service.js';

interface IdentityModuleOptions {
  identityService: IdentityService;
  accountObserver?: AccountObserver;
}

export const identityModule: FastifyPluginAsync<IdentityModuleOptions> = async (
  app,
  options,
) => {
  await app.register(identityRoutes, options);
};

export { createIdentityService, type IdentityService } from './service.js';
