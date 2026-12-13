import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
  invitationMatches,
  permitsFirstProviderWrite,
  retryDelayMs,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  InvitationRecoveryContext,
  RecoveredInvitationEmail,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { classifyExternalAuthMutationError } from './provider-error-policy.js';
import { scheduleExternalAuthRecovery } from './retry-policy.js';
import { findInvitationRecoveryContext } from './recovery-repository.js';
import { INVITATION_VALIDITY_DAYS } from '../invitations/expiry-policy.js';
/**
 * The email for the recipient of an invitation recovery made pending, which
 * the recovery function sends after this operation's step.
 */
function invitationEmailOf(
  context: InvitationRecoveryContext,
  invitation: { acceptanceUrl: string },
): RecoveredInvitationEmail {
  return {
    orgId: context.orgId,
    invitationId: context.invitationId,
    recipientEmail: context.email,
    acceptanceUrl: invitation.acceptanceUrl,
  };
}

export async function recoverInvitationIssue(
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
  if (!context || !context.externalOrgId) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_MISSING');
    return { operationId: operation.id, outcome: 'failed' };
  }
  if (context.organizationStatus !== 'active') {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  const listed = await deps.renewBeforeProviderCall(renewed, ownerToken);
  const candidates = (
    await deps.externalAuth.listInvitations({
      externalOrgId: context.externalOrgId,
      email: context.email,
    })
  ).filter((candidate) => invitationMatches(candidate, context));

  const [onlyCandidate] = candidates;
  if (candidates.length === 1 && onlyCandidate) {
    if (!deps.invitationNotifier) {
      await deps.finalizeInvitation(listed, ownerToken, context, onlyCandidate);
      return { operationId: operation.id, outcome: 'succeeded' };
    }
    // The earlier attempt reached WorkOS but never finished, so nobody was
    // emailed. A list leaves out the link that accepts the invitation: it is
    // read before finalizing, where a failed read is retried like any other.
    const ready = await deps.renewBeforeProviderCall(listed, ownerToken);
    const linked = await deps.externalAuth.getInvitation(
      onlyCandidate.externalAuthId,
    );
    await deps.finalizeInvitation(ready, ownerToken, context, onlyCandidate);
    return {
      operationId: operation.id,
      outcome: 'succeeded',
      invitationEmail: invitationEmailOf(context, linked),
    };
  }
  if (candidates.length > 1 || !permitsFirstProviderWrite(listed)) {
    await deps.reschedule(listed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        candidates.length > 1
          ? `Recovering an invitation failed: WorkOS holds ${String(candidates.length)} matching invitations, not one`
          : 'Recovering an invitation failed: WorkOS holds no matching invitation, and an earlier attempt may already have reached WorkOS',
      ),
    };
  }

  let started = await deps.beginProviderWrite(listed, ownerToken, at);
  try {
    started = await deps.renewBeforeProviderCall(started, ownerToken);
    const created = await deps.externalAuth.createInvitation({
      externalOrgId: context.externalOrgId,
      email: context.email,
      role: context.role,
      inviterExternalUserId: context.inviterExternalUserId,
      expiresInDays: INVITATION_VALIDITY_DAYS,
    });
    if (!invitationMatches(created, context)) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    await deps.finalizeInvitation(started, ownerToken, context, created);
    return {
      operationId: operation.id,
      outcome: 'succeeded',
      ...(deps.invitationNotifier
        ? { invitationEmail: invitationEmailOf(context, created) }
        : {}),
    };
  } catch (error) {
    if (error instanceof ExternalAuthAdapterError) {
      const disposition = classifyExternalAuthMutationError(error, {
        retryAfterMs: retryDelayMs(started, deps.jitter),
      });
      // A recovery-side contract mismatch is evidence drift after its
      // action-specific read, not a command-adapter ambiguity. Preserve the
      // existing fenced terminal transition instead of retrying a write.
      if (
        disposition.type === 'terminal' ||
        error.kind === 'contract_mismatch'
      ) {
        await deps.fail(started, ownerToken, disposition.errorCode);
        return { operationId: operation.id, outcome: 'failed' };
      }
      const retryAt = deps.now();
      await scheduleExternalAuthRecovery({
        database: deps.database,
        operations: deps.operations,
        operation: started,
        leaseToken: ownerToken,
        disposition,
        now: retryAt,
      });
      return { operationId: operation.id, outcome: 'rescheduled' };
    }
    throw error;
  }
}
