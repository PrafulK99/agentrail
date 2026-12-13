import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { stopOrganizationRuns } from './stop-organization-runs.js';
import {
  USER_DELETED,
  countEffectiveAdminsForSupport,
  disableSupportOrganization,
  findSupportExecutionAudit,
  findSupportUser,
  listActiveAdminOrganizationIdsForUser,
  lockSupportOrganizations,
  lockSupportUser,
  softDeleteSupportUser,
} from './support-repository.js';
import {
  SupportCommandError,
  USER_CHANGED_AFTER_PLAN_MESSAGE,
  USER_CHANGED_WHILE_APPLYING_MESSAGE,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type {
  DeleteUserSupportCommand,
  DeleteUserSupportPlan,
  DeleteUserSupportResult,
  SupportContext,
} from './support-context.js';

const USER_ALREADY_DELETED_MESSAGE = 'This user has already been deleted.';

/**
 * Local soft-deletion of a user: works on `active` and `disabled` users. Sets
 * `status = 'disabled'` and `deleted_at` without touching WorkOS, disables any
 * active organization where they are the last active admin (stopping runs on
 * every newly disabled organization), and records `support.user_deleted`.
 *
 * Unlike disabling a user, a soft-deleted user cannot be re-enabled.
 */
export async function planDeleteUser(
  deps: SupportContext,
  command: DeleteUserSupportCommand,
): Promise<DeleteUserSupportPlan> {
  const user = await findSupportUser(deps.database, command.resourceId);
  if (!user) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This user does not exist. Check the user id.',
    );
  }
  if (user.deleted_at !== null) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      USER_ALREADY_DELETED_MESSAGE,
    );
  }
  const affected =
    user.status === 'active' ? await deps.affectedOrganizationIds(user.id) : [];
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
      deletedAt: null,
      updatedAt: user.updated_at.toISOString(),
      affectedOrganizationIds: affected,
      ticketRef: command.ticketRef,
      reasonCode: command.reasonCode,
    }),
  };
}

export async function applyDeleteUser(
  deps: SupportContext,
  inputApply: {
    command: DeleteUserSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<DeleteUserSupportResult> {
  const succeeded = {
    action: 'delete-user',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    status: 'succeeded',
  } as const;
  const previous = await findSupportExecutionAudit(deps.database, {
    operatorRef: inputApply.operatorRef,
    executionId: inputApply.executionId,
  });
  if (
    previous?.action === USER_DELETED &&
    previous.resource_id === inputApply.command.resourceId
  ) {
    return succeeded;
  }

  const freshPlan = await planDeleteUser(deps, inputApply.command);
  const currentUser = await findSupportUser(
    deps.database,
    inputApply.command.resourceId,
  );
  if (
    freshPlan.planHash !== inputApply.planHash ||
    inputApply.command.expectedUpdatedAt.toISOString() !==
      currentUser?.updated_at.toISOString()
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      USER_CHANGED_AFTER_PLAN_MESSAGE,
    );
  }

  const at = deps.now();
  const disabledOrgIds = await deps.database
    .transaction()
    .execute(async (tx) => {
      const user = await lockSupportUser(tx, inputApply.command.resourceId);
      if (
        !user ||
        user.deleted_at !== null ||
        user.status !== freshPlan.currentStatus ||
        user.updated_at.getTime() !==
          inputApply.command.expectedUpdatedAt.getTime()
      ) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          USER_CHANGED_WHILE_APPLYING_MESSAGE,
        );
      }

      const affected: string[] = [];
      if (user.status === 'active') {
        const candidateOrganizations =
          await listActiveAdminOrganizationIdsForUser(tx, user.id);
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
        for (const organizationId of stableIds) {
          // eslint-disable-next-line no-await-in-loop -- sequential under locked org rows
          if (
            (await countEffectiveAdminsForSupport(tx, organizationId)) === 1
          ) {
            affected.push(organizationId);
          }
        }
      }

      if (affected.join(':') !== freshPlan.affectedOrganizationIds.join(':')) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          'The organizations that would lose their last Admin changed partway through. Review the change again, then apply it.',
        );
      }

      const lifecycle = buildStatusChange({
        status: 'disabled' as const,
        changedBy: null,
        now: at,
      });
      const deletedUser = await softDeleteSupportUser(tx, {
        userId: user.id,
        expectedUpdatedAt: user.updated_at,
        deletedAt: at,
        lifecycle,
      });
      if (!deletedUser) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          USER_CHANGED_WHILE_APPLYING_MESSAGE,
        );
      }
      for (const organizationId of affected) {
        // eslint-disable-next-line no-await-in-loop -- sequential under locked org rows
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

      await deps.audits.append(tx, {
        orgId: null,
        attribution: supportAttribution(inputApply.operatorRef),
        action: USER_DELETED,
        resourceType: 'user',
        resourceId: user.id,
        metadata: {
          executionId: inputApply.executionId,
          ticketRef: inputApply.command.ticketRef,
          reasonCode: inputApply.command.reasonCode,
          planHash: inputApply.planHash,
          previousStatus: user.status,
          affectedOrganizationCount: affected.length,
          idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
        },
        correlationId: null,
      });

      return affected;
    });

  for (const orgId of disabledOrgIds) {
    // eslint-disable-next-line no-await-in-loop -- stop runs per newly disabled org
    await stopOrganizationRuns(
      {
        database: deps.database,
        audits: deps.audits,
        now: deps.now,
        ...(deps.cancelBrandVaultRuns
          ? { cancelBrandVaultRuns: deps.cancelBrandVaultRuns }
          : {}),
      },
      {
        orgId,
        operatorRef: inputApply.operatorRef,
        reasonCode: inputApply.command.reasonCode,
        ticketRef: inputApply.command.ticketRef,
        recordWhenEmpty: false,
      },
    );
  }

  return succeeded;
}
