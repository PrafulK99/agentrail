import type { InvitationCreateRequest } from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import { isExpectedReplayAccessDenial } from '../auth-sync-operations/idempotency-replay.js';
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
import { expireInvitationsWithAudit } from './expire-invitations.js';
import { notifyInvitation } from './notify-invitation.js';
import {
  finalizeInvitationPending,
  findActiveMemberByEmail,
  findInvitationById,
  findLiveInvitationByEmail,
  insertIssuingInvitation,
  lockActiveOrganization,
  markInvitationFailed,
} from './repository.js';
import {
  hashInvitationRequest,
  INVITATION_RESOURCE,
  invitationResponse,
  pendingInvitationOperation,
  redactedInvitationOperation,
  INVITATION_CHANGED_MESSAGE,
  INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE,
} from './invitation-response.js';
import type {
  InvitationCreateOutcome,
  InvitationWorkflowContext,
} from './service-types.js';
import {
  ALREADY_A_MEMBER_MESSAGE,
  OPEN_INVITATION_EXISTS_MESSAGE,
} from '../../errors/conflict-messages.js';

const INVITATION_ISSUED = 'invitation.issued';
const INVITATION_ISSUE_REQUESTED = 'invitation.issue_requested';
const INVITATION_FAILED = 'invitation.failed';
const INVITATION_NOT_SENT_MESSAGE =
  'This invitation could not be sent. Try again, or contact support if it keeps happening.';

export async function issueInvitation(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  request: InvitationCreateRequest,
  idempotencyKey: string,
): Promise<InvitationCreateOutcome> {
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
  const email = normalizeEmail(request.email);
  const replayCandidate = await operations.findReplayCandidate(database, {
    action: 'invitation_issue',
    attribution: identity.attribution,
    idempotencyKey,
  });
  if (replayCandidate) {
    const replay = await operations.findReplay(database, {
      orgId,
      action: 'invitation_issue',
      resourceType: INVITATION_RESOURCE,
      resourceId: replayCandidate.resourceId,
      attribution: identity.attribution,
      idempotencyKey,
      requestHash: hashInvitationRequest({ orgId, email, role: request.role }),
      leaseToken: 'replay-probe',
      leaseExpiresAt: now(),
      now: now(),
    });
    if (!replay)
      throw new ConflictError(INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE);
    try {
      const access = await accessContext.requireOrganization(
        database,
        identity.principal,
        orgId,
      );
      accessContext.requireAdmin(access);
    } catch (error) {
      if (!isExpectedReplayAccessDenial(error)) throw error;
      return {
        kind: 'replayed',
        operation: redactedInvitationOperation(replay),
      };
    }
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
    const replayCandidate = await operations.findReplayCandidate(tx, {
      action: 'invitation_issue',
      attribution: identity.attribution,
      idempotencyKey,
    });
    if (replayCandidate) {
      const invitation = await findInvitationById(
        tx,
        replayCandidate.resourceId,
      );
      if (!invitation)
        throw new ConflictError(INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE);
      const operation = await operations.findReplay(tx, {
        orgId,
        action: 'invitation_issue',
        resourceType: INVITATION_RESOURCE,
        resourceId: invitation.id,
        attribution: identity.attribution,
        idempotencyKey,
        requestHash: hashInvitationRequest({
          orgId,
          email,
          role: request.role,
        }),
        leaseToken: owner.token,
        leaseExpiresAt: owner.expiresAt,
        now: changedAt,
      });
      if (!operation)
        throw new ConflictError(INVITATION_EARLIER_TRY_INCOMPLETE_MESSAGE);
      return { invitation, organization, operation };
    }
    await expireInvitationsWithAudit(tx, {
      orgId,
      now: changedAt,
      audits,
    });
    if (await findActiveMemberByEmail(tx, { orgId, email })) {
      throw new ConflictError(ALREADY_A_MEMBER_MESSAGE);
    }
    if (await findLiveInvitationByEmail(tx, { orgId, email })) {
      throw new ConflictError(OPEN_INVITATION_EXISTS_MESSAGE);
    }
    const invitation = await insertIssuingInvitation(tx, {
      orgId,
      email,
      role: request.role,
      invitedBy: identity.userId,
      now: changedAt,
    });
    const operation = await operations.reserveOperation(tx, {
      orgId,
      action: 'invitation_issue',
      resourceType: INVITATION_RESOURCE,
      resourceId: invitation.id,
      attribution: identity.attribution,
      idempotencyKey,
      requestHash: hashInvitationRequest({
        orgId,
        email,
        role: request.role,
      }),
      leaseToken: owner.token,
      leaseExpiresAt: owner.expiresAt,
      now: now(),
    });
    await audits.append(tx, {
      orgId,
      attribution: identity.attribution,
      action: INVITATION_ISSUE_REQUESTED,
      resourceType: INVITATION_RESOURCE,
      resourceId: invitation.id,
      metadata: { nextStatus: 'issuing', role: request.role },
      correlationId: operation.id,
    });
    return { invitation, organization, operation };
  });
  if (reserved.operation.status === 'succeeded') {
    return {
      kind: 'created',
      invitation: invitationResponse(reserved.invitation, reserved.operation),
    };
  }
  if (reserved.operation.status === 'failed') {
    throw new TerminalThirdPartyError(INVITATION_NOT_SENT_MESSAGE);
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
    const created = await externalAuth.createInvitation({
      externalOrgId: reserved.organization.externalAuthOrgId,
      email,
      role: request.role,
      inviterExternalUserId: identity.principal.authority.externalAuthUserId,
      expiresInDays: INVITATION_VALIDITY_DAYS,
    });
    const expectedExpiry = invitationExpiryFor(created.issuedAt);
    if (
      created.externalOrgId !== reserved.organization.externalAuthOrgId ||
      normalizeEmail(created.email) !== email ||
      created.role !== request.role ||
      created.status !== 'pending' ||
      !externalExpiryMatchesPolicy(created.issuedAt, created.expiresAt)
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    const finalized = await database.transaction().execute(async (tx) => {
      await lockActiveOrganization(tx, orgId);
      const invitation = await finalizeInvitationPending(tx, {
        invitationId: reserved.invitation.id,
        externalAuthId: created.externalAuthId,
        expiresAt: expectedExpiry,
        issuedAt: created.issuedAt,
        role: request.role,
        lifecycle: buildStatusChange({
          status: 'pending',
          changedBy: identity.userId,
          now: created.issuedAt,
        }),
      });
      if (!invitation) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
      const succeeded = await operations.markSucceeded(tx, {
        operationId: operation.id,
        leaseToken: owner.token,
        changedBy: identity.userId,
        now: now(),
      });
      await audits.append(tx, {
        orgId,
        attribution: identity.attribution,
        action: INVITATION_ISSUED,
        resourceType: INVITATION_RESOURCE,
        resourceId: invitation.id,
        metadata: {
          previousStatus: 'issuing',
          nextStatus: 'pending',
          role: request.role,
        },
        correlationId: succeeded.id,
      });
      return { invitation, operation: succeeded };
    });
    const notificationDelivery = await notifyInvitation(
      { database, notifier },
      {
        orgId,
        invitationId: finalized.invitation.id,
        recipientEmail: finalized.invitation.email,
        acceptanceUrl: created.acceptanceUrl,
      },
    );
    return {
      kind: 'created',
      invitation: invitationResponse(
        finalized.invitation,
        finalized.operation,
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
        const failed = await markInvitationFailed(tx, {
          invitationId: reserved.invitation.id,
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
        if (failed) {
          await audits.append(tx, {
            orgId,
            attribution: identity.attribution,
            action: INVITATION_FAILED,
            resourceType: INVITATION_RESOURCE,
            resourceId: failed.id,
            metadata: {
              previousStatus: 'issuing',
              nextStatus: 'failed',
            },
            correlationId: operation.id,
          });
        }
      });
      throw new TerminalThirdPartyError(INVITATION_NOT_SENT_MESSAGE, {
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
