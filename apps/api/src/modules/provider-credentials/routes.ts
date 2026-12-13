import { z } from 'zod';
import {
  canonicalUuidSchema,
  internalGatewayProviderCredentialResponseSchema,
  organizationProviderCredentialDeleteResponseSchema,
  organizationProviderCredentialListResponseSchema,
  organizationProviderCredentialParamsSchema,
  organizationProviderCredentialSchema,
  organizationProviderCredentialUpsertRequestSchema,
} from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyPluginAsync } from 'fastify';
import { organizationAdminContextOf } from '../../plugins/authentication.js';
import { requireGatewayStamp } from '../simulations/gateway-authentication.js';
import type { ProviderCredentialService } from './service.js';

const orgParamsSchema = z
  .strictObject({ organizationId: canonicalUuidSchema })
  .meta({ id: 'ProviderCredentialOrgParams' });

const gatewayExecutionParamsSchema = z.strictObject({
  executionId: canonicalUuidSchema,
});

const gatewayProviderQuerySchema = z.strictObject({
  provider: z.string().min(1).max(64),
  credentialId: canonicalUuidSchema,
});

export const providerCredentialRoutes: FastifyPluginAsync<{
  readonly providerCredentialService: ProviderCredentialService;
  readonly runTokenSecret: string;
}> = async (app, { providerCredentialService, runTokenSecret }) => {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/v1/organizations/:organizationId/provider-credentials',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'listOrganizationProviderCredentials',
        summary:
          'List configured BYOK model provider keys for this organization',
        params: orgParamsSchema,
        response: { 200: organizationProviderCredentialListResponseSchema },
      },
    },
    (request) =>
      providerCredentialService.listForOrg(
        organizationAdminContextOf(request),
        request.params.organizationId,
      ),
  );

  typed.put(
    '/v1/organizations/:organizationId/provider-credentials/:provider',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'putOrganizationProviderCredential',
        summary:
          'Configure or replace an organization BYOK model provider key for simulation runs',
        params: organizationProviderCredentialParamsSchema,
        body: organizationProviderCredentialUpsertRequestSchema,
        response: { 200: organizationProviderCredentialSchema },
      },
    },
    (request) =>
      providerCredentialService.upsertForOrg(
        organizationAdminContextOf(request),
        request.params.organizationId,
        request.params.provider,
        request.body,
      ),
  );

  typed.delete(
    '/v1/organizations/:organizationId/provider-credentials/:provider',
    {
      preHandler: app.requireOrganizationAdmin,
      schema: {
        operationId: 'deleteOrganizationProviderCredential',
        summary:
          'Remove an organization BYOK model provider key (reverts to Agentrail keys)',
        params: organizationProviderCredentialParamsSchema,
        response: { 200: organizationProviderCredentialDeleteResponseSchema },
      },
    },
    (request) =>
      providerCredentialService.deleteForOrg(
        organizationAdminContextOf(request),
        request.params.organizationId,
        request.params.provider,
      ),
  );

  // Stamped internal route called exclusively by credential-gateway for frozen BYOK runs.
  await app.register((gateway) => {
    gateway.addHook('onRequest', requireGatewayStamp(runTokenSecret));
    const typedGateway = gateway.withTypeProvider<ZodTypeProvider>();
    typedGateway.get(
      '/internal/simulations/provider-credentials/:executionId',
      {
        schema: {
          hide: true,
          params: gatewayExecutionParamsSchema,
          querystring: gatewayProviderQuerySchema,
          response: { 200: internalGatewayProviderCredentialResponseSchema },
        },
      },
      (request) =>
        providerCredentialService.resolveForGateway(
          request.params.executionId,
          request.query.credentialId,
          request.query.provider,
        ),
    );
    return Promise.resolve();
  });
};
