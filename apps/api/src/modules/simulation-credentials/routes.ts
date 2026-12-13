import { paginationQuerySchema } from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';

import { organizationAdminContextOf } from '../../plugins/authentication.js';
import {
  manualTestCredentialCreateRequestSchema,
  manualTestCredentialDeleteResponseSchema,
  manualTestCredentialListResponseSchema,
  manualTestCredentialParamsSchema,
  manualTestCredentialSchema,
  manualTestCredentialUpdateRequestSchema,
  testCredentialDeletionResponseSchema,
  testCredentialListResponseSchema,
  testCredentialParamsSchema,
  testCredentialPutRequestSchema,
  testCredentialSchema,
  testCredentialWorkspaceParamsSchema,
} from './schema.js';
import type { TestCredentialService } from './service.js';

interface TestCredentialRoutesOptions {
  testCredentialService: TestCredentialService;
}

/**
 * A workspace's test credentials (discovered surfaces and custom API keys),
 * Admin only. HTTP only: bind a schema, call one service function.
 */
export const testCredentialRoutes: FastifyPluginAsync<
  TestCredentialRoutesOptions
> = (app, { testCredentialService }) => {
  const typedApp = app.withTypeProvider<ZodTypeProvider>();

  typedApp.get(
    '/v1/workspaces/:workspaceId/test-credentials',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'listTestCredentials',
        summary: 'List the product surfaces that have a test credential',
        params: testCredentialWorkspaceParamsSchema,
        querystring: paginationQuerySchema,
        response: { 200: testCredentialListResponseSchema },
      },
    },
    (request) =>
      testCredentialService.list(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.query,
      ),
  );

  typedApp.put(
    '/v1/workspaces/:workspaceId/test-credentials/:surfaceEntityId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'putTestCredential',
        summary: "Store or replace a product surface's test credential",
        params: testCredentialParamsSchema,
        body: testCredentialPutRequestSchema,
        response: { 200: testCredentialSchema },
      },
    },
    (request) =>
      testCredentialService.put(
        organizationAdminContextOf(request),
        request.params,
        request.body,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/test-credentials/:surfaceEntityId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteTestCredential',
        summary: "Delete a product surface's test credential",
        params: testCredentialParamsSchema,
        response: { 200: testCredentialDeletionResponseSchema },
      },
    },
    (request) =>
      testCredentialService.delete(
        organizationAdminContextOf(request),
        request.params,
      ),
  );

  typedApp.get(
    '/v1/workspaces/:workspaceId/test-credentials/custom',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'listManualTestCredentials',
        summary: 'List custom API keys configured for this workspace',
        params: testCredentialWorkspaceParamsSchema,
        response: { 200: manualTestCredentialListResponseSchema },
      },
    },
    (request) =>
      testCredentialService.listManual(
        organizationAdminContextOf(request),
        request.params.workspaceId,
      ),
  );

  typedApp.post(
    '/v1/workspaces/:workspaceId/test-credentials/custom',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'createManualTestCredential',
        summary: 'Add a custom API key for runs in this workspace',
        params: testCredentialWorkspaceParamsSchema,
        body: manualTestCredentialCreateRequestSchema,
        response: { 201: manualTestCredentialSchema },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          await testCredentialService.createManual(
            organizationAdminContextOf(request),
            request.params.workspaceId,
            request.body,
          ),
        ),
  );

  typedApp.patch(
    '/v1/workspaces/:workspaceId/test-credentials/custom/:credentialId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'updateManualTestCredential',
        summary: 'Update or rotate a custom API key',
        params: manualTestCredentialParamsSchema,
        body: manualTestCredentialUpdateRequestSchema,
        response: { 200: manualTestCredentialSchema },
      },
    },
    (request) =>
      testCredentialService.updateManual(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.params.credentialId,
        request.body,
      ),
  );

  typedApp.delete(
    '/v1/workspaces/:workspaceId/test-credentials/custom/:credentialId',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteManualTestCredential',
        summary: 'Remove a custom API key',
        params: manualTestCredentialParamsSchema,
        response: { 200: manualTestCredentialDeleteResponseSchema },
      },
    },
    (request) =>
      testCredentialService.deleteManual(
        organizationAdminContextOf(request),
        request.params.workspaceId,
        request.params.credentialId,
      ),
  );

  return Promise.resolve();
};
