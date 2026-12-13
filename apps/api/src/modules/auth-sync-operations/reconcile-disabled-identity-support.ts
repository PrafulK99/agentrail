import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  findSupportUser,
  findSupportUserByEmail,
  listDisabledAdminOrganizationsForUser,
  lockSupportMembershipRows,
  lockSupportOrganizations,
  lockSupportUser,
  reactivateSupportOrganization,
  reactivateSupportUser,
} from './support-repository.js';
import {
  SupportCommandError,
  UNFINISHED_OPERATION_MESSAGE,
  USER_CHANGED_AFTER_PLAN_MESSAGE,
  USER_CHANGED_WHILE_APPLYING_MESSAGE,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type {
  ReconcileDisabledIdentitySupportCommand,
  ReconcileDisabledIdentitySupportPlan,
  SupportApplyResult,
  SupportContext,
} from './support-context.js';

const USER_DELETED_MESSAGE = 'This user was deleted and cannot be re-enabled.';

async function inspectDisabledIdentity(
  deps: SupportContext,
  command: ReconcileDisabledIdentitySupportCommand,
) {
  const user = await findSupportUser(deps.database, command.resourceId);
  if (user?.deleted_at !== null && user?.deleted_at !== undefined) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      USER_DELETED_MESSAGE,
    );
  }
  if (
    !user ||
    user.status !== 'disabled' ||
    user.updated_at.getTime() !== command.expectedUpdatedAt.getTime()
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This user is not disabled, or it changed since you last looked at it. Check the user, then review the change again.',
    );
  }
  const external = await deps.externalAuth.getUser(user.external_auth_id);
  const email = external.email.trim().toLowerCase();
  if (
    external.externalAuthId !== user.external_auth_id ||
    !external.emailVerified
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      "The sign-in service does not show this user's account with a verified email. Check the user's sign-in account before trying again.",
    );
  }
  const collision = await findSupportUserByEmail(deps.database, email);
  if (collision && collision.id !== user.id) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      "Another user already has this user's verified email. Resolve that user first.",
    );
  }
  const candidates = await listDisabledAdminOrganizationsForUser(
    deps.database,
    user.id,
  );
  const verifiedOrganizations = [];
  for (const organization of candidates) {
    if (!organization.externalOrgId) continue;
    const memberships = await deps.externalAuth.listMemberships({
      externalOrgId: organization.externalOrgId,
      externalUserId: user.external_auth_id,
      statuses: ['active', 'inactive', 'pending'],
    });
    const exact = memberships.filter(
      (membership) =>
        membership.externalAuthId === organization.externalMembershipId &&
        membership.externalOrgId === organization.externalOrgId &&
        membership.externalUserId === user.external_auth_id &&
        membership.role === 'admin' &&
        membership.status === 'active',
    );
    if (exact.length === 1) verifiedOrganizations.push(organization);
  }
  return { user, email, verifiedOrganizations };
}

function buildDisabledIdentityPlan(
  command: ReconcileDisabledIdentitySupportCommand,
  evidence: Awaited<ReturnType<typeof inspectDisabledIdentity>>,
): ReconcileDisabledIdentitySupportPlan {
  const affectedOrganizationIds = evidence.verifiedOrganizations.map(
    ({ orgId }) => orgId,
  );
  return {
    action: command.action,
    mode: 'plan',
    resourceId: command.resourceId,
    affectedOrganizationIds,
    planHash: hashPlan({
      action: command.action,
      resourceId: command.resourceId,
      expectedUpdatedAt: command.expectedUpdatedAt.toISOString(),
      emailHash: hashPlan({ email: evidence.email }),
      affectedOrganizationIds,
      organizationVersions: evidence.verifiedOrganizations.map(
        ({ orgId, organizationUpdatedAt }) => ({
          orgId,
          updatedAt: organizationUpdatedAt.toISOString(),
        }),
      ),
      ticketRef: command.ticketRef,
      reasonCode: command.reasonCode,
    }),
  };
}

export async function planReconcileDisabledIdentity(
  deps: SupportContext,
  command: ReconcileDisabledIdentitySupportCommand,
): Promise<ReconcileDisabledIdentitySupportPlan> {
  return buildDisabledIdentityPlan(
    command,
    await inspectDisabledIdentity(deps, command),
  );
}

export async function applyReconcileDisabledIdentity(
  deps: SupportContext,
  inputApply: {
    command: ReconcileDisabledIdentitySupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<SupportApplyResult> {
  const at = deps.now();
  const ownerToken = deps.createOwnerToken();
  const reservation = {
    orgId: null,
    action: 'user_disable' as const,
    resourceType: 'user' as const,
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
      action: 'reconcile-disabled-identity',
      mode: 'apply',
      resourceId: inputApply.command.resourceId,
      operationId: replay.id,
      status: 'succeeded',
    };
  }
  const evidence = await inspectDisabledIdentity(deps, inputApply.command);
  const plan = buildDisabledIdentityPlan(inputApply.command, evidence);
  if (plan.planHash !== inputApply.planHash) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      USER_CHANGED_AFTER_PLAN_MESSAGE,
    );
  }
  const operation = await deps.database.transaction().execute(async (tx) => {
    const user = await lockSupportUser(tx, evidence.user.id);
    if (user?.deleted_at !== null && user?.deleted_at !== undefined) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        USER_DELETED_MESSAGE,
      );
    }
    if (!user || user.status !== 'disabled') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        USER_CHANGED_WHILE_APPLYING_MESSAGE,
      );
    }
    const organizations = await lockSupportOrganizations(
      tx,
      plan.affectedOrganizationIds,
    );
    if (
      organizations.length !== plan.affectedOrganizationIds.length ||
      organizations.some(
        ({ status, deleted_at }) =>
          status !== 'disabled' || deleted_at !== null,
      )
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        "One of this user's disabled organizations changed partway through. Review the change again, then apply it.",
      );
    }
    const expectedMemberships = new Map(
      evidence.verifiedOrganizations.map((organization) => [
        organization.membershipId,
        organization,
      ]),
    );
    const memberships = await lockSupportMembershipRows(
      tx,
      [...expectedMemberships.keys()].sort(),
    );
    if (
      memberships.length !== expectedMemberships.size ||
      memberships.some((membership) => {
        const expected = expectedMemberships.get(membership.id);
        return (
          !expected ||
          membership.org_id !== expected.orgId ||
          membership.user_id !== user.id ||
          membership.external_auth_id !== expected.externalMembershipId ||
          membership.role !== 'admin' ||
          membership.status !== 'active'
        );
      })
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        "This user's Admin roles changed partway through. Review the change again, then apply it.",
      );
    }
    const reserved = await deps.operations.reserveOperation(tx, reservation);
    const lifecycle = buildStatusChange({
      status: 'active' as const,
      changedBy: null,
      now: at,
    });
    if (
      !(await reactivateSupportUser(tx, {
        userId: user.id,
        expectedUpdatedAt: user.updated_at,
        email: evidence.email,
        lifecycle,
      }))
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This user changed while it was being reactivated. Review the change again, then apply it.',
      );
    }
    for (const organization of organizations) {
      if (
        !(await reactivateSupportOrganization(tx, {
          organizationId: organization.id,
          expectedUpdatedAt: organization.updated_at,
          lifecycle,
        }))
      ) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          "One of this user's organizations changed while it was being reactivated. Review the change again, then apply it.",
        );
      }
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
      orgId: null,
      attribution: supportAttribution(inputApply.operatorRef),
      action: 'support.disabled_identity_reconciled',
      resourceType: 'user',
      resourceId: user.id,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        affectedOrganizationCount: organizations.length,
        idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
      },
      correlationId: succeeded.id,
    });
    return succeeded;
  });
  if (plan.affectedOrganizationIds.length > 0)
    await Promise.all([deps.wakeReadiness?.(), deps.wakeRunner?.()]);
  return {
    action: 'reconcile-disabled-identity',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    operationId: operation.id,
    status: 'succeeded',
  };
}
