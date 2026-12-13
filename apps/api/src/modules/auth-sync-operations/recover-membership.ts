import { AuthSyncLeaseLostError } from './operation-lifecycle.js';
import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
  recoveryAttribution,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { findMembershipRecoveryContext } from './recovery-repository.js';
import {
  lockMembership,
  updateMembershipRole,
} from '../memberships/repository.js';
import { lockOrganization } from '../organizations/repository.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  permitsMembershipRecovery,
  retainsDisabledOrganizationFinalAdmin,
} from './recovery-finalization-policy.js';
import type { MembershipFinalizationAction } from './recovery-finalization-policy.js';
import { lockActiveOrganization as lockMembershipOrganization } from '../memberships/repository.js';

export async function recoverMembership(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  action: MembershipFinalizationAction,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const context = await findMembershipRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  const retainsDisabledFinalAdmin = retainsDisabledOrganizationFinalAdmin(
    action,
    context,
  );
  if (!permitsMembershipRecovery(action, context)) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  let current = await deps.renewBeforeProviderCall(renewed, ownerToken);
  const matches = (
    await deps.externalAuth.listMemberships({
      externalOrgId: context.externalOrgId,
      externalUserId: context.externalUserId,
      statuses: ['active', 'inactive', 'pending'],
    })
  ).filter(
    (membership) =>
      membership.externalAuthId === context.externalMembershipId &&
      membership.externalOrgId === context.externalOrgId &&
      membership.externalUserId === context.externalUserId,
  );
  const [onlyMatch] = matches;
  if (matches.length !== 1 || !onlyMatch) {
    await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering a membership change failed: WorkOS holds ${String(matches.length)} matching memberships, not one`,
      ),
    };
  }
  const contextRole = context.role;
  const targetRole =
    operation.action === 'membership_promote'
      ? 'admin'
      : operation.action === 'membership_demote'
        ? 'member'
        : contextRole;
  const targetStatus =
    operation.action === 'membership_deactivate' ? 'inactive' : 'active';
  let external = onlyMatch;
  if (external.role !== targetRole || external.status !== targetStatus) {
    if (operation.action === 'membership_activate') {
      await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
      return {
        operationId: operation.id,
        outcome: 'operator_required',
        error: new RecoveryNeedsOperatorError(
          `Recovering a membership activation failed: WorkOS holds the membership as ${external.status} ${external.role}`,
        ),
      };
    }
    current = await deps.resumeProviderWrite(renewed, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    external =
      operation.action === 'membership_deactivate'
        ? await deps.externalAuth.deactivateMembership(
            context.externalMembershipId,
          )
        : await deps.externalAuth.updateMembership({
            externalMembershipId: context.externalMembershipId,
            role: targetRole,
          });
    if (
      external.externalAuthId !== context.externalMembershipId ||
      external.externalOrgId !== context.externalOrgId ||
      external.externalUserId !== context.externalUserId ||
      external.role !== targetRole ||
      external.status !== targetStatus
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
  }
  await deps.database.transaction().execute(async (tx) => {
    const organization = retainsDisabledFinalAdmin
      ? await lockOrganization(tx, context.orgId)
      : await lockMembershipOrganization(tx, context.orgId);
    if (
      !organization ||
      (retainsDisabledFinalAdmin
        ? organization.status !== 'disabled'
        : organization.status !== 'active')
    ) {
      throw new AuthSyncLeaseLostError();
    }
    const membership = await lockMembership(tx, {
      orgId: context.orgId,
      membershipId: context.membershipId,
    });
    if (!membership) throw new AuthSyncLeaseLostError();
    if (retainsDisabledFinalAdmin) {
      if (membership.role !== 'admin' || membership.status !== 'active') {
        throw new AuthSyncLeaseLostError();
      }
    } else if (
      operation.action === 'membership_promote' &&
      membership.role === 'member'
    ) {
      const changed = await updateMembershipRole(tx, {
        orgId: context.orgId,
        membershipId: context.membershipId,
        from: 'member',
        to: 'admin',
        lifecycle: buildStatusChange({
          status: 'active',
          changedBy: null,
          now: at,
        }),
      });
      if (!changed) throw new AuthSyncLeaseLostError();
    } else if (
      (operation.action === 'membership_demote' &&
        (membership.role !== 'member' || membership.status !== 'active')) ||
      (operation.action === 'membership_deactivate' &&
        membership.status !== 'inactive')
    ) {
      throw new AuthSyncLeaseLostError();
    }
    await deps.operations.markSucceeded(tx, {
      operationId: current.id,
      leaseToken: ownerToken,
      changedBy: null,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: context.orgId,
      attribution: recoveryAttribution(operation),
      action: `${operation.action}.recovered`,
      resourceType: 'membership',
      resourceId: context.membershipId,
      metadata: { outcome: 'converged' },
      correlationId: operation.id,
    });
  });
  return { operationId: operation.id, outcome: 'succeeded' };
}
