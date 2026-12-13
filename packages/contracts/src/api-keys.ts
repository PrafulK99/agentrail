import { z } from 'zod';

import {
  canonicalDateTimeSchema,
  canonicalUuidSchema,
} from './auth-tenancy/common.js';

/**
 * Permissions that can be granted to a workspace API key for the Agentrail
 * customer API. Each permission scopes read or write access to one resource
 * area within the key's workspace.
 */
export const API_KEY_PERMISSIONS = [
  'workflows:read',
  'workflows:write',
  'scenarios:read',
  'scenarios:write',
  'executions:read',
  'executions:write',
] as const;

export const apiKeyPermissionSchema = z.enum(API_KEY_PERMISSIONS);

export type ApiKeyPermission = z.infer<typeof apiKeyPermissionSchema>;

export const apiKeyWorkspaceParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
  })
  .meta({ id: 'ApiKeyWorkspaceParams' });

export const apiKeyParamsSchema = z
  .strictObject({
    workspaceId: canonicalUuidSchema,
    apiKeyId: canonicalUuidSchema,
  })
  .meta({ id: 'ApiKeyParams' });

/**
 * Request body for creating a workspace API key. Duplicate permissions are
 * collapsed while preserving order.
 */
export const apiKeyCreateRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    permissions: z
      .array(apiKeyPermissionSchema)
      .min(1)
      .overwrite((ids) => [...new Set(ids)]),
    expiresAt: canonicalDateTimeSchema.nullable().optional(),
  })
  .meta({ id: 'ApiKeyCreateRequest' });

/** Metadata for one workspace API key; never includes the full secret. */
export const apiKeySummarySchema = z
  .strictObject({
    id: canonicalUuidSchema,
    name: z.string(),
    keyPrefix: z.string(),
    permissions: z.array(apiKeyPermissionSchema),
    createdAt: canonicalDateTimeSchema,
    expiresAt: canonicalDateTimeSchema.nullable(),
    lastUsedAt: canonicalDateTimeSchema.nullable(),
    revokedAt: canonicalDateTimeSchema.nullable(),
  })
  .meta({ id: 'ApiKeySummary' });

/** Returned once when an API key is created, including the plaintext secret. */
export const apiKeyCreatedResponseSchema = apiKeySummarySchema
  .extend({
    secret: z.string().min(1),
  })
  .meta({ id: 'ApiKeyCreatedResponse' });

export const apiKeyListResponseSchema = z
  .strictObject({
    items: z.array(apiKeySummarySchema),
  })
  .meta({ id: 'ApiKeyListResponse' });

export const apiKeyRevokeResponseSchema = z
  .strictObject({
    revokedApiKeyId: canonicalUuidSchema,
  })
  .meta({ id: 'ApiKeyRevokeResponse' });

export type ApiKeyWorkspaceParams = z.infer<typeof apiKeyWorkspaceParamsSchema>;
export type ApiKeyParams = z.infer<typeof apiKeyParamsSchema>;
export type ApiKeyCreateRequest = z.infer<typeof apiKeyCreateRequestSchema>;
export type ApiKeySummary = z.infer<typeof apiKeySummarySchema>;
export type ApiKeyCreatedResponse = z.infer<typeof apiKeyCreatedResponseSchema>;
export type ApiKeyListResponse = z.infer<typeof apiKeyListResponseSchema>;
export type ApiKeyRevokeResponse = z.infer<typeof apiKeyRevokeResponseSchema>;
