import type { FastifyPluginAsync } from 'fastify';
import { providerCredentialRoutes } from './routes.js';
import type { ProviderCredentialService } from './service.js';

export const providerCredentialModule: FastifyPluginAsync<{
  readonly providerCredentialService: ProviderCredentialService;
  readonly runTokenSecret: string;
}> = async (app, options) => {
  await app.register(providerCredentialRoutes, options);
};

export {
  createProviderCredentialService,
  type ProviderCredentialService,
} from './service.js';
export { findLiveOrganizationProviderCredentialsByProviders } from './repository.js';
