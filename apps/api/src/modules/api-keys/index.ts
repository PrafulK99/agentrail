import type { FastifyPluginAsync } from 'fastify';

import { apiKeyRoutes } from './routes.js';
import type { AccountObserver } from '../../ports/account-observer.js';
import type { ApiKeyService } from './service.js';

interface ApiKeyModuleOptions {
  apiKeyService: ApiKeyService;
  accountObserver?: AccountObserver;
}

export const apiKeyModule: FastifyPluginAsync<ApiKeyModuleOptions> = async (
  app,
  options,
) => {
  await app.register(apiKeyRoutes, options);
};

export {
  ApiKeyLastUsedWriteError,
  createApiKeyService,
  type ApiKeyService,
} from './service.js';
