import type { FastifyPluginAsync } from 'fastify';

import { integrationWebhookRoutes } from './routes.js';
import type { IntegrationWebhookService } from './service.js';

interface IntegrationWebhookModuleOptions {
  webhookService: IntegrationWebhookService;
  bodyLimitBytes: number;
}

/**
 * The vendors sign the bytes they send, so this plugin takes JSON as a raw
 * buffer; Fastify scopes the parser to this plugin, as the WorkOS receiver's.
 */
export const integrationWebhookModule: FastifyPluginAsync<
  IntegrationWebhookModuleOptions
> = async (app, options) => {
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser(
    /^application\/json(?:;\s*charset=[^;]+)?$/i,
    { parseAs: 'buffer' },
    (_request, body, done) => done(null, body),
  );
  await app.register(integrationWebhookRoutes, options);
};

export {
  createIntegrationWebhookService,
  type IntegrationWebhookService,
} from './service.js';
