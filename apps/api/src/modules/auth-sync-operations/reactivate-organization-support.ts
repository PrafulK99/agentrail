import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ORGANIZATION_REACTIVATED,
  findDisabledOrganizationWithActiveAdmins,
  findSupportOrganizationState,
  lockSupportMemberships,
  lockSupportOrganizations,
  lockSupportUsers,
  reactivateSupportOrganization,
} from './support-repository.js';
import {
  ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE,
  SupportCommandError,
  UNFINISHED_OPERATION_MESSAGE,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type {
  ReactivateOrganizationSupportCommand,
  ReactivateOrganizationSupportPlan,
  SupportApplyResult,
  SupportContext,
} from './support-context.js';

const ORGANIZATION_DELETED_MESSAGE =
  'This organization was deleted and cannot be reactivated.';

async function inspectOrganizationReactivation(
  deps: SupportContext,
  command: ReactivateOrganizationSupportCommand,
) {
  const state = await findSupportOrganizationState(
    deps.database,
    command.resourceId,
  );
  if (state?.deleted_at !== null && state?.deleted_at !== undefined) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      ORGANIZATION_DELETED_MESSAGE,
    );
  }
  const candidates = await findDisabledOrganizationWithActiveAdmins(
    deps.database,
    command.resourceId,
  );
  if (
    candidates.length === 0 ||
    candidates[0]?.organizationUpdatedAt.getTime() !==
      command.expectedUpdatedAt.getTime() ||
    !candidates[0].externalOrgId
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This organization is not disabled with an active Admin, or it changed since you last looked at it. Check the organization, then review the change again.',
    );
  }
  const verified = [];
  for (const candidate of candidates) {
    if (!candidate.externalOrgId) continue;
    const memberships = await deps.externalAuth.listMemberships({
      externalOrgId: candidate.externalOrgId,
      externalUserId: candidate.externalUserId,
      statuses: ['active', 'inactive', 'pending'],
    });
    if (
      memberships.filter(
        (membership) =>
          membership.externalAuthId === candidate.externalMembershipId &&
          membership.externalOrgId === candidate.externalOrgId &&
          membership.externalUserId === candidate.externalUserId &&
          membership.role === 'admin' &&
          membership.status === 'active',
      ).length === 1
    ) {
      verified.push(candidate);
    }
  }
  if (verified.length === 0) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'No active Admin of this organization could be confirmed with the sign-in service. Restore an Admin first, then review the change again.',
    );
  }
  return { organization: candidates[0], verified };
}

function buildOrganizationReactivationPlan(
  command: ReactivateOrganizationSupportCommand,
  evidence: Awaited<ReturnType<typeof inspectOrganizationReactivation>>,
): ReactivateOrganizationSupportPlan {
  const verifiedAdminMembershipIds = evidence.verified.map(
    ({ membershipId }) => membershipId,
  );
  return {
    action: command.action,
    mode: 'plan',
    resourceId: command.resourceId,
    verifiedAdminMembershipIds,
    planHash: hashPlan({
      action: command.action,
      resourceId: command.resourceId,
      expectedUpdatedAt: command.expectedUpdatedAt.toISOString(),
      verifiedAdminMembershipIds,
      ticketRef: command.ticketRef,
      reasonCode: command.reasonCode,
    }),
  };
}

export async function planReactivateOrganization(
  deps: SupportContext,
  command: ReactivateOrganizationSupportCommand,
): Promise<ReactivateOrganizationSupportPlan> {
  return buildOrganizationReactivationPlan(
    command,
    await inspectOrganizationReactivation(deps, command),
  );
}

export async function applyReactivateOrganization(
  deps: SupportContext,
  inputApply: {
    command: ReactivateOrganizationSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<SupportApplyResult> {
  const at = deps.now();
  const ownerToken = deps.createOwnerToken();
  const reservation = {
    orgId: inputApply.command.resourceId,
    action: 'organization_setup' as const,
    resourceType: 'organization' as const,
    resourceId: inputApply.command.resourceId,
    attribution: supportAttribution(inputApply.operatorRef),
    idempotencyKey: inputApply.idempotencyKey,
    requestHash: Buffer.from(inputApply.planHash, 'hex'),
    leaseToken: ownerToken,
    leaseExpiresAt: new Date(at.getTime() + 2 * 60_000),
    now: at,
  };
  const replay = await deps.operations.findReplay(deps.database, reservation);
  if (replay) {
    if (replay.status !== 'succeeded') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        UNFINISHED_OPERATION_MESSAGE,
      );
    }
    return {
      action: 'reactivate-organization',
      mode: 'apply',
      resourceId: inputApply.command.resourceId,
      operationId: replay.id,
      status: 'succeeded',
    };
  }
  const evidence = await inspectOrganizationReactivation(
    deps,
    inputApply.command,
  );
  const plan = buildOrganizationReactivationPlan(inputApply.command, evidence);
  if (plan.planHash !== inputApply.planHash) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE,
    );
  }
  const operation = await deps.database.transaction().execute(async (tx) => {
    const verifiedUserIds = [
      ...new Set(evidence.verified.map(({ userId }) => userId)),
    ].sort();
    const users = await lockSupportUsers(tx, verifiedUserIds);
    if (
      users.length !== verifiedUserIds.length ||
      users.some(({ status }) => status !== 'active')
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'An Admin of this organization changed partway through. Review the change again, then apply it.',
      );
    }
    const [organization] = await lockSupportOrganizations(tx, [
      inputApply.command.resourceId,
    ]);
    if (
      organization?.deleted_at !== null &&
      organization?.deleted_at !== undefined
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        ORGANIZATION_DELETED_MESSAGE,
      );
    }
    if (!organization || organization.status !== 'disabled') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This organization changed partway through. Review the change again, then apply it.',
      );
    }
    const memberships = await lockSupportMemberships(tx, {
      organizationId: organization.id,
      membershipIds: plan.verifiedAdminMembershipIds,
    });
    if (
      memberships.length !== plan.verifiedAdminMembershipIds.length ||
      memberships.some(
        ({ role, status, user_id }) =>
          role !== 'admin' ||
          status !== 'active' ||
          !verifiedUserIds.includes(user_id),
      )
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'The Admins of this organization changed partway through. Review the change again, then apply it.',
      );
    }
    const reserved = await deps.operations.reserveOperation(tx, reservation);
    const reactivated = await reactivateSupportOrganization(tx, {
      organizationId: organization.id,
      expectedUpdatedAt: organization.updated_at,
      lifecycle: buildStatusChange({
        status: 'active',
        changedBy: null,
        now: at,
      }),
    });
    if (!reactivated) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This organization changed while it was being reactivated. Review the change again, then apply it.',
      );
    }
    const started = await deps.operations.markStarted(tx, {
      operationId: reserved.id,
      leaseToken: ownerToken,
      nextAttemptAt: new Date(at.getTime() + 30_000),
      now: at,
    });
    const succeeded = await deps.operations.markSucceeded(tx, {
      operationId: started.id,
      leaseToken: ownerToken,
      changedBy: null,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: organization.id,
      attribution: supportAttribution(inputApply.operatorRef),
      action: ORGANIZATION_REACTIVATED,
      resourceType: 'organization',
      resourceId: organization.id,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        verifiedAdminCount: plan.verifiedAdminMembershipIds.length,
        idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
      },
      correlationId: succeeded.id,
    });
    return succeeded;
  });
  await Promise.all([deps.wakeReadiness?.(), deps.wakeRunner?.()]);
  return {
    action: 'reactivate-organization',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    operationId: operation.id,
    status: 'succeeded',
  };
}
