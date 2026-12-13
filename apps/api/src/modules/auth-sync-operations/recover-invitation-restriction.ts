import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { findInvitationRecoveryContext } from './recovery-repository.js';

export async function recoverInvitationRestriction(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const context = await findInvitationRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  const expectedLocalStatus =
    operation.action === 'invitation_decline' ? 'declined' : 'revoked';
  if (
    !context ||
    !context.externalOrgId ||
    !context.externalAuthId ||
    context.status !== expectedLocalStatus
  ) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  let current = await deps.renewBeforeProviderCall(renewed, ownerToken);
  const exact = (
    await deps.externalAuth.listInvitations({
      externalOrgId: context.externalOrgId,
      email: context.email,
    })
  ).filter(
    (candidate) =>
      candidate.externalAuthId === context.externalAuthId &&
      candidate.externalOrgId === context.externalOrgId &&
      candidate.email.toLowerCase() === context.email.toLowerCase() &&
      candidate.role === context.role &&
      candidate.inviterExternalUserId === context.inviterExternalUserId,
  );
  const [onlyExactMatch] = exact;
  if (exact.length !== 1 || !onlyExactMatch) {
    await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering a declined or revoked invitation failed: WorkOS holds ${String(exact.length)} matching invitations, not one`,
      ),
    };
  }
  // Accepted in WorkOS while we hold it declined or revoked: someone joined
  // by it, which revoking cannot undo, and WorkOS revokes only a pending
  // invitation (dev, 2026-11-20: refused every day as "invalid request",
  // ARGUS-). An expired one can no longer be used, so it is restricted.
  if (onlyExactMatch.status === 'accepted') {
    await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering a declined or revoked invitation failed: WorkOS holds it accepted`,
      ),
    };
  }
  if (onlyExactMatch.status === 'pending') {
    current = await deps.resumeProviderWrite(renewed, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    const revoked = await deps.externalAuth.revokeInvitation(
      context.externalAuthId,
    );
    if (
      revoked.externalAuthId !== context.externalAuthId ||
      revoked.externalOrgId !== context.externalOrgId ||
      revoked.email.toLowerCase() !== context.email.toLowerCase() ||
      revoked.role !== context.role ||
      revoked.status !== 'revoked'
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
  }
  await deps.finalizeOperation(
    current,
    ownerToken,
    `${operation.action}.recovered`,
  );
  return { operationId: operation.id, outcome: 'succeeded' };
}
