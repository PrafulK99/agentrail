import type { FastifyPluginAsync } from 'fastify';

import { invitationRoutes } from './routes.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import type { InvitationService } from './service.js';

interface InvitationModuleOptions {
  invitationService: InvitationService;
  accountObserver?: AccountObserver;
}

export const invitationModule: FastifyPluginAsync<
  InvitationModuleOptions
> = async (app, options) => {
  await app.register(invitationRoutes, options);
};

export { createInvitationService, type InvitationService } from './service.js';
