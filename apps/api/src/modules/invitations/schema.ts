import {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  idempotencyKeySchema,
  invitationAcceptanceRequestSchema,
  invitationAcceptanceResponseSchema,
  invitationCreateRequestSchema,
  invitationParamsSchema,
  invitationResponseSchema,
  organizationInvitationListResponseSchema,
  organizationInvitationParamsSchema,
  organizationParamsSchema,
  paginationQuerySchema,
  pendingInvitationListResponseSchema,
} from '@agentrail/contracts';
import { z } from 'zod';

export const invitationCommandHeadersSchema = z
  .object({ 'idempotency-key': idempotencyKeySchema })
  .passthrough();

export {
  authSyncOperationResponseSchema,
  authSyncOperationPendingResponseSchema,
  invitationAcceptanceRequestSchema,
  invitationAcceptanceResponseSchema,
  invitationCreateRequestSchema,
  invitationParamsSchema,
  invitationResponseSchema,
  organizationInvitationListResponseSchema,
  organizationInvitationParamsSchema,
  organizationParamsSchema,
  paginationQuerySchema,
  pendingInvitationListResponseSchema,
};
