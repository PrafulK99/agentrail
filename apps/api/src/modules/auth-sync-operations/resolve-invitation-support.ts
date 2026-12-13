import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  finalizeInvitationPending,
  lockActiveOrganization,
  lockInvitation,
  markInvitationFailed,
} from '../invitations/repository.js';
import { INVITATION_EVIDENCE_MATCH_WINDOW_MS } from '../invitations/expiry-policy.js';
import {
  countInvitationEventReceiptsInWindow,
  findAuthEventClosedThrough,
  findSupportExecutionAudit,
} from './support-repository.js';
import { findInvitationRecoveryContext } from './recovery-repository.js';
import {
  EXECUTION_ID_REUSED_MESSAGE,
  SupportCommandError,
  hashPlan,
  isPlausibleInvitation,
  supportAttribution,
} from './support-context.js';
import type {
  ResolveInvitationSupportCommand,
  ResolveInvitationSupportPlan,
  ResolveInvitationSupportResult,
  SupportContext,
} from './support-context.js';

const INVITATION_TAKEN_OVER_MESSAGE =
  'Another process picked up this invitation partway through. Wait a moment, then review the change again.';
const INVITATION_CHANGED_WHILE_APPLYING_MESSAGE =
  'This invitation changed partway through. Review the change again, then apply it.';

async function inspectInvitation(
  deps: SupportContext,
  command: ResolveInvitationSupportCommand,
) {
  const operation = await deps.operations.findById(
    deps.database,
    command.resourceId,
  );
  if (
    !operation ||
    operation.action !== 'invitation_issue' ||
    operation.resourceType !== 'invitation' ||
    (operation.status !== 'in_progress' &&
      operation.status !== 'outcome_unknown')
  ) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This operation is not an invitation that is still being sent, so there is nothing to resolve. Check the operation id.',
    );
  }
  if (operation.updatedAt.getTime() !== command.expectedUpdatedAt.getTime()) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This operation changed since you last looked at it. Check it, then review the change again.',
    );
  }
  const context = await findInvitationRecoveryContext(
    deps.database,
    operation.resourceId,
  );
  if (!context || !context.externalOrgId || context.status !== 'issuing') {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This invitation is no longer being sent. Check its current status.',
    );
  }
  const candidates = (
    await deps.externalAuth.listInvitations({
      externalOrgId: context.externalOrgId,
      email: context.email,
    })
  )
    .filter((candidate) => isPlausibleInvitation(candidate, context))
    .sort((left, right) =>
      left.externalAuthId.localeCompare(right.externalAuthId),
    );
  const resolutionProven =
    (command.resolution === 'bind' &&
      candidates.length === 1 &&
      candidates[0]?.status === 'pending' &&
      Boolean(command.externalId) &&
      candidates[0].externalAuthId === command.externalId) ||
    (command.resolution === 'revoke-all' &&
      candidates.length > 0 &&
      candidates.every(({ status }) => status !== 'accepted')) ||
    (command.resolution === 'proven-none' && candidates.length === 0);
  if (!resolutionProven) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'The invitations in the sign-in service do not support this resolution. Review the change again and choose a resolution they support.',
    );
  }
  const role = context.role;
  if (command.resolution === 'proven-none') {
    const checkpoint = await findAuthEventClosedThrough(deps.database);
    const windowStart = new Date(
      operation.createdAt.getTime() - INVITATION_EVIDENCE_MATCH_WINDOW_MS,
    );
    const windowEnd = new Date(
      operation.createdAt.getTime() + INVITATION_EVIDENCE_MATCH_WINDOW_MS,
    );
    if (
      !checkpoint ||
      checkpoint.closed_through_at.getTime() < windowEnd.getTime() ||
      (await countInvitationEventReceiptsInWindow(deps.database, {
        windowStart,
        windowEnd,
      })) > 0
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'Sign-in events from when this invitation was sent are not all processed yet, or one of them is an invitation. Wait, then review the change again, or choose another resolution.',
      );
    }
  }
  return { operation, context, role, candidates };
}

function buildResolveInvitationPlan(
  command: ResolveInvitationSupportCommand,
  evidence: Awaited<ReturnType<typeof inspectInvitation>>,
): ResolveInvitationSupportPlan {
  const candidateIds = evidence.candidates.map(
    ({ externalAuthId }) => externalAuthId,
  );
  return {
    action: command.action,
    mode: 'plan',
    resourceId: command.resourceId,
    invitationId: evidence.context.invitationId,
    resolution: command.resolution,
    candidateIds,
    planHash: hashPlan({
      action: command.action,
      operationId: evidence.operation.id,
      operationUpdatedAt: evidence.operation.updatedAt.toISOString(),
      invitationId: evidence.context.invitationId,
      resolution: command.resolution,
      externalId: command.externalId,
      candidateIds,
      ticketRef: command.ticketRef,
      reasonCode: command.reasonCode,
    }),
  };
}

export async function planResolveInvitation(
  deps: SupportContext,
  command: ResolveInvitationSupportCommand,
): Promise<ResolveInvitationSupportPlan> {
  const evidence = await inspectInvitation(deps, command);
  return buildResolveInvitationPlan(command, evidence);
}

export async function applyResolveInvitation(
  deps: SupportContext,
  inputApply: {
    command: ResolveInvitationSupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string;
    idempotencyKey: string;
  },
): Promise<ResolveInvitationSupportResult> {
  const executionAudit = await findSupportExecutionAudit(deps.database, {
    operatorRef: inputApply.operatorRef,
    executionId: inputApply.executionId,
  });
  if (executionAudit) {
    const metadata =
      executionAudit.metadata &&
      typeof executionAudit.metadata === 'object' &&
      !Array.isArray(executionAudit.metadata)
        ? executionAudit.metadata
        : {};
    const expectedKeyHash = hashPlan({ key: inputApply.idempotencyKey });
    if (
      (executionAudit.action !== 'support.invitation_bound' &&
        executionAudit.action !== 'support.invitation_resolved') ||
      executionAudit.correlation_id !== inputApply.command.resourceId ||
      metadata.planHash !== inputApply.planHash ||
      metadata.idempotencyKeyHash !== expectedKeyHash
    ) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        EXECUTION_ID_REUSED_MESSAGE,
      );
    }
    return {
      action: 'resolve-invitation',
      mode: 'apply',
      resourceId: inputApply.command.resourceId,
      operationId: inputApply.command.resourceId,
      status:
        executionAudit.action === 'support.invitation_bound'
          ? 'succeeded'
          : 'failed',
    };
  }
  const evidence = await inspectInvitation(deps, inputApply.command);
  const freshPlan = buildResolveInvitationPlan(inputApply.command, evidence);
  if (freshPlan.planHash !== inputApply.planHash) {
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'This invitation changed after it was reviewed. Review the change again, then apply it.',
    );
  }
  const at = deps.now();
  const ownerToken = deps.createOwnerToken();
  if (inputApply.command.resolution !== 'bind') {
    let claimed = await deps.operations.claimForProjection(deps.database, {
      operationId: evidence.operation.id,
      expectedUpdatedAt: evidence.operation.updatedAt,
      leaseToken: ownerToken,
      leaseExpiresAt: new Date(at.getTime() + 2 * 60_000),
      now: at,
    });
    if (!claimed) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        INVITATION_TAKEN_OVER_MESSAGE,
      );
    }
    if (inputApply.command.resolution === 'revoke-all') {
      for (const candidate of evidence.candidates) {
        if (candidate.status === 'revoked') continue;
        const renewedAt = deps.now();
        claimed = await deps.operations.renewLease(deps.database, {
          operationId: claimed.id,
          leaseToken: ownerToken,
          leaseExpiresAt: new Date(renewedAt.getTime() + 2 * 60_000),
          now: renewedAt,
        });
        const revoked = await deps.externalAuth.revokeInvitation(
          candidate.externalAuthId,
        );
        if (
          revoked.externalAuthId !== candidate.externalAuthId ||
          revoked.status !== 'revoked'
        ) {
          throw new SupportCommandError(
            'SUPPORT_EVIDENCE_STALE',
            'The sign-in service did not confirm that an invitation was revoked. Review the change again to see what is left.',
          );
        }
      }
    }
    const errorCode =
      inputApply.command.resolution === 'revoke-all'
        ? 'SUPPORT_INVITATION_REVOKED_ALL'
        : 'SUPPORT_INVITATION_PROVEN_NONE';
    if (claimed.status === 'failed' || claimed.status === 'succeeded') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        'This invitation operation has already finished. There is nothing left to resolve.',
      );
    }
    const expectedStatus = claimed.status;
    const failed = await deps.database.transaction().execute(async (tx) => {
      const organization = await lockActiveOrganization(
        tx,
        evidence.context.orgId,
      );
      const retainedInvitation = await lockInvitation(tx, {
        orgId: evidence.context.orgId,
        invitationId: evidence.context.invitationId,
      });
      if (!organization || retainedInvitation?.status !== 'issuing') {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          'This invitation or its organization changed partway through. Review the change again, then apply it.',
        );
      }
      const invitation = await markInvitationFailed(tx, {
        invitationId: evidence.context.invitationId,
        lifecycle: buildStatusChange({
          status: 'failed',
          changedBy: null,
          now: at,
        }),
      });
      if (!invitation) {
        throw new SupportCommandError(
          'SUPPORT_EVIDENCE_STALE',
          INVITATION_CHANGED_WHILE_APPLYING_MESSAGE,
        );
      }
      const operation = await deps.operations.markFailedAfterRecovery(tx, {
        operationId: claimed.id,
        leaseToken: ownerToken,
        expectedStatuses: [expectedStatus],
        errorCode,
        now: at,
      });
      await deps.audits.append(tx, {
        orgId: evidence.context.orgId,
        attribution: supportAttribution(inputApply.operatorRef),
        action: 'support.invitation_resolved',
        resourceType: 'invitation',
        resourceId: evidence.context.invitationId,
        metadata: {
          executionId: inputApply.executionId,
          ticketRef: inputApply.command.ticketRef,
          reasonCode: inputApply.command.reasonCode,
          planHash: inputApply.planHash,
          resolution: inputApply.command.resolution,
          candidateCount: evidence.candidates.length,
          idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
        },
        correlationId: operation.id,
      });
      return operation;
    });
    return {
      action: 'resolve-invitation',
      mode: 'apply',
      resourceId: inputApply.command.resourceId,
      operationId: failed.id,
      status: 'failed',
    };
  }

  const [candidate] = evidence.candidates;
  if (!candidate) {
    // The plan was built against a candidate that is no longer there. That is
    // the same staleness the plan/apply boundary rejects elsewhere.
    throw new SupportCommandError(
      'SUPPORT_EVIDENCE_STALE',
      'The invitation to bind is no longer there. Review the change again, then apply it.',
    );
  }
  const succeeded = await deps.database.transaction().execute(async (tx) => {
    const organization = await lockActiveOrganization(
      tx,
      evidence.context.orgId,
    );
    if (!organization) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        "This invitation's organization is no longer active. Check the organization's status before trying again.",
      );
    }
    const retainedInvitation = await lockInvitation(tx, {
      orgId: evidence.context.orgId,
      invitationId: evidence.context.invitationId,
    });
    if (!retainedInvitation || retainedInvitation.status !== 'issuing') {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        INVITATION_CHANGED_WHILE_APPLYING_MESSAGE,
      );
    }
    const claimed = await deps.operations.claimForProjection(tx, {
      operationId: evidence.operation.id,
      expectedUpdatedAt: evidence.operation.updatedAt,
      leaseToken: ownerToken,
      leaseExpiresAt: new Date(at.getTime() + 2 * 60_000),
      now: at,
    });
    if (!claimed) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        INVITATION_TAKEN_OVER_MESSAGE,
      );
    }
    const invitation = await finalizeInvitationPending(tx, {
      invitationId: evidence.context.invitationId,
      externalAuthId: candidate.externalAuthId,
      expiresAt: candidate.expiresAt,
      issuedAt: candidate.issuedAt,
      role: evidence.role,
      lifecycle: buildStatusChange({
        status: 'pending',
        changedBy: null,
        now: candidate.issuedAt,
      }),
    });
    if (!invitation) {
      throw new SupportCommandError(
        'SUPPORT_EVIDENCE_STALE',
        INVITATION_CHANGED_WHILE_APPLYING_MESSAGE,
      );
    }
    const operation = await deps.operations.markSucceeded(tx, {
      operationId: claimed.id,
      leaseToken: ownerToken,
      changedBy: null,
      now: at,
    });
    await deps.audits.append(tx, {
      orgId: evidence.context.orgId,
      attribution: supportAttribution(inputApply.operatorRef),
      action: 'support.invitation_bound',
      resourceType: 'invitation',
      resourceId: evidence.context.invitationId,
      metadata: {
        executionId: inputApply.executionId,
        ticketRef: inputApply.command.ticketRef,
        reasonCode: inputApply.command.reasonCode,
        planHash: inputApply.planHash,
        idempotencyKeyHash: hashPlan({ key: inputApply.idempotencyKey }),
      },
      correlationId: operation.id,
    });
    return operation;
  });

  return {
    action: 'resolve-invitation',
    mode: 'apply',
    resourceId: inputApply.command.resourceId,
    operationId: succeeded.id,
    status: 'succeeded',
  };
}
