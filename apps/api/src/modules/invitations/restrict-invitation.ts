import type { IdentityContext } from '../../access/access-context-service.js';
import { authSyncOperationResponse } from '../auth-sync-operations/operation-response.js';
import {
  assertReplayMatches,
  isExpectedReplayAccessDenial,
} from '../auth-sync-operations/idempotency-replay.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { ConflictError, recordNotFound } from '../../errors/index.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import { requireConfirmedInvitationRevocation } from './external-invitation-validation.js';
import {
  findInvitationById,
  findInvitationByIdAndEmail,
  findUser,
  lockActiveOrganization,
  lockActiveUser,
  lockInvitation,
  transitionInvitation,
} from './repository.js';
import {
  hashInvitationRequest,
  INVITATION_RESOURCE,
  InvitationAccountMismatchError,
  invitationResponse,
  INVITATION_CHANGED_MESSAGE,
} from './invitation-response.js';
import type {
  InvitationRestrictionOutcome,
  InvitationWorkflowContext,
} from './service-types.js';

const INVITATION_DECLINED = 'invitation.declined';
const INVITATION_REVOKED = 'invitation.revoked';
const INVITATION_EXPIRED = 'invitation.expired';
const INVITATION_EXPIRY_ACTOR = 'invitation_expiry_projection';

interface RestrictInvitationInput {
  identity: IdentityContext;
  orgId: string;
  invitationId: string;
  idempotencyKey: string;
  action: 'invitation_decline' | 'invitation_revoke';
  targetStatus: 'declined' | 'revoked';
  auditAction: string;
  requireAdmin: boolean;
}

async function restrictInvitation(
  context: InvitationWorkflowContext,
  input: RestrictInvitationInput,
): Promise<InvitationRestrictionOutcome> {
  const {
    database,
    externalAuth,
    operations,
    audits,
    accessContext,
    now,
    createLease,
    markStarted,
    scheduleRecovery,
    renew,
  } = context;
  const replay = await operations.findReplayCandidate(database, {
    action: input.action,
    attribution: input.identity.attribution,
    idempotencyKey: input.idempotencyKey,
  });
  if (replay) {
    assertReplayMatches(replay, {
      orgId: input.orgId,
      action: input.action,
      resourceType: INVITATION_RESOURCE,
      resourceId: input.invitationId,
      requestHash: hashInvitationRequest({
        invitationId: input.invitationId,
        action: input.action,
      }),
    });
    if (input.requireAdmin) {
      try {
        const access = await accessContext.requireOrganization(
          database,
          input.identity.principal,
          input.orgId,
        );
        accessContext.requireAdmin(access);
      } catch (error) {
        if (!isExpectedReplayAccessDenial(error)) throw error;
        return {
          kind: 'replayed',
          operation: authSyncOperationResponse(replay),
        };
      }
    }
    const row = await findInvitationById(database, input.invitationId);
    if (!row) {
      return { kind: 'replayed', operation: authSyncOperationResponse(replay) };
    }
    return { kind: 'restricted', invitation: invitationResponse(row, replay) };
  }
  if (input.requireAdmin) {
    const access = await accessContext.requireOrganization(
      database,
      input.identity.principal,
      input.orgId,
    );
    accessContext.requireAdmin(access);
  }
  const owner = createLease();
  const reserved = await database.transaction().execute(async (tx) => {
    const changedAt = now();
    let actor: Awaited<ReturnType<typeof lockActiveUser>>;
    let externalOrgId: string;
    if (input.requireAdmin) {
      const access = await accessContext.requireOrganizationForMutation(
        tx,
        input.identity.principal,
        input.orgId,
      );
      accessContext.requireAdmin(access);
      externalOrgId = access.externalAuthOrgId;
    } else {
      actor = await lockActiveUser(tx, input.identity.userId);
      const organization = await lockActiveOrganization(tx, input.orgId);
      if (!organization?.external_auth_id) throw recordNotFound('invitation');
      externalOrgId = organization.external_auth_id;
    }
    const row = await lockInvitation(tx, {
      orgId: input.orgId,
      invitationId: input.invitationId,
    });
    if (!row) throw recordNotFound('invitation');
    if (!input.requireAdmin && (!actor || row.email !== actor.email)) {
      throw new InvitationAccountMismatchError();
    }
    const operationInput = {
      orgId: input.orgId,
      action: input.action,
      resourceType: INVITATION_RESOURCE,
      resourceId: row.id,
      attribution: input.identity.attribution,
      idempotencyKey: input.idempotencyKey,
      requestHash: hashInvitationRequest({
        invitationId: row.id,
        action: input.action,
      }),
      leaseToken: owner.token,
      leaseExpiresAt: owner.expiresAt,
      now: changedAt,
    } as const;
    const replay = await operations.findReplay(tx, operationInput);
    if (replay)
      return {
        expired: false as const,
        row,
        operation: replay,
        externalOrgId,
      };
    if (
      row.status === 'pending' &&
      row.expires_at !== null &&
      row.expires_at <= changedAt
    ) {
      const expired = await transitionInvitation(tx, {
        invitationId: row.id,
        from: 'pending',
        lifecycle: buildStatusChange({
          status: 'expired',
          changedBy: null,
          now: changedAt,
        }),
      });
      if (!expired) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
      await audits.append(tx, {
        orgId: input.orgId,
        attribution: {
          caller: { type: 'system', ref: INVITATION_EXPIRY_ACTOR },
          authorityUserId: null,
          authenticationMode: 'system',
        },
        action: INVITATION_EXPIRED,
        resourceType: INVITATION_RESOURCE,
        resourceId: expired.id,
        metadata: { previousStatus: 'pending', nextStatus: 'expired' },
        correlationId: null,
      });
      return { expired: true as const };
    }
    if (row.status !== 'pending' || !row.expires_at) {
      throw new ConflictError(
        'This invitation is no longer open, so it cannot be changed.',
      );
    }
    const operation = await operations.reserveOperation(tx, operationInput);
    const changed = await transitionInvitation(tx, {
      invitationId: row.id,
      from: 'pending',
      lifecycle: buildStatusChange({
        status: input.targetStatus,
        changedBy: input.identity.userId,
        now: changedAt,
      }),
    });
    if (!changed) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
    await audits.append(tx, {
      orgId: input.orgId,
      attribution: input.identity.attribution,
      action: input.auditAction,
      resourceType: INVITATION_RESOURCE,
      resourceId: row.id,
      metadata: {
        previousStatus: 'pending',
        nextStatus: input.targetStatus,
      },
      correlationId: operation.id,
    });
    return {
      expired: false as const,
      row: changed,
      operation,
      externalOrgId,
    };
  });
  if (reserved.expired) {
    throw new ConflictError(
      'This invitation has already expired, so it cannot be changed.',
    );
  }
  if (reserved.operation.status === 'succeeded') {
    return {
      kind: 'restricted',
      invitation: invitationResponse(reserved.row, reserved.operation),
    };
  }
  if (reserved.operation.leaseToken !== owner.token) {
    return {
      kind: 'restricted',
      invitation: invitationResponse(reserved.row, reserved.operation),
    };
  }
  let operation = await markStarted(reserved.operation, owner.token);
  try {
    if (!reserved.row.external_auth_id) {
      throw new ConflictError(
        'This invitation is still being sent. Wait a moment, then try again.',
      );
    }
    operation = await renew(operation, owner.token);
    const revoked = await externalAuth.revokeInvitation(
      reserved.row.external_auth_id,
    );
    requireConfirmedInvitationRevocation(revoked, {
      externalAuthId: reserved.row.external_auth_id,
      externalOrgId: reserved.externalOrgId,
      email: reserved.row.email,
      role: reserved.row.role,
    });
    operation = await operations.markSucceeded(database, {
      operationId: operation.id,
      leaseToken: owner.token,
      changedBy: input.identity.userId,
      now: now(),
    });
  } catch (error) {
    if (!(error instanceof ExternalAuthAdapterError)) throw error;
    const disposition = classifyExternalAuthMutationError(error, {
      retryAfterMs: 60_000,
    });
    if (disposition.type === 'terminal') {
      operation = await operations.markFailed(database, {
        operationId: operation.id,
        leaseToken: owner.token,
        errorCode: disposition.errorCode,
        changedBy: input.identity.userId,
        now: now(),
      });
    } else {
      operation = await scheduleRecovery(operation, owner.token, disposition);
    }
  }
  const reopened = await findInvitationById(database, input.invitationId);
  if (!reopened) throw recordNotFound('invitation');
  return {
    kind: 'restricted',
    invitation: invitationResponse(reopened, operation),
  };
}

export async function declineInvitation(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  invitationId: string,
  idempotencyKey: string,
): Promise<InvitationRestrictionOutcome> {
  const actor = await findUser(context.database, identity.userId);
  if (!actor) throw recordNotFound('invitation');
  const row = await findInvitationByIdAndEmail(context.database, {
    invitationId,
    email: actor.email,
  });
  if (!row) throw recordNotFound('invitation');
  return restrictInvitation(context, {
    identity,
    orgId: row.org_id,
    invitationId,
    idempotencyKey,
    action: 'invitation_decline',
    targetStatus: 'declined',
    auditAction: INVITATION_DECLINED,
    requireAdmin: false,
  });
}

export function revokeInvitation(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  invitationId: string,
  idempotencyKey: string,
): Promise<InvitationRestrictionOutcome> {
  return restrictInvitation(context, {
    identity,
    orgId,
    invitationId,
    idempotencyKey,
    action: 'invitation_revoke',
    targetStatus: 'revoked',
    auditAction: INVITATION_REVOKED,
    requireAdmin: true,
  });
}
