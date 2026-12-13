import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { ValidationError } from '../../../errors/index.js';
import type { IntegrationWebhookService } from './service.js';

interface IntegrationWebhookRoutesOptions {
  webhookService: IntegrationWebhookService;
  bodyLimitBytes: number;
}

const webhookAnswerSchema = z
  .object({ challenge: z.string().optional() })
  .strict();

/**
 * `POST /webhooks/github | slack | linear`. Outside `/v1/`, so the public API
 * description leaves them out, as it leaves out `/webhooks/workos`.
 */
export const integrationWebhookRoutes: FastifyPluginAsync<
  IntegrationWebhookRoutesOptions
> = (app, { webhookService, bodyLimitBytes }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  for (const provider of ['github', 'slack', 'linear'] as const) {
    typedApp.post(
      `/webhooks/${provider}`,
      {
        bodyLimit: bodyLimitBytes,
        schema: { response: { 200: webhookAnswerSchema } },
      },
      async (request) => {
        if (!Buffer.isBuffer(request.body)) {
          throw new ValidationError(
            'The webhook body could not be read. Send it again as raw bytes.',
          );
        }
        return webhookService.receive(provider, {
          body: request.body,
          headers: request.headers,
        });
      },
    );
  }
  return Promise.resolve();
};
