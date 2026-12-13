import type { FastifyPluginAsync } from 'fastify';

import {
  connectRoutes,
  signInServerRoutes,
  type SignInServerRoutesOptions,
} from './routes.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import type { ConnectService } from './service.js';

/**
 * Agentrail's own sign-in for MCP hosts and the CLI: the sign-in server on the MCP
 * host, and the approval page's routes on the API host. Each is its own
 * encapsulated plugin, so the sign-in server's body handling stays its own.
 */
export const connectedAppAuthModule: FastifyPluginAsync<
  SignInServerRoutesOptions & {
    readonly service: ConnectService;
    readonly accountObserver?: AccountObserver;
  }
> = async (app, options) => {
  await app.register(signInServerRoutes, options);
  await app.register(connectRoutes, {
    service: options.service,
    ...(options.accountObserver
      ? { accountObserver: options.accountObserver }
      : {}),
  });
};

export {
  createConnectService,
  createOrganizationSwitchPolicy,
  type ConnectService,
} from './service.js';
export { createRecordStore } from './record-store.js';
export { ticketKeyOf } from './ticket.js';
export {
  createSignInCleanupService,
  type SignInCleanupService,
} from './cleanup-service.js';
