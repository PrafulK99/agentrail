import { z } from 'zod';

import { canonicalUuidSchema } from './auth-tenancy/common.js';

/**
 * A workspace's connections to Slack, Linear and GitHub, one per vendor.
 * Nothing here carries a token: the API keeps
 * them encrypted and no response names one.
 */
export const INTEGRATION_PROVIDERS = ['github', 'linear', 'slack'] as const;
export const integrationProviderSchema = z
  .enum(INTEGRATION_PROVIDERS)
  .meta({ id: 'IntegrationProvider' });
export type IntegrationProvider = z.infer<typeof integrationProviderSchema>;

export const INTEGRATION_CONNECTION_STATUSES = [
  'connected',
  'disconnected',
  'paused',
] as const;
export const integrationConnectionStatusSchema = z
  .enum(INTEGRATION_CONNECTION_STATUSES)
  .meta({ id: 'IntegrationConnectionStatus' });

/** Who ended a connection, in the admin panel's words. */
export const INTEGRATION_ENDED_BY = [
  'admin',
  'vendor',
  'workspace_deleted',
  'organization_deleted',
] as const;
export const integrationEndedBySchema = z
  .enum(INTEGRATION_ENDED_BY)
  .meta({ id: 'IntegrationEndedBy' });

export const integrationConnectionSchema = z
  .object({
    id: canonicalUuidSchema,
    provider: integrationProviderSchema,
    accountName: z.string(),
    status: integrationConnectionStatusSchema,
  })
  .strict()
  .meta({ id: 'IntegrationConnection' });
export type IntegrationConnection = z.infer<typeof integrationConnectionSchema>;

/**
 * One vendor: whether this environment offers it, and the workspace's live
 * connection to it, as a list of zero or one.
 */
export const integrationVendorSchema = z
  .object({
    provider: integrationProviderSchema,
    available: z.boolean(),
    connections: z.array(integrationConnectionSchema),
  })
  .strict()
  .meta({ id: 'IntegrationVendor' });

export const integrationConnectionListSchema = z
  .object({ vendors: z.array(integrationVendorSchema) })
  .strict()
  .meta({ id: 'IntegrationConnectionList' });
export type IntegrationConnectionList = z.infer<
  typeof integrationConnectionListSchema
>;

export const integrationProviderParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    provider: integrationProviderSchema,
  })
  .strict()
  .meta({ id: 'IntegrationProviderParams' });

export const integrationConnectionParamsSchema = z
  .object({
    workspaceId: canonicalUuidSchema,
    connectionId: canonicalUuidSchema,
  })
  .strict()
  .meta({ id: 'IntegrationConnectionParams' });

/**
 * The pages a connect may send the Admin back to after the vendor's callback,
 * in place of where the callback sends them by default. A closed list: the
 * value is signed into the connect state and handed back to the browser, so
 * nothing outside it can be named.
 */
export const INTEGRATION_RETURN_TARGETS = ['/journeys/setup'] as const;
export const integrationReturnToSchema = z
  .enum(INTEGRATION_RETURN_TARGETS)
  .meta({ id: 'IntegrationReturnTo' });
export type IntegrationReturnTo = z.infer<typeof integrationReturnToSchema>;

/** Asking for a connect link; with no `returnTo`, the callback's own default. */
export const integrationConnectLinkRequestSchema = z
  .object({ returnTo: integrationReturnToSchema.optional() })
  .strict()
  .meta({ id: 'IntegrationConnectLinkRequest' });
export type IntegrationConnectLinkRequest = z.infer<
  typeof integrationConnectLinkRequestSchema
>;

/** Where to send the browser to approve Agentrail's app. */
export const integrationConnectLinkSchema = z
  .object({ url: z.url() })
  .strict()
  .meta({ id: 'IntegrationConnectLink' });

/**
 * What the vendor put on the callback address, as the web read it. GitHub
 * adds `installationId` and `setupAction`; `code` is absent when a
 * non-owner's install became a request.
 */
export const integrationCallbackRequestSchema = z
  .object({
    state: z.string().min(1).max(2048),
    code: z.string().min(1).max(512).optional(),
    installationId: z
      .string()
      .regex(/^\d{1,20}$/)
      .optional(),
    setupAction: z.enum(['install', 'request', 'update']).optional(),
  })
  .strict()
  .meta({ id: 'IntegrationCallbackRequest' });
export type IntegrationCallbackRequest = z.infer<
  typeof integrationCallbackRequestSchema
>;

/**
 * `returnTo` is the page the connect link was asked for with, read from the
 * signed state; absent when it named none.
 */
export const integrationCallbackResultSchema = z
  .discriminatedUnion('result', [
    z
      .object({
        result: z.literal('connected'),
        connection: integrationConnectionSchema,
        returnTo: integrationReturnToSchema.optional(),
      })
      .strict(),
    z
      .object({
        result: z.literal('awaiting_owner_approval'),
        provider: integrationProviderSchema,
        returnTo: integrationReturnToSchema.optional(),
      })
      .strict(),
  ])
  .meta({ id: 'IntegrationCallbackResult' });
export type IntegrationCallbackResult = z.infer<
  typeof integrationCallbackResultSchema
>;
