import { AuthSyncLeaseLostError } from './operation-lifecycle.js';
import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
  permitsFirstProviderWrite,
  recoveryAttribution,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type {
  CreatedExternalAuthInvitation,
  ExternalAuthInvitation,
} from '../../ports/external-auth.js';
import { findInvitationResendRecoveryContext } from './recovery-repository.js';
import {
  INVITATION_EVIDENCE_MATCH_WINDOW_MS,
  INVITATION_VALIDITY_DAYS,
  externalExpiryMatchesPolicy,
  invitationExpiryFor,
} from '../invitations/expiry-policy.js';
import {
  finalizeInvitationPending,
  lockActiveOrganization,
} from '../invitations/repository.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';

/**
 * The link the email for a recovered resend carries, read before finalizing.
 * The earlier attempt never finished, so nobody was emailed. A list leaves out
 * the link that accepts the new invitation, so it is read by its ID unless
 * recovery created it; a failed read is retried like any other. Null where
 * WorkOS emails invitations itself.
 */
async function recoveredAcceptanceUrl(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
  created: CreatedExternalAuthInvitation | undefined,
  successor: ExternalAuthInvitation,
): Promise<string | null> {
  if (!deps.invitationNotifier) return null;
  if (created) return created.acceptanceUrl;
  await deps.renewBeforeProviderCall(operation, ownerToken);
  const linked = await deps.externalAuth.getInvitation(
    successor.externalAuthId,
  );
  return linked.acceptanceUrl;
}

export async function recoverInvitationResend(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const context = await findInvitationResendRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  if (
    !context ||
    !context.externalOrgId ||
    context.organizationStatus !== 'active' ||
    !context.predecessorExternalAuthId ||
    context.predecessorStatus !== 'revoked' ||
    context.successorStatus !== 'issuing'
  ) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  const role = context.role;
  let current = await deps.renewBeforeProviderCall(renewed, ownerToken);
  const listed = await deps.externalAuth.listInvitations({
    externalOrgId: context.externalOrgId,
    email: context.email,
  });
  const predecessor = listed.filter(
    (candidate) =>
      candidate.externalAuthId === context.predecessorExternalAuthId &&
      candidate.externalOrgId === context.externalOrgId &&
      candidate.email.toLowerCase() === context.email.toLowerCase() &&
      candidate.role === role,
  );
  const [onlyPredecessor] = predecessor;
  if (predecessor.length !== 1 || !onlyPredecessor) {
    await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering an invitation resend failed: WorkOS holds ${String(predecessor.length)} matching earlier invitations, not one`,
      ),
    };
  }
  if (onlyPredecessor.status !== 'revoked') {
    current = await deps.resumeProviderWrite(renewed, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    const revoked = await deps.externalAuth.revokeInvitation(
      context.predecessorExternalAuthId,
    );
    if (
      revoked.externalAuthId !== context.predecessorExternalAuthId ||
      revoked.status !== 'revoked'
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
  }
  let successors = listed.filter(
    (candidate) =>
      candidate.externalAuthId !== context.predecessorExternalAuthId &&
      candidate.externalOrgId === context.externalOrgId &&
      candidate.email.toLowerCase() === context.email.toLowerCase() &&
      candidate.role === role &&
      candidate.inviterExternalUserId === context.inviterExternalUserId &&
      candidate.status === 'pending' &&
      candidate.issuedAt.getTime() >=
        context.successorCreatedAt.getTime() -
          INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
      candidate.issuedAt.getTime() <=
        context.successorCreatedAt.getTime() +
          INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
      externalExpiryMatchesPolicy(candidate.issuedAt, candidate.expiresAt),
  );
  const firstAttemptIsSafe = permitsFirstProviderWrite(renewed);
  let created: CreatedExternalAuthInvitation | undefined;
  if (successors.length === 0 && firstAttemptIsSafe) {
    current = await deps.beginProviderWrite(current, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    created = await deps.externalAuth.createInvitation({
      externalOrgId: context.externalOrgId,
      email: context.email,
      role,
      inviterExternalUserId: context.inviterExternalUserId,
      expiresInDays: INVITATION_VALIDITY_DAYS,
    });
    if (
      created.externalOrgId !== context.externalOrgId ||
      created.email.toLowerCase() !== context.email.toLowerCase() ||
      created.role !== role ||
      created.status !== 'pending' ||
      created.inviterExternalUserId !== context.inviterExternalUserId ||
      !externalExpiryMatchesPolicy(created.issuedAt, created.expiresAt)
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    successors = [created];
  }
  const [successor] = successors;
  if (successors.length !== 1 || !successor) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    if (successors.length === 0) {
      return { operationId: operation.id, outcome: 'rescheduled' };
    }
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering an invitation resend failed: WorkOS holds ${String(successors.length)} matching new invitations, not one`,
      ),
    };
  }
  const acceptanceUrl = await recoveredAcceptanceUrl(
    deps,
    current,
    ownerToken,
    created,
    successor,
  );
  await deps.database.transaction().execute(async (tx) => {
    const organization = await lockActiveOrganization(tx, context.orgId);
    if (!organization) throw new AuthSyncLeaseLostError();
    const finalized = await finalizeInvitationPending(tx, {
      invitationId: context.successorId,
      externalAuthId: successor.externalAuthId,
      expiresAt: invitationExpiryFor(successor.issuedAt),
      issuedAt: successor.issuedAt,
      role,
      lifecycle: buildStatusChange({
        status: 'pending',
        changedBy: null,
        now: successor.issuedAt,
      }),
    });
    if (!finalized) throw new AuthSyncLeaseLostError();
    await deps.operations.markSucceeded(tx, {
      operationId: current.id,
      leaseToken: ownerToken,
      changedBy: null,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: context.orgId,
      attribution: recoveryAttribution(operation),
      action: 'invitation.resend_recovered',
      resourceType: 'invitation',
      resourceId: context.successorId,
      metadata: { predecessorId: context.predecessorId },
      correlationId: operation.id,
    });
  });
  return {
    operationId: operation.id,
    outcome: 'succeeded',
    ...(acceptanceUrl
      ? {
          invitationEmail: {
            orgId: context.orgId,
            invitationId: context.successorId,
            recipientEmail: context.email,
            acceptanceUrl,
          },
        }
      : {}),
  };
}
