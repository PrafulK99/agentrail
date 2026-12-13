import type { FastifyPluginAsync } from 'fastify';

import { localAuthRoutes } from './routes.js';
import type { LocalAuthService } from './service.js';

interface LocalAuthModuleOptions {
  service: LocalAuthService;
}

/** Core's own sign-in: registered only where the directory is Core's own. */
export const localAuthModule: FastifyPluginAsync<
  LocalAuthModuleOptions
> = async (app, options) => {
  await app.register(localAuthRoutes, options);
};

export { createLocalAuthService, type LocalAuthService } from './service.js';
export { createLocalIdentityDirectory } from './identity-directory.js';
export { createSessionTokenVerifier } from './session-tokens.js';
export { deriveLocalAuthKeys } from './keys.js';
