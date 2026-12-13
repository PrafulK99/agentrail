import type { IdentityContext } from '../../access/access-context-service.js';
import {
  authSyncOperationPendingResponse,
  authSyncOperationResponse,
} from '../auth-sync-operations/operation-response.js';
import {
  assertReplayMatches,
  isExpectedReplayAccessDenial,
} from '../auth-sync-operations/idempotency-replay.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { normalizeEmail } from '../../domain/normalize-email.js';
import { ConflictError, TerminalThirdPartyError } from '../../errors/index.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import {
  externalExpiryMatchesPolicy,
  INVITATION_VALIDITY_DAYS,
  invitationExpiryFor,
} from './expiry-policy.js';
import { requireConfirmedInvitationRevocation } from './external-invitation-validation.js';
import { notifyInvitation } from './notify-invitation.js';
import {
  finalizeInvitationPending,
  findInvitationSuperseding,
  insertIssuingInvitation,
  lockInvitation,
  markInvitationFailed,
  transitionInvitation,
} from './repository.js';
import {
  hashInvitationRequest,
  INVITATION_RESOURCE,
  invitationResponse,
  pendingInvitationOperation,
  INVITATION_CHANGED_MESSAGE,
  INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE,
  INVITATION_NOT_FOUND_MESSAGE,
} from './invitation-response.js';
import type {
  InvitationResendOutcome,
  InvitationWorkflowContext,
} from './service-types.js';

const INVITATION_RESENT = 'invitation.resent';
const INVITATION_REVOKED = 'invitation.revoked';
const INVITATION_RESEND_REQUESTED = 'invitation.resend_requested';
const INVITATION_NOT_RESENT_MESSAGE =
  'This invitation could not be resent. Try again, or contact support if it keeps happening.';
const INVITATION_NOT_RESENDABLE_MESSAGE =
  'This invitation can no longer be resent. Send a new invitation instead.';

export async function resendInvitation(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  invitationId: string,
  idempotencyKey: string,
): Promise<InvitationResendOutcome> {
  const {
    database,
    externalAuth,
    notifier,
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
    action: 'invitation_resend',
    attribution: identity.attribution,
    idempotencyKey,
  });
  if (replay) {
    assertReplayMatches(replay, {
      orgId,
      action: 'invitation_resend',
      resourceType: INVITATION_RESOURCE,
      resourceId: invitationId,
      requestHash: hashInvitationRequest({ invitationId }),
    });
    try {
      const access = await accessContext.requireOrganization(
        database,
        identity.principal,
        orgId,
      );
      accessContext.requireAdmin(access);
    } catch (error) {
      if (!isExpectedReplayAccessDenial(error)) throw error;
      return { kind: 'replayed', operation: authSyncOperationResponse(replay) };
    }
    if (replay.status === 'failed') {
      throw new TerminalThirdPartyError(INVITATION_NOT_RESENT_MESSAGE);
    }
    if (replay.status !== 'succeeded') {
      return {
        kind: 'pending',
        operation: authSyncOperationPendingResponse(replay),
      };
    }
    const fresh = await findInvitationSuperseding(database, invitationId);
    if (!fresh)
      throw new ConflictError(INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE);
    return { kind: 'created', invitation: invitationResponse(fresh, replay) };
  }
  const access = await accessContext.requireOrganization(
    database,
    identity.principal,
    orgId,
  );
  accessContext.requireAdmin(access);
  const owner = createLease();
  const reserved = await database.transaction().execute(async (tx) => {
    const changedAt = now();
    const organization = await accessContext.requireOrganizationForMutation(
      tx,
      identity.principal,
      orgId,
    );
    accessContext.requireAdmin(organization);
    const oldInvitation = await lockInvitation(tx, { orgId, invitationId });
    if (!oldInvitation) {
      throw new ConflictError(INVITATION_NOT_FOUND_MESSAGE);
    }
    const operationInput = {
      orgId,
      action: 'invitation_resend',
      resourceType: INVITATION_RESOURCE,
      resourceId: oldInvitation.id,
      attribution: identity.attribution,
      idempotencyKey,
      requestHash: hashInvitationRequest({ invitationId }),
      leaseToken: owner.token,
      leaseExpiresAt: owner.expiresAt,
      now: changedAt,
    } as const;
    const replay = await operations.findReplay(tx, operationInput);
    if (replay) {
      const fresh = await findInvitationSuperseding(tx, oldInvitation.id);
      if (!fresh)
        throw new ConflictError(INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE);
      return { oldInvitation, fresh, organization, operation: replay };
    }
    if (oldInvitation.status !== 'pending' || !oldInvitation.external_auth_id) {
      throw new ConflictError(INVITATION_NOT_RESENDABLE_MESSAGE);
    }
    if (oldInvitation.expires_at && oldInvitation.expires_at <= changedAt) {
      const expired = await transitionInvitation(tx, {
        invitationId,
        from: 'pending',
        lifecycle: buildStatusChange({
          status: 'expired',
          changedBy: null,
          now: changedAt,
        }),
      });
      if (!expired) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
      await audits.append(tx, {
        orgId,
        attribution: {
          caller: { type: 'system', ref: 'invitation_expiry_projection' },
          authorityUserId: null,
          authenticationMode: 'system',
        },
        action: 'invitation.expired',
        resourceType: INVITATION_RESOURCE,
        resourceId: expired.id,
        metadata: { previousStatus: 'pending', nextStatus: 'expired' },
        correlationId: null,
      });
      return { expired: true as const };
    }
    const revoked = await transitionInvitation(tx, {
      invitationId,
      from: 'pending',
      lifecycle: buildStatusChange({
        status: 'revoked',
        changedBy: identity.userId,
        now: changedAt,
      }),
    });
    if (!revoked) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
    const fresh = await insertIssuingInvitation(tx, {
      orgId,
      email: oldInvitation.email,
      role: oldInvitation.role,
      invitedBy: identity.userId,
      supersedesInvitationId: oldInvitation.id,
      now: changedAt,
    });
    const operation = await operations.reserveOperation(tx, operationInput);
    await audits.append(tx, {
      orgId,
      attribution: identity.attribution,
      action: INVITATION_REVOKED,
      resourceType: INVITATION_RESOURCE,
      resourceId: oldInvitation.id,
      metadata: {
        previousStatus: 'pending',
        nextStatus: 'revoked',
        reason: 'superseded',
      },
      correlationId: operation.id,
    });
    await audits.append(tx, {
      orgId,
      attribution: identity.attribution,
      action: INVITATION_RESEND_REQUESTED,
      resourceType: INVITATION_RESOURCE,
      resourceId: fresh.id,
      metadata: { nextStatus: 'issuing' },
      correlationId: operation.id,
    });
    return {
      expired: false as const,
      oldInvitation,
      fresh,
      organization,
      operation,
    };
  });
  if ('expired' in reserved && reserved.expired) {
    throw new ConflictError(
      'This invitation has expired. Send a new invitation instead.',
    );
  }
  if (reserved.operation.status === 'succeeded') {
    return {
      kind: 'created',
      invitation: invitationResponse(reserved.fresh, reserved.operation),
    };
  }
  if (reserved.operation.leaseToken !== owner.token) {
    return {
      kind: 'pending',
      operation: pendingInvitationOperation(reserved.operation),
    };
  }
  let operation = await markStarted(reserved.operation, owner.token);
  try {
    operation = await renew(operation, owner.token);
    // Reservation only admits a pending invitation the provider already holds,
    // but that proof does not survive onto `reserved`.
    const oldExternalAuthId = reserved.oldInvitation.external_auth_id;
    if (!oldExternalAuthId) {
      throw new ConflictError(INVITATION_NOT_RESENDABLE_MESSAGE);
    }
    const revoked = await externalAuth.revokeInvitation(oldExternalAuthId);
    requireConfirmedInvitationRevocation(revoked, {
      externalAuthId: oldExternalAuthId,
      externalOrgId: reserved.organization.externalAuthOrgId,
      email: reserved.oldInvitation.email,
      role: reserved.oldInvitation.role,
    });
    operation = await renew(operation, owner.token);
    const created = await externalAuth.createInvitation({
      externalOrgId: reserved.organization.externalAuthOrgId,
      email: reserved.fresh.email,
      role: reserved.fresh.role,
      inviterExternalUserId: identity.principal.authority.externalAuthUserId,
      expiresInDays: INVITATION_VALIDITY_DAYS,
    });
    const expectedExpiry = invitationExpiryFor(created.issuedAt);
    if (
      created.status !== 'pending' ||
      created.externalOrgId !== reserved.organization.externalAuthOrgId ||
      normalizeEmail(created.email) !== reserved.fresh.email ||
      created.role !== reserved.fresh.role ||
      !externalExpiryMatchesPolicy(created.issuedAt, created.expiresAt)
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    const finalized = await database.transaction().execute(async (tx) => {
      const invitation = await finalizeInvitationPending(tx, {
        invitationId: reserved.fresh.id,
        externalAuthId: created.externalAuthId,
        expiresAt: expectedExpiry,
        issuedAt: created.issuedAt,
        role: reserved.fresh.role,
        lifecycle: buildStatusChange({
          status: 'pending',
          changedBy: identity.userId,
          now: created.issuedAt,
        }),
      });
      if (!invitation) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
      operation = await operations.markSucceeded(tx, {
        operationId: operation.id,
        leaseToken: owner.token,
        changedBy: identity.userId,
        now: now(),
      });
      await audits.append(tx, {
        orgId,
        attribution: identity.attribution,
        action: INVITATION_RESENT,
        resourceType: INVITATION_RESOURCE,
        resourceId: invitation.id,
        metadata: { previousStatus: 'issuing', nextStatus: 'pending' },
        correlationId: operation.id,
      });
      return invitation;
    });
    const notificationDelivery = await notifyInvitation(
      { database, notifier },
      {
        orgId,
        invitationId: finalized.id,
        recipientEmail: finalized.email,
        acceptanceUrl: created.acceptanceUrl,
      },
    );
    return {
      kind: 'created',
      invitation: invitationResponse(
        finalized,
        operation,
        notificationDelivery,
      ),
    };
  } catch (error) {
    if (!(error instanceof ExternalAuthAdapterError)) throw error;
    const disposition = classifyExternalAuthMutationError(error, {
      retryAfterMs: 60_000,
    });
    if (disposition.type === 'terminal') {
      await database.transaction().execute(async (tx) => {
        const failedAt = now();
        await markInvitationFailed(tx, {
          invitationId: reserved.fresh.id,
          lifecycle: buildStatusChange({
            status: 'failed',
            changedBy: identity.userId,
            now: failedAt,
          }),
        });
        await operations.markFailed(tx, {
          operationId: operation.id,
          leaseToken: owner.token,
          errorCode: disposition.errorCode,
          changedBy: identity.userId,
          now: failedAt,
        });
      });
      throw new TerminalThirdPartyError(INVITATION_NOT_RESENT_MESSAGE, {
        cause: error,
      });
    }
    operation = await scheduleRecovery(operation, owner.token, disposition);
    return {
      kind: 'pending',
      operation: pendingInvitationOperation(operation),
    };
  }
}
