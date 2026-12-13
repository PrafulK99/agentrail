import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  idempotencyKeySchema,
  leaveOrganizationResponseSchema,
  membershipParamsSchema,
  membershipRoleUpdateRequestSchema,
  organizationMemberListResponseSchema,
  organizationMembershipMutationResponseSchema,
  organizationParamsSchema,
  paginationQuerySchema,
} from '@agentrail/contracts';
import { z } from 'zod';

export const membershipCommandHeadersSchema = z
  .object({ 'idempotency-key': idempotencyKeySchema })
  .passthrough();

export {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  leaveOrganizationResponseSchema,
  membershipParamsSchema,
  membershipRoleUpdateRequestSchema,
  organizationMemberListResponseSchema,
  organizationMembershipMutationResponseSchema,
  organizationParamsSchema,
  paginationQuerySchema,
};
