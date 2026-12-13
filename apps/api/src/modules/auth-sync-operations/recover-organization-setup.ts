import { AuthSyncLeaseLostError } from './operation-lifecycle.js';
import type { AuthSyncOperation } from './operation-lifecycle.js';
import {
  DEFAULT_RETRY_MS,
  RecoveryNeedsOperatorError,
  RecoveryEvidenceDriftError,
  RecoveredSetupWorkspaceDeletedError,
  permitsFirstProviderWrite,
  recoveryAttribution,
} from './recovery-context.js';
import type {
  AuthSyncRecoverySummary,
  RecoveryContext,
} from './recovery-context.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import {
  findOrganizationRecoveryContext,
  findOrganizationWorkspaceIds,
} from './recovery-repository.js';
import { lockMembershipByUser } from '../invitations/repository.js';
import {
  activateOrganization,
  insertCreatorMembership,
  lockOrganization,
  lockUserForOrganizationSetup,
} from '../organizations/repository.js';

export async function recoverOrganizationSetup(
  deps: RecoveryContext,
  operation: AuthSyncOperation,
  ownerToken: string,
): Promise<AuthSyncRecoverySummary> {
  const at = deps.now();
  const renewed = await deps.renewBeforeProviderCall(operation, ownerToken);
  const context = await findOrganizationRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  if (
    !context ||
    context.creatorStatus !== 'active' ||
    (context.status !== 'pending_setup' && context.status !== 'active')
  ) {
    await deps.fail(renewed, ownerToken, 'RECOVERY_RESOURCE_INCOMPATIBLE');
    return { operationId: operation.id, outcome: 'failed' };
  }
  let current = await deps.renewBeforeProviderCall(renewed, ownerToken);
  let externalOrganization =
    await deps.externalAuth.getOrganizationByExternalId(context.orgId);
  const firstAttemptIsSafe = permitsFirstProviderWrite(renewed);
  if (!externalOrganization) {
    if (!firstAttemptIsSafe) {
      await deps.reschedule(renewed, ownerToken, DEFAULT_RETRY_MS);
      return {
        operationId: operation.id,
        outcome: 'operator_required',
        error: new RecoveryNeedsOperatorError(
          'Recovering organization setup failed: WorkOS holds no organization for it, and an earlier attempt may already have created one',
        ),
      };
    }
    current = await deps.beginProviderWrite(current, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    externalOrganization = await deps.externalAuth.createOrganization({
      externalId: context.orgId,
      name: context.name,
    });
  }
  if (
    externalOrganization.externalId !== context.orgId ||
    externalOrganization.name !== context.name ||
    (context.externalAuthId !== null &&
      externalOrganization.externalAuthId !== context.externalAuthId)
  ) {
    throw new ExternalAuthAdapterError('contract_mismatch');
  }
  current = await deps.renewBeforeProviderCall(current, ownerToken);
  const memberships = await deps.externalAuth.listMemberships({
    externalOrgId: externalOrganization.externalAuthId,
    externalUserId: context.creatorExternalUserId,
    statuses: ['active', 'inactive', 'pending'],
  });
  if (memberships.length > 1) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering organization setup failed: WorkOS holds ${String(memberships.length)} memberships for the creator, not one`,
      ),
    };
  }
  let membership = memberships[0];
  if (!membership) {
    if (!firstAttemptIsSafe) {
      await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
      return {
        operationId: operation.id,
        outcome: 'operator_required',
        error: new RecoveryNeedsOperatorError(
          'Recovering organization setup failed: WorkOS holds no membership for the creator, and an earlier attempt may already have created one',
        ),
      };
    }
    current = await deps.beginProviderWrite(current, ownerToken, at);
    current = await deps.renewBeforeProviderCall(current, ownerToken);
    membership = await deps.externalAuth.createMembership({
      externalOrgId: externalOrganization.externalAuthId,
      externalUserId: context.creatorExternalUserId,
      role: 'admin',
    });
  }
  if (
    membership.externalOrgId !== externalOrganization.externalAuthId ||
    membership.externalUserId !== context.creatorExternalUserId ||
    membership.role !== 'admin' ||
    membership.status !== 'active'
  ) {
    await deps.reschedule(current, ownerToken, DEFAULT_RETRY_MS);
    return {
      operationId: operation.id,
      outcome: 'operator_required',
      error: new RecoveryNeedsOperatorError(
        `Recovering organization setup failed: WorkOS holds the creator's membership as ${membership.status} ${membership.role}, not active admin`,
      ),
    };
  }
  const activated = await deps.database.transaction().execute(async (tx) => {
    const user = await lockUserForOrganizationSetup(tx, context.createdBy);
    const organization = await lockOrganization(tx, context.orgId);
    if (!user || user.status !== 'active' || !organization) {
      throw new AuthSyncLeaseLostError();
    }
    const retainedMembership = await lockMembershipByUser(tx, {
      orgId: context.orgId,
      userId: context.createdBy,
    });
    const membershipConverged =
      retainedMembership?.external_auth_id === membership.externalAuthId &&
      retainedMembership.role === 'admin' &&
      retainedMembership.status === 'active';
    if (organization.status === 'pending_setup') {
      if (retainedMembership && !membershipConverged) {
        throw new RecoveryEvidenceDriftError(
          "Recovering organization setup failed: the creator's membership here no longer matches WorkOS",
        );
      }
      if (!retainedMembership) {
        const inserted = await insertCreatorMembership(tx, {
          externalAuthId: membership.externalAuthId,
          orgId: context.orgId,
          userId: context.createdBy,
          now: at,
        });
        if (!inserted) throw new AuthSyncLeaseLostError();
      }
      const activated = await activateOrganization(tx, {
        orgId: context.orgId,
        externalAuthId: externalOrganization.externalAuthId,
        changedBy: context.createdBy,
        now: at,
      });
      if (!activated) throw new AuthSyncLeaseLostError();
    } else if (
      organization.external_auth_id !== externalOrganization.externalAuthId ||
      !membershipConverged
    ) {
      throw new RecoveryEvidenceDriftError(
        'Recovering organization setup failed: the organization or its creator here no longer matches WorkOS',
      );
    }
    await deps.operations.markSucceeded(tx, {
      operationId: current.id,
      leaseToken: ownerToken,
      changedBy: context.createdBy,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: context.orgId,
      attribution: recoveryAttribution(operation),
      action: 'organization.setup_recovered',
      resourceType: 'organization',
      resourceId: context.orgId,
      metadata: { outcome: 'converged' },
      correlationId: operation.id,
    });
    if (organization.status !== 'pending_setup' || !deps.gettingIn) {
      return undefined;
    }
    // Read with the activation, so a retry after this commit, which finds
    // the organization already active, still knows what to ask for.
    const [workspace] = await findOrganizationWorkspaceIds(tx, context.orgId);
    return workspace?.id ?? null;
  });
  if (activated === undefined) {
    return { operationId: operation.id, outcome: 'succeeded' };
  }
  // Every workspace of an organization still in setup can have been deleted
  // since: nothing is asked for, and a person is told why.
  if (activated === null) {
    return {
      operationId: operation.id,
      outcome: 'succeeded',
      gettingIn: {
        kind: 'workspace_deleted',
        error: new RecoveredSetupWorkspaceDeletedError(
          'Recovering organization setup activated the organization, but its workspace was deleted, so getting in was not asked for',
        ),
      },
    };
  }
  // The recovery function sends it in a step of its own, after this commit,
  // as the create request does and with the same id: whichever activated the
  // workspace, Inngest keeps one.
  return {
    operationId: operation.id,
    outcome: 'succeeded',
    gettingIn: {
      kind: 'ask',
      scope: { orgId: context.orgId, workspaceId: activated },
    },
  };
}
