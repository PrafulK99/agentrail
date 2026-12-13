import type {
  AuthSyncOperationPendingResponse,
  AuthSyncOperationResponse,
} from '@agentrail/contracts';

import { ConflictError } from '../../errors/index.js';
import type { AuthSyncOperation } from './operation-lifecycle.js';

export function authSyncOperationResponse(
  operation: AuthSyncOperation,
): AuthSyncOperationResponse {
  return {
    operationId: operation.id,
    action: operation.action,
    resourceType: operation.resourceType,
    resourceId: operation.resourceId,
    status: operation.status,
    errorCode: operation.lastErrorCode,
    createdAt: operation.createdAt.toISOString(),
    updatedAt: operation.updatedAt.toISOString(),
    statusChangedAt: operation.statusChangedAt.toISOString(),
    pollUrl: `/v1/auth-sync-operations/${operation.id}`,
  };
}

export function authSyncOperationPendingResponse(
  operation: AuthSyncOperation,
): AuthSyncOperationPendingResponse {
  if (
    operation.status !== 'pending' &&
    operation.status !== 'in_progress' &&
    operation.status !== 'outcome_unknown'
  ) {
    throw new ConflictError(
      'This change has already finished. Check its result instead.',
    );
  }
  return authSyncOperationResponse(
    operation,
  ) as AuthSyncOperationPendingResponse;
}
