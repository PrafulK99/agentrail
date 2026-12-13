import type { FastifyPluginAsync } from 'fastify';

import { authSyncOperationRoutes } from './routes.js';
import type { AuthSyncOperationPollingService } from './service.js';

interface AuthSyncOperationModuleOptions {
  authSyncOperationService: AuthSyncOperationPollingService;
}

export const authSyncOperationModule: FastifyPluginAsync<
  AuthSyncOperationModuleOptions
> = async (app, options) => {
  await app.register(authSyncOperationRoutes, options);
};

export {
  createAuthSyncOperationPollingService,
  type AuthSyncOperationPollingService,
} from './service.js';
export {
  ORGANIZATION_RUNS_STOPPED,
  stopOrganizationRuns,
  type ActiveBrandVaultResearchRun,
  type BrandVaultRunCanceller,
  type StopOrganizationRunsResult,
} from './stop-organization-runs.js';
