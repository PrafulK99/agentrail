import { executionQuotaSchema } from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import type { ExecutionQuotaPort } from '../../ports/execution-quota.js';

export const executionQuotaRoutes: FastifyPluginAsync<{
  readonly quota: ExecutionQuotaPort;
  readonly now?: () => Date;
}> = (app, { quota, now = () => new Date() }) => {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/v1/execution-quota',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getExecutionQuota',
        summary: 'Read the active organization’s monthly execution quota',
        response: { 200: executionQuotaSchema },
      },
    },
    (request) =>
      quota.read(app.db, organizationContextOf(request).orgId, now()),
  );
  return Promise.resolve();
};
