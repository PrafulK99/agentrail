import { createHash } from 'node:crypto';

import type {
  AuthSyncOperationResponse,
  AuthSyncOperationPendingResponse,
  OrganizationMemberSummary,
  OrganizationMembershipMutationResponse,
} from '@agentrail/contracts';

import type { AuthSyncOperation } from '../auth-sync-operations/operation-lifecycle.js';
import {
  authSyncOperationPendingResponse,
  authSyncOperationResponse,
} from '../auth-sync-operations/operation-response.js';
import { ApplicationError, recordNotFound } from '../../errors/index.js';
import { findMemberResponse } from './repository.js';
import type { MembershipWorkflowContext } from './service-types.js';

export const MEMBERSHIP_RESOURCE = 'membership';

type MemberRow = Pick<
  NonNullable<Awaited<ReturnType<typeof findMemberResponse>>>,
  | 'id'
  | 'org_id'
  | 'user_id'
  | 'email'
  | 'role'
  | 'status'
  | 'created_at'
  | 'updated_at'
>;

export const MEMBER_CHANGED_MESSAGE =
  'This member changed while you were working. Reload the page and try again.';

export class LastAdminRequiredError extends ApplicationError {
  readonly code = 'LAST_ADMIN_REQUIRED';
  readonly statusCode = 409;

  constructor() {
    super(
      'The organization needs at least one Admin. Make another member an Admin first.',
    );
  }
}

export function hashMembershipRequest(value: unknown): Buffer {
  return createHash('sha256').update(JSON.stringify(value)).digest();
}

export function membershipSummary(row: MemberRow): OrganizationMemberSummary {
  return {
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id,
    email: row.email,
    role: row.role,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export function pendingMembershipOperation(
  operation: AuthSyncOperation,
): AuthSyncOperationPendingResponse {
  return authSyncOperationPendingResponse(operation);
}

export function redactedMembershipOperation(
  operation: AuthSyncOperation,
): AuthSyncOperationResponse {
  return authSyncOperationResponse(operation);
}

export async function membershipMutationResponse(
  context: MembershipWorkflowContext,
  membershipId: string,
  operation: AuthSyncOperation,
): Promise<OrganizationMembershipMutationResponse> {
  const row = await findMemberResponse(context.database, membershipId);
  if (!row) throw recordNotFound('member');
  return {
    membership: membershipSummary(row),
    authSync:
      operation.status === 'succeeded'
        ? 'converged'
        : operation.status === 'failed'
          ? 'failed'
          : 'pending',
    operationId: operation.id,
  };
}
