import {
  simulationSettingsResponseSchema,
  simulationSettingsUpdateRequestSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import {
  organizationAdminContextOf,
  organizationContextOf,
} from '../../plugins/authentication.js';
import { simulationWorkspaceParamsSchema } from './schema.js';
import type { SimulationSettingsService } from './settings-service.js';

export interface SimulationSettingsRoutesOptions {
  readonly settings: SimulationSettingsService;
}

/**
 * A workspace's simulation settings: any member reads them, an Admin changes
 * them. Open while the workspace is still in Setup, so Setup can set them.
 */
export const simulationSettingsRoutes: FastifyPluginAsync<
  SimulationSettingsRoutesOptions
> = (app, { settings }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/workspaces/:workspaceId/simulations/settings',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getSimulationSettings',
        summary: "Read how the workspace's prompts run on the schedule",
        params: simulationWorkspaceParamsSchema,
        response: { 200: simulationSettingsResponseSchema },
      },
    },
    (request) =>
      settings.get(organizationContextOf(request), request.params.workspaceId),
  );

  typed.patch(
    '/v1/workspaces/:workspaceId/simulations/settings',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateSimulationSettings',
        summary: "Change how the workspace's prompts run on the schedule",
        params: simulationWorkspaceParamsSchema,
        body: simulationSettingsUpdateRequestSchema,
        response: { 200: simulationSettingsResponseSchema },
      },
    },
    (request) =>
      settings.update(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.body,
      ),
  );
  return Promise.resolve();
};
