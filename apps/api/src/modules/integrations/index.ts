import type { FastifyPluginAsync } from 'fastify';

import { integrationRoutes } from './routes.js';
import type { IntegrationService } from './service.js';

interface IntegrationModuleOptions {
  integrationService: IntegrationService;
}

export const integrationModule: FastifyPluginAsync<
  IntegrationModuleOptions
> = async (app, options) => {
  await app.register(integrationRoutes, options);
};

export {
  ConnectionResearchNotRequestedError,
  createIntegrationService,
  type IntegrationService,
} from './service.js';
export { findWorkspaceGithubInstallation } from './github-installation.js';
export {
  DELETION_PAGE_SIZE,
  createIntegrationSystemService,
  type IntegrationSystemService,
} from './vendor-change-service.js';
export {
  CONNECTION_COMPLETED,
  CONNECTION_END_REQUESTED,
  GITHUB_PR_STATE,
  githubPrStateDataSchema,
  type GithubPrStateData,
  RELEASE_PUBLISHED,
  connectionResearchDataSchema,
  type ConnectionResearchData,
  connectionEndRequestedDataSchema,
  ORGANIZATION_DELETED,
  VENDOR_CHANGE_RECEIVED,
  WORKSPACE_DELETED,
  organizationDeletedDataSchema,
  vendorChangeDataSchema,
  workspaceDeletedDataSchema,
  type ConnectionEndReason,
  type IntegrationEventPublisher,
} from './integration-events.js';
export {
  createIntegrationWebhookService,
  integrationWebhookModule,
} from './webhooks/index.js';
