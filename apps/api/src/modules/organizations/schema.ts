import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  idempotencyKeySchema,
  currentUserOrganizationListResponseSchema,
  organizationBootstrapResponseSchema,
  organizationCreateRequestSchema,
  organizationParamsSchema,
  organizationRenameRequestSchema,
  organizationResponseSchema,
  paginationQuerySchema,
} from '@agentrail/contracts';
import { z } from 'zod';

export const organizationCreateHeadersSchema = z
  .object({ 'idempotency-key': idempotencyKeySchema })
  .passthrough();

export {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  organizationBootstrapResponseSchema,
  organizationCreateRequestSchema,
  organizationParamsSchema,
  organizationRenameRequestSchema,
  organizationResponseSchema,
  currentUserOrganizationListResponseSchema,
  paginationQuerySchema,
};
