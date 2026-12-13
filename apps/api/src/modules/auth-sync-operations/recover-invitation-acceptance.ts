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
import {
  findInvitationRecoveryContext,
  findUserRecoveryContext,
} from './recovery-repository.js';
import {
  lockActiveOrganization,
  lockActiveUser,
  lockInvitation,
  lockMembershipByUser,
  transitionInvitation,
  upsertAcceptedMembership,
} from '../invitations/repository.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';

export async function recoverInvitationAcceptance(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const userId = operation.attribution.authorityUserId;
  if (userId === null) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  const [context, user] = await Promise.all([
    findInvitationRecoveryContext(deps.database, operation.resourceId),
    findUserRecoveryContext(deps.database, userId),
  ]);
  if (
    !context ||
    !context.externalOrgId ||
    !context.externalAuthId ||
    context.status !== 'pending' ||
    !user ||
    user.status !== 'active'
  ) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  const role = context.role;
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
      candidate.role === role,
  );
  const [onlyExactMatch] = exact;
  if (exact.length !== 1 || !onlyExactMatch) {
    await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering an invitation acceptance failed: WorkOS holds ${String(exact.length)} matching invitations, not one`,
      ),
    };
  }
  let externalInvitation = onlyExactMatch;
  if (externalInvitation.status !== 'accepted') {
    if (
      externalInvitation.status !== 'pending' ||
      !permitsFirstProviderWrite(renewed)
    ) {
      await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
      return {
        operationId: operation.id,
        outcome: 'operator_required',
        error: new RecoveryNeedsOperatorError(
          externalInvitation.status === 'pending'
            ? 'Recovering an invitation acceptance failed: the invitation is still pending in WorkOS, and an earlier attempt may already have reached WorkOS'
            : `Recovering an invitation acceptance failed: the invitation is ${externalInvitation.status} in WorkOS`,
        ),
      };
    }
    current = await deps.beginProviderWrite(current, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    externalInvitation = await deps.externalAuth.acceptInvitation(
      context.externalAuthId,
    );
  }
  if (
    externalInvitation.status !== 'accepted' ||
    externalInvitation.acceptedExternalUserId !== user.externalUserId
  ) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        'Recovering an invitation acceptance failed: WorkOS does not show the invitation accepted by the invited person',
      ),
    };
  }
  current = await deps.renewBeforeProviderCall(current, ownerToken);
  const memberships = await deps.externalAuth.listMemberships({
    externalOrgId: context.externalOrgId,
    externalUserId: user.externalUserId,
    statuses: ['active', 'inactive', 'pending'],
  });
  const [externalMembership] = memberships;
  if (
    memberships.length !== 1 ||
    !externalMembership ||
    externalMembership.externalOrgId !== context.externalOrgId ||
    externalMembership.externalUserId !== user.externalUserId ||
    externalMembership.role !== role ||
    externalMembership.status !== 'active'
  ) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering an invitation acceptance failed: WorkOS holds ${String(memberships.length)} memberships for the person, not one active membership with the invited role`,
      ),
    };
  }
  await deps.database.transaction().execute(async (tx) => {
    const activeUser = await lockActiveUser(tx, userId);
    if (!activeUser) throw new AuthSyncLeaseLostError();
    const organization = await lockActiveOrganization(tx, context.orgId);
    if (!organization) throw new AuthSyncLeaseLostError();
    await lockMembershipByUser(tx, { orgId: context.orgId, userId });
    const invitation = await lockInvitation(tx, {
      orgId: context.orgId,
      invitationId: context.invitationId,
    });
    if (!invitation || invitation.status !== 'pending') {
      throw new AuthSyncLeaseLostError();
    }
    const accepted = await transitionInvitation(tx, {
      invitationId: invitation.id,
      from: 'pending',
      lifecycle: buildStatusChange({
        status: 'accepted',
        changedBy: userId,
        now: at,
      }),
    });
    if (!accepted) throw new AuthSyncLeaseLostError();
    const membership = await upsertAcceptedMembership(tx, {
      externalAuthId: externalMembership.externalAuthId,
      orgId: context.orgId,
      userId,
      role,
      now: at,
      lifecycle: buildStatusChange({
        status: 'active',
        changedBy: userId,
        now: at,
      }),
    });
    await deps.operations.markSucceeded(tx, {
      operationId: current.id,
      leaseToken: ownerToken,
      changedBy: userId,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: context.orgId,
      attribution: recoveryAttribution(operation),
      action: 'invitation.accept_recovered',
      resourceType: 'invitation',
      resourceId: invitation.id,
      metadata: { membershipId: membership.id },
      correlationId: operation.id,
    });
  });
  return { operationId: operation.id, outcome: 'succeeded' };
}
