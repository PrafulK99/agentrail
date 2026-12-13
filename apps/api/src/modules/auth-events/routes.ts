import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import { ValidationError } from '../../errors/index.js';

import {
  emptyWebhookResponseSchema,
  externalAuthWebhookHeadersSchema,
  WORKOS_WEBHOOK_PATH,
} from './schema.js';
import type { AuthEventService } from './service.js';

interface AuthEventRoutesOptions {
  authEventService: AuthEventService;
  bodyLimitBytes: number;
}

export const authEventRoutes: FastifyPluginAsync<AuthEventRoutesOptions> = (
  app,
  { authEventService, bodyLimitBytes },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  typedApp.post(
    WORKOS_WEBHOOK_PATH,
    {
      bodyLimit: bodyLimitBytes,
      schema: {
        headers: externalAuthWebhookHeadersSchema,
        response: { 200: emptyWebhookResponseSchema },
      },
    },
    async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) {
        throw new ValidationError(
          'The webhook body could not be read. Send it again as raw bytes.',
        );
      }
      await authEventService.receiveWebhook({
        payload: request.body,
        signature: request.headers['workos-signature'],
      });
      return reply.code(200).send();
    },
  );
  return Promise.resolve();
};
