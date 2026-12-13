import type { MembershipRoleUpdateRequest } from '@agentrail/contracts';

import type { IdentityContext } from '../../access/access-context-service.js';
import { classifyExternalAuthMutationError } from '../auth-sync-operations/provider-error-policy.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  TerminalThirdPartyError,
  recordNotFound,
} from '../../errors/index.js';
import { isExpectedReplayAccessDenial } from '../auth-sync-operations/idempotency-replay.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import {
  findMemberResponse,
  lockActiveOrganization,
  lockMembership,
  updateMembershipRole as persistMembershipRole,
} from './repository.js';
import {
  hashMembershipRequest,
  MEMBERSHIP_RESOURCE,
  membershipMutationResponse,
  pendingMembershipOperation,
  redactedMembershipOperation,
  MEMBER_CHANGED_MESSAGE,
} from './membership-response.js';
import { demoteMembership } from './restrict-membership.js';
import { isReplayedOperationResponse } from './service-types.js';
import type {
  MembershipRoleUpdateOutcome,
  MembershipWorkflowContext,
} from './service-types.js';

const MEMBERSHIP_PROMOTED = 'membership.promoted';
const ADMIN_ROLE_NOT_GIVEN_MESSAGE =
  'This member could not be made an Admin. Try again, or contact support if it keeps happening.';

export async function updateMembershipRole(
  context: MembershipWorkflowContext,
  identity: IdentityContext,
  orgId: string,
  membershipId: string,
  request: MembershipRoleUpdateRequest,
  idempotencyKey: string,
): Promise<MembershipRoleUpdateOutcome> {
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
  const replay = await operations.findReplay(database, {
    orgId,
    action:
      request.role === 'admin' ? 'membership_promote' : 'membership_demote',
    resourceType: MEMBERSHIP_RESOURCE,
    resourceId: membershipId,
    attribution: identity.attribution,
    idempotencyKey,
    requestHash: hashMembershipRequest(
      request.role === 'admin'
        ? { membershipId, role: 'admin' }
        : { membershipId, mode: 'demote' },
    ),
    leaseToken: 'replay-probe',
    leaseExpiresAt: now(),
    now: now(),
  });
  if (replay) {
    try {
      await context.authorizeAdmin(identity, orgId);
    } catch (error) {
      if (!isExpectedReplayAccessDenial(error)) throw error;
      return {
        kind: 'replayed',
        operation: redactedMembershipOperation(replay),
      };
    }
    if (request.role === 'admin') {
      if (replay.status === 'failed') {
        throw new TerminalThirdPartyError(ADMIN_ROLE_NOT_GIVEN_MESSAGE);
      }
      if (replay.status !== 'succeeded') {
        return {
          kind: 'pending',
          operation: pendingMembershipOperation(replay),
        };
      }
    }
    return {
      kind: 'updated',
      membership: await membershipMutationResponse(
        context,
        membershipId,
        replay,
      ),
    };
  }
  await context.authorizeAdmin(identity, orgId);
  if (request.role === 'member') {
    const demoted = await demoteMembership(
      context,
      identity,
      orgId,
      membershipId,
      idempotencyKey,
    );
    return isReplayedOperationResponse(demoted)
      ? { kind: 'replayed', operation: demoted }
      : { kind: 'updated', membership: demoted };
  }
  const owner = createLease();
  const reserved = await database.transaction().execute(async (tx) => {
    const access = await context.accessContext.requireOrganizationForMutation(
      tx,
      identity.principal,
      orgId,
    );
    context.accessContext.requireAdmin(access);
    const target = await lockMembership(tx, { orgId, membershipId });
    if (!target) throw recordNotFound('member');
    const operationInput = {
      orgId,
      action: 'membership_promote',
      resourceType: MEMBERSHIP_RESOURCE,
      resourceId: target.id,
      attribution: identity.attribution,
      idempotencyKey,
      requestHash: hashMembershipRequest({ membershipId, role: 'admin' }),
      leaseToken: owner.token,
      leaseExpiresAt: owner.expiresAt,
      now: now(),
    } as const;
    const replay = await operations.findReplay(tx, operationInput);
    if (replay) return { target, operation: replay };
    if (target.status !== 'active' || target.role !== 'member') {
      throw new ConflictError(
        'Only an active member who is not already an Admin can be made an Admin.',
      );
    }
    return {
      target,
      operation: await operations.reserveOperation(tx, operationInput),
    };
  });
  if (reserved.operation.status === 'succeeded') {
    return {
      kind: 'updated',
      membership: await membershipMutationResponse(
        context,
        membershipId,
        reserved.operation,
      ),
    };
  }
  const current = await findMemberResponse(database, membershipId);
  if (!current || current.org_id !== orgId) throw recordNotFound('member');
  let running = await markStarted(reserved.operation, owner.token);
  try {
    running = await renew(running, owner.token);
    const external = await externalAuth.updateMembership({
      externalMembershipId: current.external_auth_id,
      role: 'admin',
    });
    if (
      external.externalAuthId !== current.external_auth_id ||
      external.externalUserId !== current.user_external_auth_id ||
      external.externalOrgId !== identity.principal.externalAuthOrgId ||
      external.role !== 'admin' ||
      external.status !== 'active'
    ) {
      throw new ExternalAuthAdapterError('contract_mismatch');
    }
    await database.transaction().execute(async (tx) => {
      const changedAt = now();
      await lockActiveOrganization(tx, orgId);
      const changed = await persistMembershipRole(tx, {
        orgId,
        membershipId,
        from: 'member',
        to: 'admin',
        lifecycle: buildStatusChange({
          status: 'active',
          changedBy: identity.userId,
          now: changedAt,
        }),
      });
      if (!changed) throw new ConflictError(MEMBER_CHANGED_MESSAGE);
      running = await operations.markSucceeded(tx, {
        operationId: running.id,
        leaseToken: owner.token,
        changedBy: identity.userId,
        now: changedAt,
      });
      await audits.append(tx, {
        orgId,
        attribution: identity.attribution,
        action: MEMBERSHIP_PROMOTED,
        resourceType: MEMBERSHIP_RESOURCE,
        resourceId: membershipId,
        metadata: { previousRole: 'member', nextRole: 'admin' },
        correlationId: running.id,
      });
    });
  } catch (error) {
    if (!(error instanceof ExternalAuthAdapterError)) throw error;
    const disposition = classifyExternalAuthMutationError(error, {
      retryAfterMs: 60_000,
    });
    if (disposition.type === 'terminal') {
      running = await operations.markFailed(database, {
        operationId: running.id,
        leaseToken: owner.token,
        errorCode: disposition.errorCode,
        changedBy: identity.userId,
        now: now(),
      });
      throw new TerminalThirdPartyError(ADMIN_ROLE_NOT_GIVEN_MESSAGE, {
        cause: error,
      });
    } else {
      running = await scheduleRecovery(running, owner.token, disposition);
      return {
        kind: 'pending',
        operation: pendingMembershipOperation(running),
      };
    }
  }
  return {
    kind: 'updated',
    membership: await membershipMutationResponse(
      context,
      membershipId,
      running,
    ),
  };
}
