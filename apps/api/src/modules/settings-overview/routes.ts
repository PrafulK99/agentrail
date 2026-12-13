import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import {
  settingsOverviewResponseSchema,
  workspaceParamsSchema,
} from './schema.js';
import type { SettingsOverviewService } from './service.js';

export const settingsOverviewRoutes: FastifyPluginAsync<{
  service: SettingsOverviewService;
}> = (app, { service }) => {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/v1/workspaces/:workspaceId/settings-overview',
    {
      preHandler: [app.requireOrganizationAdmin, app.requireHumanSession],
      schema: {
        operationId: 'getSettingsOverview',
        summary:
          'Read setup counts for Settings Overview and the workspace banners',
        params: workspaceParamsSchema,
        response: { 200: settingsOverviewResponseSchema },
      },
    },
    (request) =>
      service.read(organizationContextOf(request), request.params.workspaceId),
  );
  return Promise.resolve();
};
