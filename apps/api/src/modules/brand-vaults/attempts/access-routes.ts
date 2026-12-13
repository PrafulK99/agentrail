import { accessReadResponseSchema } from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { ConflictError } from '../../../errors/index.js';
import { organizationAdminContextOf } from '../../../plugins/authentication.js';
import type { GettingInService } from './getting-in-service.js';

export interface AccessRoutesOptions {
  readonly gettingIn: GettingInService;
}

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();

const gettingInStartedResponseSchema = z
  .object({ state: z.literal('still_trying') })
  .strict();

/**
 * Where the workspace stands on getting into its product, and "I've sent
 * the invite" or "Try again". Admin only: only an Admin can store the
 * credential the ask offers. The page is "Access", so the read is `access`.
 */
export const accessRoutes: FastifyPluginAsync<AccessRoutesOptions> = (
  app,
  { gettingIn },
) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/workspaces/:workspaceId/access',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'getAccess',
        summary:
          "Read whether Agentrail could get into the workspace's product",
        params: workspaceParamsSchema,
        response: { 200: accessReadResponseSchema },
      },
    },
    (request) =>
      gettingIn.access(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typed.post(
    '/v1/workspaces/:workspaceId/access/getting-in',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'startGettingIn',
        summary:
          "Ask Agentrail to try getting in again: after an invitation was sent to its address, or after an error on Agentrail's side",
        params: workspaceParamsSchema,
        response: { 202: gettingInStartedResponseSchema },
      },
    },
    async (request, reply) => {
      const outcome = await gettingIn.startGettingIn(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      );
      if (outcome === 'nothing_to_retry')
        throw new ConflictError(
          'Agentrail was neither refused nor stopped by an error on its side, so there is nothing to try again.',
        );
      return reply.code(202).send({ state: 'still_trying' as const });
    },
  );
  return Promise.resolve();
};
