import { randomUUID } from 'node:crypto';

import { accessContextService } from '../../access/access-context-service.js';
import { authSyncOperationLifecycle } from '../auth-sync-operations/operation-lifecycle.js';
import { scheduleExternalAuthRecovery } from '../auth-sync-operations/retry-policy.js';
import { auditWriter } from '../../audit/audit-writer.js';
import { listOrganizationMemberships } from './membership-read-service.js';
import { listPeople } from './people-service.js';
import { leaveOrganization, removeMembership } from './restrict-membership.js';
import type {
  MembershipService,
  MembershipServiceDependencies,
  MembershipWorkflowContext,
} from './service-types.js';
import { updateMembershipRole } from './update-membership-role.js';

const LEASE_DURATION_MS = 30_000;
const RECOVERY_DELAY_MS = 60_000;

export type { MembershipService } from './service-types.js';

export function createMembershipService({
  database,
  externalAuth,
  operations = authSyncOperationLifecycle,
  audits = auditWriter,
  accessContext = accessContextService,
  now = () => new Date(),
  randomUuid = randomUUID,
  reportFailure,
}: MembershipServiceDependencies): MembershipService {
  const context: MembershipWorkflowContext = {
    database,
    externalAuth,
    operations,
    audits,
    accessContext,
    now,
    randomUuid,
    reportFailure,
    authorizeAdmin: async (identity, orgId) => {
      const access = await accessContext.requireOrganization(
        database,
        identity.principal,
        orgId,
      );
      accessContext.requireAdmin(access);
    },
    createLease: () => {
      const at = now();
      return {
        token: randomUuid(),
        expiresAt: new Date(at.getTime() + LEASE_DURATION_MS),
      };
    },
    markStarted: (operation, leaseToken) => {
      const at = now();
      return operations.markStarted(database, {
        operationId: operation.id,
        leaseToken,
        nextAttemptAt: new Date(at.getTime() + RECOVERY_DELAY_MS),
        now: at,
      });
    },
    scheduleRecovery: (operation, leaseToken, disposition) => {
      const at = now();
      return scheduleExternalAuthRecovery({
        database,
        operations,
        operation,
        leaseToken,
        disposition,
        now: at,
      });
    },
    renew: (operation, leaseToken) => {
      const at = now();
      return operations.renewLease(database, {
        operationId: operation.id,
        leaseToken,
        leaseExpiresAt: new Date(at.getTime() + LEASE_DURATION_MS),
        now: at,
      });
    },
  };

  return {
    listPeople: (identity, orgId, query) =>
      listPeople(context, identity, orgId, query),
    list: (identity, orgId, query) =>
      listOrganizationMemberships(context, identity, orgId, query),
    updateRole: (identity, orgId, membershipId, request, idempotencyKey) =>
      updateMembershipRole(
        context,
        identity,
        orgId,
        membershipId,
        request,
        idempotencyKey,
      ),
    remove: (identity, orgId, membershipId, idempotencyKey) =>
      removeMembership(context, identity, orgId, membershipId, idempotencyKey),
    leave: (identity, orgId, idempotencyKey) =>
      leaveOrganization(context, identity, orgId, idempotencyKey),
  };
}
