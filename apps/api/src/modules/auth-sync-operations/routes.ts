import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';

import {
  authSyncOperationParamsSchema,
  authSyncOperationResponseSchema,
} from './schema.js';
import type { AuthSyncOperationPollingService } from './service.js';
import { principalOf } from '../../plugins/authentication.js';

interface AuthSyncOperationRoutesOptions {
  authSyncOperationService: AuthSyncOperationPollingService;
}

export const authSyncOperationRoutes: FastifyPluginAsync<
  AuthSyncOperationRoutesOptions
> = (app, { authSyncOperationService }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  typedApp.get(
    '/v1/auth-sync-operations/:operationId',
    {
      preHandler: app.requireAuthToken,
      schema: {
        operationId: 'getAuthSyncOperation',
        summary: 'Read an organization, membership or invitation operation',
        params: authSyncOperationParamsSchema,
        response: { 200: authSyncOperationResponseSchema },
      },
    },
    async (request) =>
      authSyncOperationService.get(
        principalOf(request),
        request.params.operationId,
      ),
  );
  return Promise.resolve();
};
