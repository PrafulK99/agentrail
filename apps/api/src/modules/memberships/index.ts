import type { FastifyPluginAsync } from 'fastify';

import { membershipRoutes } from './routes.js';
import type { MembershipService } from './service.js';

interface MembershipModuleOptions {
  membershipService: MembershipService;
}

export const membershipModule: FastifyPluginAsync<
  MembershipModuleOptions
> = async (app, options) => {
  await app.register(membershipRoutes, options);
};

export { createMembershipService, type MembershipService } from './service.js';
