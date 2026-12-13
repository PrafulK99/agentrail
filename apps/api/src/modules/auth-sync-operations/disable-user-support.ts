import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  countEffectiveAdminsForSupport,
  disableSupportOrganization,
  disableSupportUser,
  findSupportUser,
  listActiveAdminOrganizationIdsForUser,
  lockSupportOrganizations,
  lockSupportUser,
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
  DisableUserSupportCommand,
  DisableUserSupportPlan,
  DisableUserSupportResult,
  SupportContext,
} from './support-context.js';

export async function planDisableUser(
  deps: SupportContext,
  command: DisableUserSupportCommand,
): Promise<DisableUserSupportPlan> {
  const user = await findSupportUser(deps.database, command.resourceId);
  if (!user) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This user does not exist. Check the user id.',
    );
  }
  const affected = await deps.affectedOrganizationIds(user.id);
  return {
    action: command.action,
    mode: 'plan',
    resourceId: user.id,
    currentStatus: user.status,
    affectedOrganizationIds: affected,
    planHash: hashPlan({
      action: command.action,
      resourceId: user.id,
      currentStatus: user.status,
      updatedAt: user.updated_at.toISOString(),
      affectedOrganizationIds: affected,
      ticketRef: command.ticketRef,
      reasonCode: command.reasonCode,
    }),
  };
}

export async function applyDisableUser(
  deps: SupportContext,
  inputApply: {
    command: DisableUserSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<DisableUserSupportResult> {
  const ownerToken = deps.createOwnerToken();
  const at = deps.now();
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
      action: 'disable-user',
      mode: 'apply',
      resourceId: inputApply.command.resourceId,
      operationId: replay.id,
      status: 'succeeded',
    };
  }

  const freshPlan = await planDisableUser(deps, inputApply.command);
  if (
    freshPlan.planHash !== inputApply.planHash ||
    inputApply.command.expectedUpdatedAt.toISOString() !==
      (
        await findSupportUser(deps.database, inputApply.command.resourceId)
      )?.updated_at.toISOString()
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      USER_CHANGED_AFTER_PLAN_MESSAGE,
    );
  }
  if (freshPlan.currentStatus !== 'active') {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This user is already disabled.',
    );
  }

  const operation = await deps.database.transaction().execute(async (tx) => {
    const user = await lockSupportUser(tx, inputApply.command.resourceId);
    if (
      !user ||
      user.status !== 'active' ||
      user.updated_at.getTime() !==
        inputApply.command.expectedUpdatedAt.getTime()
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        USER_CHANGED_WHILE_APPLYING_MESSAGE,
      );
    }
    const candidateOrganizations = await listActiveAdminOrganizationIdsForUser(
      tx,
      user.id,
    );
    const candidateIds = candidateOrganizations.map(({ id }) => id);
    const organizations = await lockSupportOrganizations(tx, candidateIds);
    if (organizations.length !== candidateIds.length) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        "One of this user's organizations changed partway through. Review the change again, then apply it.",
      );
    }
    const stableOrganizations = await listActiveAdminOrganizationIdsForUser(
      tx,
      user.id,
    );
    const stableIds = stableOrganizations.map(({ id }) => id);
    if (stableIds.join(':') !== candidateIds.join(':')) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        "The Admins of this user's organizations changed partway through. Review the change again, then apply it.",
      );
    }
    const affected: string[] = [];
    for (const organizationId of stableIds) {
      if ((await countEffectiveAdminsForSupport(tx, organizationId)) === 1) {
        affected.push(organizationId);
      }
    }
    if (affected.join(':') !== freshPlan.affectedOrganizationIds.join(':')) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'The organizations that would lose their last Admin changed partway through. Review the change again, then apply it.',
      );
    }
    const reserved = await deps.operations.reserveOperation(tx, reservation);
    const lifecycle = buildStatusChange({
      status: 'disabled' as const,
      changedBy: null,
      now: at,
    });
    const disabledUser = await disableSupportUser(tx, {
      userId: user.id,
      expectedUpdatedAt: user.updated_at,
      lifecycle,
    });
    if (!disabledUser) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        USER_CHANGED_WHILE_APPLYING_MESSAGE,
      );
    }
    for (const organizationId of affected) {
      const disabled = await disableSupportOrganization(tx, {
        organizationId,
        lifecycle,
      });
      if (!disabled) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          "One of this user's organizations changed while it was being suspended. Review the change again, then apply it.",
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
      action: 'support.disable_user_applied',
      resourceType: 'user',
      resourceId: user.id,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        affectedOrganizationCount: affected.length,
        idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
      },
      correlationId: succeeded.id,
    });
    return succeeded;
  });

  return {
    action: 'disable-user',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    operationId: operation.id,
    status: 'succeeded',
  };
}
