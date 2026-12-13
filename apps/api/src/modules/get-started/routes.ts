import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { NotFoundError } from '../../errors/index.js';
import { organizationContextOf } from '../../plugins/authentication.js';
import { getStartedChecklistSchema, getStartedParamsSchema } from './schema.js';
import type { GetStartedService } from './service.js';

interface GetStartedRoutesOptions {
  getStartedService: GetStartedService;
}

export const getStartedRoutes: FastifyPluginAsync<GetStartedRoutesOptions> = (
  app,
  { getStartedService },
) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  // Everybody in the workspace reads it (product doc §3), and so may an
  // agent acting for one: it carries no source's name, key or secret.
  typedApp.get(
    '/v1/workspaces/:workspaceId/get-started',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getGetStartedChecklist',
        summary: "Read the workspace's Get started checklist",
        params: getStartedParamsSchema,
        response: { 200: getStartedChecklistSchema },
      },
    },
    async (request) => {
      const result = await getStartedService.read(
        organizationContextOf(request),
        request.params.workspaceId,
      );
      // The checklist begins where Setup ends, as the onboarding read says.
      if (result.kind === 'absent') {
        throw new NotFoundError(
          'Setup has not been started for this workspace.',
        );
      }
      return result.checklist;
    },
  );

  // Anyone in the workspace may close the sidebar section, and it closes for
  // everyone, as the ready-to-review notice does (owner, 2026-11-17).
  typedApp.post(
    '/v1/workspaces/:workspaceId/get-started/close',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'closeGetStartedChecklist',
        summary: 'Close the Get started section for the workspace',
        params: getStartedParamsSchema,
        response: { 200: getStartedChecklistSchema },
      },
    },
    async (request) => {
      const result = await getStartedService.close(
        organizationContextOf(request),
        request.params.workspaceId,
      );
      if (result.kind === 'absent') {
        throw new NotFoundError(
          'Setup has not been started for this workspace.',
        );
      }
      return result.checklist;
    },
  );

  return Promise.resolve();
};
