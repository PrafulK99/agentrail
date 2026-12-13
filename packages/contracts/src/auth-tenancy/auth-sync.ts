import { z } from 'zod';

import {
  authSyncActionSchema,
  authSyncResourceSchema,
  authSyncStatusSchema,
  nonterminalAuthSyncStatusSchema,
} from './closed-values.js';
import { canonicalDateTimeSchema, canonicalUuidSchema } from './common.js';

const safeErrorCodeSchema = z.string().min(1).max(120);
const pollUrlSchema = z.string().startsWith('/v1/auth-sync-operations/');

export const authSyncOperationParamsSchema = z
  .object({ operationId: canonicalUuidSchema })
  .strict()
  .meta({ id: 'AuthSyncOperationParams' });

export const authSyncOperationResponseSchema = z
  .object({
    operationId: canonicalUuidSchema,
    action: authSyncActionSchema,
    resourceType: authSyncResourceSchema,
    resourceId: canonicalUuidSchema,
    status: authSyncStatusSchema,
    errorCode: safeErrorCodeSchema.nullable(),
    createdAt: canonicalDateTimeSchema,
    updatedAt: canonicalDateTimeSchema,
    statusChangedAt: canonicalDateTimeSchema,
    pollUrl: pollUrlSchema,
  })
  .strict()
  .meta({ id: 'AuthSyncOperationResponse' });

export const authSyncOperationPendingResponseSchema =
  authSyncOperationResponseSchema
    .extend({ status: nonterminalAuthSyncStatusSchema })
    .meta({ id: 'AuthSyncOperationPendingResponse' });

export type AuthSyncOperationParams = z.infer<
  typeof authSyncOperationParamsSchema
>;
export type AuthSyncOperationResponse = z.infer<
  typeof authSyncOperationResponseSchema
>;
export type AuthSyncOperationPendingResponse = z.infer<
  typeof authSyncOperationPendingResponseSchema
>;
