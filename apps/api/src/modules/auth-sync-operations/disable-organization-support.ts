import type { DatabaseExecutor } from '@agentrail/db';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { stopOrganizationRuns } from './stop-organization-runs.js';
import { enqueueSubscriptionClose } from './subscription-close-repository.js';
import {
  ORGANIZATION_SUSPENDED,
  countActiveMembersForSupport,
  disableSupportOrganization,
  findSupportExecutionAudit,
  findSupportOrganizationState,
  lockSupportOrganizations,
} from './support-repository.js';
import {
  ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE,
  SupportCommandError,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type {
  DisableOrganizationSupportCommand,
  DisableOrganizationSupportPlan,
  DisableOrganizationSupportResult,
  SupportContext,
} from './support-context.js';

const ORGANIZATION_NOT_FOUND_MESSAGE =
  'This organization does not exist. Check the organization id.';

interface SuspensionEvidence {
  readonly status: DisableOrganizationSupportPlan['currentStatus'];
  readonly updatedAt: Date;
  readonly activeMemberCount: number;
}

/** What the operator previewed, hashed: apply re-reads it and compares. */
function evidenceHash(
  command: DisableOrganizationSupportCommand,
  evidence: SuspensionEvidence,
): string {
  return hashPlan({
    action: command.action,
    resourceId: command.resourceId,
    currentStatus: evidence.status,
    updatedAt: evidence.updatedAt.toISOString(),
    activeMemberCount: evidence.activeMemberCount,
    ticketRef: command.ticketRef,
    reasonCode: command.reasonCode,
  });
}

async function evidenceOf(
  executor: DatabaseExecutor,
  organization: {
    id: string;
    status: SuspensionEvidence['status'];
    updated_at: Date;
  },
): Promise<SuspensionEvidence> {
  return {
    status: organization.status,
    updatedAt: organization.updated_at,
    activeMemberCount: await countActiveMembersForSupport(
      executor,
      organization.id,
    ),
  };
}

/**
 * Suspending an organization: every member loses access on their next
 * request, and the schedulers stop starting its scans and runs, because each
 * requires an active organization. Nothing is deleted, and
 * `reactivate-organization` undoes it; re-enabling one of its admins does not
 * (`listDisabledAdminOrganizationsForUser`).
 *
 * Unlike disabling a user, this has no `auth_sync_operations` row: it changes
 * nothing at WorkOS, so there is no provider outcome to converge or recover.
 * A replay is recognised by its execution reference on the audit fact instead.
 */
export async function planDisableOrganization(
  deps: SupportContext,
  command: DisableOrganizationSupportCommand,
): Promise<DisableOrganizationSupportPlan> {
  const organization = await findSupportOrganizationState(
    deps.database,
    command.resourceId,
  );
  if (!organization) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      ORGANIZATION_NOT_FOUND_MESSAGE,
    );
  }
  const evidence = await evidenceOf(deps.database, organization);
  return {
    action: command.action,
    mode: 'plan',
    resourceId: organization.id,
    currentStatus: evidence.status,
    activeMemberCount: evidence.activeMemberCount,
    planHash: evidenceHash(command, evidence),
  };
}

export async function applyDisableOrganization(
  deps: SupportContext,
  inputApply: {
    command: DisableOrganizationSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<DisableOrganizationSupportResult> {
  const succeeded = {
    action: 'disable-organization',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    status: 'succeeded',
  } as const;
  // The execution key was checked against its first use before this runs; a
  // first use that applied answers the same way again.
  const previous = await findSupportExecutionAudit(deps.database, {
    operatorRef: inputApply.operatorRef,
    executionId: inputApply.executionId,
  });
  if (
    previous?.action === ORGANIZATION_SUSPENDED &&
    previous.resource_id === inputApply.command.resourceId
  ) {
    return succeeded;
  }

  const at = deps.now();
  await deps.database.transaction().execute(async (tx) => {
    // Every piece of evidence is re-read under the organization's row lock,
    // so what is checked is what is changed and what the audit fact records.
    const [organization] = await lockSupportOrganizations(tx, [
      inputApply.command.resourceId,
    ]);
    if (!organization) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        ORGANIZATION_NOT_FOUND_MESSAGE,
      );
    }
    const evidence = await evidenceOf(tx, organization);
    if (
      evidenceHash(inputApply.command, evidence) !== inputApply.planHash ||
      evidence.updatedAt.getTime() !==
        inputApply.command.expectedUpdatedAt.getTime()
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE,
      );
    }
    if (evidence.status !== 'active') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'Only an active organization can be suspended. This organization is not active.',
      );
    }
    const disabled = await disableSupportOrganization(tx, {
      organizationId: organization.id,
      lifecycle: buildStatusChange({
        status: 'disabled' as const,
        changedBy: null,
        now: at,
      }),
    });
    if (!disabled) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This organization changed while it was being suspended. Review the change again, then apply it.',
      );
    }
    await deps.audits.append(tx, {
      orgId: organization.id,
      attribution: supportAttribution(inputApply.operatorRef),
      action: ORGANIZATION_SUSPENDED,
      resourceType: 'organization',
      resourceId: organization.id,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        activeMemberCount: evidence.activeMemberCount,
        idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
      },
      correlationId: null,
    });
    await enqueueSubscriptionClose(tx, organization.id, at);
  });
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
      orgId: inputApply.command.resourceId,
      operatorRef: inputApply.operatorRef,
      reasonCode: inputApply.command.reasonCode,
      ticketRef: inputApply.command.ticketRef,
      recordWhenEmpty: false,
    },
  );
  return succeeded;
}
