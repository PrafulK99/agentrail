import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationContextOf } from '../../plugins/authentication.js';
import type { PrCheckReadService } from './read-service.js';
import {
  prCheckDetailSchema,
  prCheckFileDraftSchema,
  prCheckFileQuerySchema,
  prCheckListQuerySchema,
  prCheckListResponseSchema,
  prCheckParamsSchema,
  workspaceParamsSchema,
} from './schema.js';

export const prCheckRoutes: FastifyPluginAsync<{
  service: PrCheckReadService;
}> = (app, { service }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  typed.get(
    '/v1/workspaces/:workspaceId/pr-checks',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'listPrChecks',
        summary: 'List PR checks',
        params: workspaceParamsSchema,
        querystring: prCheckListQuerySchema,
        response: { 200: prCheckListResponseSchema },
      },
    },
    (request) =>
      service.list(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );
  // The drafted check file: the page's copy button
  // and the agent tool read it.
  typed.get(
    '/v1/workspaces/:workspaceId/pr-checks/check-file',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getPrCheckFileDraft',
        summary: 'Draft the check file for a repository',
        params: workspaceParamsSchema,
        querystring: prCheckFileQuerySchema,
        response: { 200: prCheckFileDraftSchema },
      },
    },
    (request) =>
      service.draft(
        organizationContextOf(request),
        request.params.workspaceId,
        request.query.repository,
      ),
  );
  typed.get(
    '/v1/workspaces/:workspaceId/pr-checks/:checkId',
    {
      preHandler: app.requireOrganizationMember,
      schema: {
        operationId: 'getPrCheck',
        summary: 'Read a PR check',
        params: prCheckParamsSchema,
        response: { 200: prCheckDetailSchema },
      },
    },
    (request) =>
      service.get(
        organizationContextOf(request),
        request.params.workspaceId,
        request.params.checkId,
      ),
  );
  return Promise.resolve();
};
