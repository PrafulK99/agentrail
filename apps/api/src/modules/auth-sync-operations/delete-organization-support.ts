import type { DatabaseExecutor } from '@agentrail/db';

import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { stopOrganizationRuns } from './stop-organization-runs.js';
import { enqueueSubscriptionClose } from './subscription-close-repository.js';
import {
  ORGANIZATION_DELETED,
  countActiveMembersForSupport,
  findSupportExecutionAudit,
  findSupportOrganizationState,
  lockSupportOrganizations,
  softDeleteSupportOrganization,
} from './support-repository.js';
import {
  ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE,
  SupportCommandError,
  hashPlan,
  supportAttribution,
} from './support-context.js';
import type {
  DeleteOrganizationSupportCommand,
  DeleteOrganizationSupportPlan,
  DeleteOrganizationSupportResult,
  SupportContext,
} from './support-context.js';

const ORGANIZATION_NOT_FOUND_MESSAGE =
  'This organization does not exist. Check the organization id.';
const ORGANIZATION_ALREADY_DELETED_MESSAGE =
  'This organization has already been deleted.';

interface DeletionEvidence {
  readonly status: DeleteOrganizationSupportPlan['currentStatus'];
  readonly deletedAt: Date | null;
  readonly updatedAt: Date;
  readonly activeMemberCount: number;
}

/** What the operator previewed, hashed: apply re-reads it and compares. */
function evidenceHash(
  command: DeleteOrganizationSupportCommand,
  evidence: DeletionEvidence,
): string {
  return hashPlan({
    action: command.action,
    resourceId: command.resourceId,
    currentStatus: evidence.status,
    deletedAt: evidence.deletedAt ? evidence.deletedAt.toISOString() : null,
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
    status: DeletionEvidence['status'];
    deleted_at: Date | null;
    updated_at: Date;
  },
): Promise<DeletionEvidence> {
  return {
    status: organization.status,
    deletedAt: organization.deleted_at,
    updatedAt: organization.updated_at,
    activeMemberCount: await countActiveMembersForSupport(
      executor,
      organization.id,
    ),
  };
}

/**
 * Local soft-deletion of an organization: works on `active`, `disabled`, and
 * `pending_setup` organizations. Sets `status = 'disabled'` and `deleted_at`
 * without touching WorkOS or erasing ClickHouse credentials, records
 * `support.organization_deleted`, and stops all running/queued work.
 *
 * Unlike suspension, a soft-deleted organization cannot be reactivated.
 */
export async function planDeleteOrganization(
  deps: SupportContext,
  command: DeleteOrganizationSupportCommand,
): Promise<DeleteOrganizationSupportPlan> {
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
  if (organization.deleted_at !== null) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      ORGANIZATION_ALREADY_DELETED_MESSAGE,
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

export async function applyDeleteOrganization(
  deps: SupportContext,
  inputApply: {
    command: DeleteOrganizationSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<DeleteOrganizationSupportResult> {
  const succeeded = {
    action: 'delete-organization',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    status: 'succeeded',
  } as const;
  const previous = await findSupportExecutionAudit(deps.database, {
    operatorRef: inputApply.operatorRef,
    executionId: inputApply.executionId,
  });
  if (
    previous?.action === ORGANIZATION_DELETED &&
    previous.resource_id === inputApply.command.resourceId
  ) {
    return succeeded;
  }

  const at = deps.now();
  await deps.database.transaction().execute(async (tx) => {
    const [organization] = await lockSupportOrganizations(tx, [
      inputApply.command.resourceId,
    ]);
    if (!organization) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        ORGANIZATION_NOT_FOUND_MESSAGE,
      );
    }
    if (organization.deleted_at !== null) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        ORGANIZATION_ALREADY_DELETED_MESSAGE,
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
    const deleted = await softDeleteSupportOrganization(tx, {
      organizationId: organization.id,
      deletedAt: at,
      lifecycle: buildStatusChange({
        status: 'disabled' as const,
        changedBy: null,
        now: at,
      }),
    });
    if (!deleted) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This organization changed while it was being deleted. Review the change again, then apply it.',
      );
    }
    await deps.audits.append(tx, {
      orgId: organization.id,
      attribution: supportAttribution(inputApply.operatorRef),
      action: ORGANIZATION_DELETED,
      resourceType: 'organization',
      resourceId: organization.id,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        previousStatus: evidence.status,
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
