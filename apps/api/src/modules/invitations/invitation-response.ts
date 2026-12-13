import { createHash } from 'node:crypto';

import type {
  AuthSyncOperationResponse,
  AuthSyncOperationPendingResponse,
  InvitationResponse,
  InvitationSummary,
} from '@agentrail/contracts';

import type { AuthSyncOperation } from '../auth-sync-operations/operation-lifecycle.js';
import {
  authSyncOperationPendingResponse,
  authSyncOperationResponse,
} from '../auth-sync-operations/operation-response.js';
import {
  ApplicationError,
  ConflictError,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
} from '../../errors/index.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type { findInvitationById } from './repository.js';

const TERMINAL_EXTERNAL_AUTH_KINDS = [
  'invalid_request',
  'authentication_or_configuration',
] as const;

export const INVITATION_RESOURCE = 'invitation';

export const INVITATION_NOT_FOUND_MESSAGE =
  'This invitation does not exist or you do not have access to it.';
export const INVITATION_CHANGED_MESSAGE =
  'This invitation changed while you were working. Reload it and try again.';
export const INVITATION_NOT_ACCEPTABLE_MESSAGE =
  'This invitation can no longer be accepted. Ask an Admin to send a new invitation.';
export const INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE =
  'An earlier try at this invitation did not finish. Reload the page to check the invitation, then try again.';

export type InvitationRow = NonNullable<
  Awaited<ReturnType<typeof findInvitationById>>
>;

export class InvitationAccountMismatchError extends ApplicationError {
  readonly code = 'INVITATION_ACCOUNT_MISMATCH';
  readonly statusCode = 403;

  constructor() {
    super(
      'This invitation was sent to a different account. Sign out, then sign in with the invited account.',
    );
  }
}

export function hashInvitationRequest(value: unknown): Buffer {
  return createHash('sha256').update(JSON.stringify(value)).digest();
}

export function isTerminalExternalAuthError(
  error: ExternalAuthAdapterError,
): boolean {
  return TERMINAL_EXTERNAL_AUTH_KINDS.includes(
    error.kind as (typeof TERMINAL_EXTERNAL_AUTH_KINDS)[number],
  );
}

export function translateAcceptanceLookupFailure(error: unknown): never {
  if (!(error instanceof ExternalAuthAdapterError)) throw error;
  if (
    error.kind === 'not_found' ||
    error.kind === 'invalid_request' ||
    error.kind === 'conflict_or_invalid_state'
  ) {
    throw new ConflictError(INVITATION_NOT_ACCEPTABLE_MESSAGE);
  }
  if (
    error.kind === 'authentication_or_configuration' ||
    error.kind === 'contract_mismatch'
  ) {
    throw new TerminalThirdPartyError(
      'This invitation could not be checked. Try again, or contact support if it keeps happening.',
      { cause: error },
    );
  }
  throw new RetryableThirdPartyError(
    'This invitation cannot be checked right now. Try again in a moment.',
    { cause: error },
  );
}

export function pendingInvitationOperation(
  operation: AuthSyncOperation,
): AuthSyncOperationPendingResponse {
  return authSyncOperationPendingResponse(operation);
}

export function redactedInvitationOperation(
  operation: AuthSyncOperation,
): AuthSyncOperationResponse {
  return authSyncOperationResponse(operation);
}

export function invitationSummary(row: InvitationRow): InvitationSummary {
  if (
    row.status === 'issuing' ||
    row.status === 'failed' ||
    row.expires_at === null
  ) {
    throw new ConflictError(
      'This invitation is still being sent, or sending it failed. Reload the page to check it.',
    );
  }
  return {
    id: row.id,
    orgId: row.org_id,
    email: row.email,
    role: row.role,
    status: row.status,
    expiresAt: row.expires_at.toISOString(),
  };
}

export function invitationResponse(
  row: InvitationRow,
  operation: AuthSyncOperation,
  notificationDelivery?: 'delivered' | 'suppressed',
): InvitationResponse {
  return {
    invitation: invitationSummary(row),
    authSync:
      operation.status === 'succeeded'
        ? 'converged'
        : operation.status === 'failed'
          ? 'failed'
          : 'pending',
    operationId: operation.id,
    ...(notificationDelivery ? { notificationDelivery } : {}),
  };
}
