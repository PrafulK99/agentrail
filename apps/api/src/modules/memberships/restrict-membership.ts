import type {
  AuthSyncOperationResponse,
  LeaveOrganizationResponse,
  OrganizationMembershipMutationResponse,
} from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import { isExpectedReplayAccessDenial } from '../auth-sync-operations/idempotency-replay.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import { encodeTimestampIdCursor } from '../../domain/keyset-cursor.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  NotFoundError,
  recordNotFound,
} from '../../errors/index.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import {
  countEffectiveAdmins,
  deactivateMembership,
  findDefaultContext,
  findMemberResponse,
  findMembershipByUser,
  listContextWorkspaces,
  lockMembership,
  updateMembershipRole,
} from './repository.js';
import {
  hashMembershipRequest,
  LastAdminRequiredError,
  MEMBERSHIP_RESOURCE,
  membershipMutationResponse,
  redactedMembershipOperation,
  MEMBER_CHANGED_MESSAGE,
} from './membership-response.js';
import { isReplayedOperationResponse } from './service-types.js';
import type {
  MembershipLeaveOutcome,
  MembershipRemovalOutcome,
  MembershipWorkflowContext,
} from './service-types.js';
import { organizationCapabilities } from '../../domain/organization-capabilities.js';

const MEMBERSHIP_DEMOTED = 'membership.demoted';
const MEMBERSHIP_REMOVED = 'membership.removed';
const MEMBERSHIP_LEFT = 'membership.left';
const CONTEXT_WORKSPACE_PAGE_SIZE = 50;

type RestrictionMode = 'demote' | 'remove' | 'leave';

interface RestrictMembershipInput {
  identity: IdentityContext;
  orgId: string;
  membershipId: string;
  idempotencyKey: string;
  mode: RestrictionMode;
}

async function deriveNextContext(
  context: MembershipWorkflowContext,
  userId: string,
): Promise<LeaveOrganizationResponse['nextContext']> {
  const target = await findDefaultContext(context.database, userId);
  if (!target) return null;
  const rows = await listContextWorkspaces(context.database, {
    orgId: target.orgId,
    limit: CONTEXT_WORKSPACE_PAGE_SIZE + 1,
  });
  const page = rows.slice(0, CONTEXT_WORKSPACE_PAGE_SIZE);
  const last = page.at(-1);
  return {
    organization: {
      id: target.orgId,
      name: target.orgName,
    },
    role: target.role,
    journeyAlertEmails: target.journeyAlertEmails,
    capabilities: await organizationCapabilities(
      context.database,
      target.orgId,
    ),
    workspace: {
      id: target.workspaceId,
      orgId: target.orgId,
      name: target.workspaceName,
      websiteUrl: target.websiteUrl,
      normalizedDomain: target.normalizedDomain,
    },
    workspaces: {
      items: page.map((row) => ({
        id: row.id,
        orgId: row.orgId,
        name: row.name,
        websiteUrl: row.websiteUrl,
        normalizedDomain: row.normalizedDomain,
      })),
      nextCursor:
        rows.length > CONTEXT_WORKSPACE_PAGE_SIZE && last
          ? encodeTimestampIdCursor('workspaces', {
              createdAt: last.createdAt,
              id: last.id,
            })
          : null,
    },
  };
}

async function restrictMembership(
  context: MembershipWorkflowContext,
  input: RestrictMembershipInput,
): Promise<OrganizationMembershipMutationResponse | AuthSyncOperationResponse> {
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
    reportFailure,
  } = context;
  const action =
    input.mode === 'demote' ? 'membership_demote' : 'membership_deactivate';
  const replay = await operations.findReplay(database, {
    orgId: input.orgId,
    action,
    resourceType: MEMBERSHIP_RESOURCE,
    resourceId: input.membershipId,
    attribution: input.identity.attribution,
    idempotencyKey: input.idempotencyKey,
    requestHash: hashMembershipRequest({
      membershipId: input.membershipId,
      mode: input.mode,
    }),
    leaseToken: 'replay-probe',
    leaseExpiresAt: now(),
    now: now(),
  });
  if (replay) {
    if (input.mode === 'leave') {
      return redactedMembershipOperation(replay);
    }
    try {
      await context.authorizeAdmin(input.identity, input.orgId);
    } catch (error) {
      if (!isExpectedReplayAccessDenial(error)) throw error;
      return redactedMembershipOperation(replay);
    }
    return membershipMutationResponse(context, input.membershipId, replay);
  }
  if (input.mode !== 'leave') {
    await context.authorizeAdmin(input.identity, input.orgId);
  } else {
    await context.accessContext.requireOrganization(
      database,
      input.identity.principal,
      input.orgId,
    );
  }
  const owner = createLease();
  const reserved = await database.transaction().execute(async (tx) => {
    const changedAt = now();
    const access = await context.accessContext.requireOrganizationForMutation(
      tx,
      input.identity.principal,
      input.orgId,
    );
    if (input.mode !== 'leave') context.accessContext.requireAdmin(access);
    const target = await lockMembership(tx, {
      orgId: input.orgId,
      membershipId: input.membershipId,
    });
    if (!target) throw recordNotFound('member');
    const operationInput = {
      orgId: input.orgId,
      action,
      resourceType: MEMBERSHIP_RESOURCE,
      resourceId: target.id,
      attribution: input.identity.attribution,
      idempotencyKey: input.idempotencyKey,
      requestHash: hashMembershipRequest({
        membershipId: target.id,
        mode: input.mode,
      }),
      leaseToken: owner.token,
      leaseExpiresAt: owner.expiresAt,
      now: changedAt,
    } as const;
    const replay = await operations.findReplay(tx, operationInput);
    if (replay) return { target, operation: replay };
    if (target.status !== 'active') throw recordNotFound('member');
    if (input.mode === 'leave' && target.user_id !== input.identity.userId) {
      throw recordNotFound('member');
    }
    if (input.mode === 'demote' && target.user_id === input.identity.userId) {
      throw new ConflictError(
        'You cannot remove your own Admin role. Ask another Admin to change it.',
      );
    }
    if (input.mode === 'remove' && target.user_id === input.identity.userId) {
      throw new ConflictError(
        'You cannot remove yourself. Leave the organization instead.',
      );
    }
    if (
      target.role === 'admin' &&
      (await countEffectiveAdmins(tx, input.orgId)) <= 1
    ) {
      throw new LastAdminRequiredError();
    }
    const operation = await operations.reserveOperation(tx, operationInput);
    const changed =
      input.mode === 'demote'
        ? await updateMembershipRole(tx, {
            orgId: input.orgId,
            membershipId: target.id,
            from: 'admin',
            to: 'member',
            lifecycle: buildStatusChange({
              status: 'active',
              changedBy: input.identity.userId,
              now: changedAt,
            }),
          })
        : await deactivateMembership(tx, {
            orgId: input.orgId,
            membershipId: target.id,
            lifecycle: buildStatusChange({
              status: 'inactive',
              changedBy: input.identity.userId,
              now: changedAt,
            }),
          });
    if (!changed) throw new ConflictError(MEMBER_CHANGED_MESSAGE);
    await audits.append(tx, {
      orgId: input.orgId,
      attribution: input.identity.attribution,
      action:
        input.mode === 'demote'
          ? MEMBERSHIP_DEMOTED
          : input.mode === 'leave'
            ? MEMBERSHIP_LEFT
            : MEMBERSHIP_REMOVED,
      resourceType: MEMBERSHIP_RESOURCE,
      resourceId: target.id,
      metadata:
        input.mode === 'demote'
          ? { previousRole: 'admin', nextRole: 'member' }
          : { previousStatus: 'active', nextStatus: 'inactive' },
      correlationId: operation.id,
    });
    return { target, operation };
  });
  if (reserved.operation.status === 'succeeded') {
    return membershipMutationResponse(
      context,
      input.membershipId,
      reserved.operation,
    );
  }
  let operation = await markStarted(reserved.operation, owner.token);
  try {
    const providerTarget = await findMemberResponse(
      database,
      reserved.target.id,
    );
    if (!providerTarget) throw recordNotFound('member');
    operation = await renew(operation, owner.token);
    const external =
      input.mode === 'demote'
        ? await externalAuth.updateMembership({
            externalMembershipId: reserved.target.external_auth_id,
            role: 'member',
          })
        : await externalAuth.deactivateMembership(
            reserved.target.external_auth_id,
          );
    if (
      external.externalAuthId !== reserved.target.external_auth_id ||
      external.externalUserId !== providerTarget.user_external_auth_id ||
      external.externalOrgId !== input.identity.principal.externalAuthOrgId ||
      (input.mode === 'demote' &&
        (external.role !== 'member' || external.status !== 'active')) ||
      (input.mode !== 'demote' && external.status !== 'inactive')
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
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
      reportFailure(error);
    } else {
      operation = await scheduleRecovery(operation, owner.token, disposition);
    }
  }
  return membershipMutationResponse(context, input.membershipId, operation);
}

export function demoteMembership(
  context: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  membershipId: string,
  idempotencyKey: string,
): Promise<OrganizationMembershipMutationResponse | AuthSyncOperationResponse> {
  return restrictMembership(context, {
    identity,
    orgId,
    membershipId,
    idempotencyKey,
    mode: 'demote',
  });
}

export async function removeMembership(
  context: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  membershipId: string,
  idempotencyKey: string,
): Promise<MembershipRemovalOutcome> {
  const removed = await restrictMembership(context, {
    identity,
    orgId,
    membershipId,
    idempotencyKey,
    mode: 'remove',
  });
  return isReplayedOperationResponse(removed)
    ? { kind: 'replayed', operation: removed }
    : { kind: 'removed', membership: removed };
}

export async function leaveOrganization(
  context: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  idempotencyKey: string,
): Promise<MembershipLeaveOutcome> {
  const membership = await findMembershipByUser(context.database, {
    orgId,
    userId: identity.userId,
  });
  if (!membership) {
    throw new NotFoundError(
      'This organization does not exist or you are not a member of it.',
    );
  }
  const mutation = await restrictMembership(context, {
    identity,
    orgId,
    membershipId: membership.id,
    idempotencyKey,
    mode: 'leave',
  });
  if (isReplayedOperationResponse(mutation)) {
    return { kind: 'replayed', operation: mutation };
  }
  return {
    kind: 'left',
    result: {
      ...mutation,
      nextContext: await deriveNextContext(context, identity.userId),
    },
  };
}
