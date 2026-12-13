import type { InvitationAcceptanceRequest } from '@agentrail/contracts';
import { DatabaseUnavailableError } from '@agentrail/db';

import type { IdentityContext } from '../../access/access-context-service.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import type { AuthSyncOperation } from '../auth-sync-operations/operation-lifecycle.js';
import {
  authSyncOperationPendingResponse,
  authSyncOperationResponse,
} from '../auth-sync-operations/operation-response.js';
import { assertReplayMatches } from '../auth-sync-operations/idempotency-replay.js';
import { encodeTimestampIdCursor } from '../../domain/keyset-cursor.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import { normalizeEmail } from '../../domain/normalize-email.js';
import { CHANGE_IN_PROGRESS_MESSAGE } from '../../errors/conflict-messages.js';
import { isPostgreSqlError } from '../../errors/database-error.js';
import { ConflictError, TerminalThirdPartyError } from '../../errors/index.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type { ExternalAuthInvitation } from '../../ports/external-auth.js';
import { requireConfirmedInvitationAcceptance } from './external-invitation-validation.js';
import {
  findAcceptanceContext,
  findInvitationByExternalAuthId,
  findMemberResponse,
  findMembershipByUser,
  findUser,
  listAcceptanceWorkspaces,
  lockActiveOrganization,
  lockInvitation,
  lockMembershipByUser,
  transitionInvitation,
  upsertAcceptedMembership,
} from './repository.js';
import {
  hashInvitationRequest,
  INVITATION_RESOURCE,
  InvitationAccountMismatchError,
  type InvitationRow,
  invitationSummary,
  pendingInvitationOperation,
  translateAcceptanceLookupFailure,
  INVITATION_CHANGED_MESSAGE,
  INVITATION_NOT_ACCEPTABLE_MESSAGE,
} from './invitation-response.js';
import type {
  InvitationAcceptOutcome,
  InvitationWorkflowContext,
} from './service-types.js';
import { organizationCapabilities } from '../../domain/organization-capabilities.js';

const CONTEXT_WORKSPACE_PAGE_SIZE = 50;
const INVITATION_ACCEPTED = 'invitation.accepted';
const MEMBERSHIP_CREATED = 'membership.created';
const MEMBERSHIP_REACTIVATED = 'membership.reactivated';
const INVITATION_NOT_ACCEPTED_MESSAGE =
  'This invitation could not be accepted, so you have not joined. Ask an Admin to send a new invitation.';

async function buildAcceptanceResult(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  invitation: InvitationRow,
  membershipId: string,
  operation: AuthSyncOperation,
): Promise<InvitationAcceptOutcome> {
  const [member, acceptanceContext, contextWorkspaceRows] = await Promise.all([
    findMemberResponse(context.database, membershipId),
    findAcceptanceContext(context.database, {
      orgId: invitation.org_id,
      userId: identity.userId,
    }),
    listAcceptanceWorkspaces(context.database, {
      orgId: invitation.org_id,
      limit: CONTEXT_WORKSPACE_PAGE_SIZE + 1,
    }),
  ]);
  if (!member || !acceptanceContext) {
    throw new ConflictError(
      'This invitation was accepted, but the organization could not be loaded. Reload the page to continue.',
    );
  }
  const contextWorkspacePage = contextWorkspaceRows.slice(
    0,
    CONTEXT_WORKSPACE_PAGE_SIZE,
  );
  const lastContextWorkspace = contextWorkspacePage.at(-1);
  return {
    kind: 'accepted',
    acceptance: {
      invitation: invitationSummary(invitation),
      membership: {
        id: member.id,
        orgId: member.org_id,
        userId: member.user_id,
        email: member.email,
        role: member.role,
        status: member.status,
        createdAt: member.created_at.toISOString(),
      },
      context: {
        organization: {
          id: acceptanceContext.org_id,
          name: acceptanceContext.org_name,
        },
        role: acceptanceContext.role,
        journeyAlertEmails: acceptanceContext.journey_alert_emails,
        capabilities: await organizationCapabilities(
          context.database,
          acceptanceContext.org_id,
        ),
        workspace: {
          id: acceptanceContext.workspace_id,
          orgId: acceptanceContext.org_id,
          name: acceptanceContext.workspace_name,
          websiteUrl: acceptanceContext.website_url,
          normalizedDomain: acceptanceContext.normalized_domain,
        },
        workspaces: {
          items: contextWorkspacePage.map((row) => ({
            id: row.id,
            orgId: row.org_id,
            name: row.name,
            websiteUrl: row.website_url,
            normalizedDomain: row.normalized_domain,
          })),
          nextCursor:
            contextWorkspaceRows.length > CONTEXT_WORKSPACE_PAGE_SIZE &&
            lastContextWorkspace
              ? encodeTimestampIdCursor('workspaces', {
                  createdAt: lastContextWorkspace.created_at,
                  id: lastContextWorkspace.id,
                })
              : null,
        },
      },
      authSync: 'converged',
      operationId: operation.id,
    },
  };
}

export async function acceptInvitation(
  context: InvitationWorkflowContext,
  identity: IdentityContext,
  request: InvitationAcceptanceRequest,
  idempotencyKey: string,
): Promise<InvitationAcceptOutcome> {
  const {
    database,
    externalAuth,
    operations,
    audits,
    now,
    createLease,
    markStarted,
    scheduleRecovery,
    renew,
  } = context;
  let externalInvitation: ExternalAuthInvitation;
  try {
    externalInvitation = await externalAuth.getInvitationByToken(request.token);
  } catch (error) {
    return translateAcceptanceLookupFailure(error);
  }
  const localInvitation = await findInvitationByExternalAuthId(
    database,
    externalInvitation.externalAuthId,
  );
  let externalUser;
  try {
    externalUser = await externalAuth.getUser(
      identity.principal.authority.externalAuthUserId,
    );
  } catch (error) {
    return translateAcceptanceLookupFailure(error);
  }
  const localUser = await findUser(database, identity.userId);
  if (
    !localUser ||
    !localInvitation ||
    !externalUser.emailVerified ||
    normalizeEmail(externalUser.email) !== localUser.email ||
    normalizeEmail(externalInvitation.email) !== localUser.email ||
    localInvitation.email !== localUser.email
  ) {
    throw new InvitationAccountMismatchError();
  }
  const replay = await operations.findReplayCandidate(database, {
    action: 'invitation_accept',
    attribution: identity.attribution,
    idempotencyKey,
  });
  if (replay) {
    assertReplayMatches(replay, {
      orgId: localInvitation.org_id,
      action: 'invitation_accept',
      resourceType: INVITATION_RESOURCE,
      resourceId: localInvitation.id,
      requestHash: hashInvitationRequest({ invitationId: localInvitation.id }),
    });
    if (replay.status === 'failed') {
      throw new TerminalThirdPartyError(INVITATION_NOT_ACCEPTED_MESSAGE);
    }
    if (replay.status !== 'succeeded') {
      return {
        kind: 'pending',
        operation: authSyncOperationPendingResponse(replay),
      };
    }
    const membership = await findMembershipByUser(database, {
      orgId: localInvitation.org_id,
      userId: identity.userId,
    });
    if (membership?.status !== 'active') {
      return { kind: 'replayed', operation: authSyncOperationResponse(replay) };
    }
    return buildAcceptanceResult(
      context,
      identity,
      localInvitation,
      membership.id,
      replay,
    );
  }
  const runWithRetryableLockTimeout = async <T>(
    work: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (isPostgreSqlError(error) && error.code === '55P03') {
        throw new DatabaseUnavailableError(CHANGE_IN_PROGRESS_MESSAGE);
      }
      throw error;
    }
  };
  const owner = createLease();
  const reserved = await runWithRetryableLockTimeout(() =>
    database.transaction().execute(async (tx) => {
      const organization = await lockActiveOrganization(
        tx,
        localInvitation.org_id,
      );
      const retainedMembership = await lockMembershipByUser(tx, {
        orgId: localInvitation.org_id,
        userId: identity.userId,
      });
      const row = await lockInvitation(tx, {
        orgId: localInvitation.org_id,
        invitationId: localInvitation.id,
      });
      if (!row) throw new ConflictError(INVITATION_NOT_ACCEPTABLE_MESSAGE);
      const operationInput = {
        orgId: row.org_id,
        action: 'invitation_accept',
        resourceType: INVITATION_RESOURCE,
        resourceId: row.id,
        attribution: identity.attribution,
        idempotencyKey,
        requestHash: hashInvitationRequest({ invitationId: row.id }),
        leaseToken: owner.token,
        leaseExpiresAt: owner.expiresAt,
        now: now(),
      } as const;
      const replay = await operations.findReplay(tx, operationInput);
      if (replay) return { row, retainedMembership, operation: replay };
      if (
        row.status !== 'pending' ||
        !row.expires_at ||
        row.expires_at <= now() ||
        externalInvitation.status !== 'pending' ||
        externalInvitation.externalOrgId !== organization?.external_auth_id ||
        externalInvitation.role !== row.role
      ) {
        throw new ConflictError(INVITATION_NOT_ACCEPTABLE_MESSAGE);
      }
      if (retainedMembership?.status === 'active') {
        throw new ConflictError(
          'You are already a member of this organization.',
        );
      }
      const operation = await operations.reserveOperation(tx, operationInput);
      return { row, retainedMembership, operation };
    }),
  );
  if (reserved.operation.status === 'succeeded') {
    if (!reserved.retainedMembership) {
      throw new ConflictError(
        'This invitation was already accepted, but you are no longer a member. Ask an Admin to send a new invitation.',
      );
    }
    return buildAcceptanceResult(
      context,
      identity,
      reserved.row,
      reserved.retainedMembership.id,
      reserved.operation,
    );
  }
  let operation = await markStarted(reserved.operation, owner.token);
  try {
    operation = await renew(operation, owner.token);
    const accepted = await externalAuth.acceptInvitation(
      externalInvitation.externalAuthId,
    );
    // An accepted invitation the provider reports without an organization
    // cannot be converged into a membership. That is the same contract failure
    // the membership checks below raise, surfaced at the first point it is
    // observable instead of being asserted past.
    const externalOrgId = externalInvitation.externalOrgId;
    if (!externalOrgId) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    requireConfirmedInvitationAcceptance(accepted, {
      externalAuthId: externalInvitation.externalAuthId,
      externalOrgId,
      email: reserved.row.email,
      role: reserved.row.role,
    });
    operation = await renew(operation, owner.token);
    const memberships = await externalAuth.listMemberships({
      externalOrgId,
      externalUserId: identity.principal.authority.externalAuthUserId,
      statuses: ['active', 'inactive', 'pending'],
    });
    const [externalMembership] = memberships;
    if (
      memberships.length !== 1 ||
      !externalMembership ||
      externalMembership.status !== 'active' ||
      externalMembership.externalOrgId !== externalOrgId ||
      externalMembership.externalUserId !==
        identity.principal.authority.externalAuthUserId ||
      externalMembership.role !== reserved.row.role
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    let finalized: { invitation: InvitationRow; membership: { id: string } };
    try {
      finalized = await database.transaction().execute(async (tx) => {
        const acceptedAt = now();
        await lockActiveOrganization(tx, reserved.row.org_id);
        const invitation = await transitionInvitation(tx, {
          invitationId: reserved.row.id,
          from: 'pending',
          lifecycle: buildStatusChange({
            status: 'accepted',
            changedBy: identity.userId,
            now: acceptedAt,
          }),
        });
        if (!invitation) throw new ConflictError(INVITATION_CHANGED_MESSAGE);
        const membership = await upsertAcceptedMembership(tx, {
          externalAuthId: externalMembership.externalAuthId,
          orgId: invitation.org_id,
          userId: identity.userId,
          role: invitation.role,
          now: acceptedAt,
          lifecycle: buildStatusChange({
            status: 'active',
            changedBy: identity.userId,
            now: acceptedAt,
          }),
        });
        operation = await operations.markSucceeded(tx, {
          operationId: operation.id,
          leaseToken: owner.token,
          changedBy: identity.userId,
          now: acceptedAt,
        });
        await audits.append(tx, {
          orgId: invitation.org_id,
          attribution: identity.attribution,
          action: INVITATION_ACCEPTED,
          resourceType: INVITATION_RESOURCE,
          resourceId: invitation.id,
          metadata: { previousStatus: 'pending', nextStatus: 'accepted' },
          correlationId: operation.id,
        });
        await audits.append(tx, {
          orgId: invitation.org_id,
          attribution: identity.attribution,
          action: reserved.retainedMembership
            ? MEMBERSHIP_REACTIVATED
            : MEMBERSHIP_CREATED,
          resourceType: 'membership',
          resourceId: membership.id,
          metadata: {
            previousStatus: reserved.retainedMembership?.status ?? null,
            nextStatus: 'active',
            role: membership.role,
          },
          correlationId: operation.id,
        });
        return { invitation, membership };
      });
    } catch (error) {
      // WorkOS already accepted the invitation; if local finalization hit a
      // transient org lock timeout, hand back 202 pending so the UI follows
      // operation recovery instead of clearing the acceptance flow.
      if (isPostgreSqlError(error) && error.code === '55P03') {
        return {
          kind: 'pending',
          operation: authSyncOperationPendingResponse(operation),
        };
      }
      throw error;
    }
    return buildAcceptanceResult(
      context,
      identity,
      finalized.invitation,
      finalized.membership.id,
      operation,
    );
  } catch (error) {
    if (!(error instanceof ExternalAuthAdapterError)) throw error;
    const disposition = classifyExternalAuthMutationError(error, {
      retryAfterMs: 60_000,
    });
    if (disposition.type === 'terminal') {
      await operations.markFailed(database, {
        operationId: operation.id,
        leaseToken: owner.token,
        errorCode: disposition.errorCode,
        changedBy: identity.userId,
        now: now(),
      });
      throw new TerminalThirdPartyError(INVITATION_NOT_ACCEPTED_MESSAGE, {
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
