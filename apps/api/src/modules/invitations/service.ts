import { randomUUID } from 'node:crypto';

import { noopInvitationNotifier } from '../../adapters/notifications/noop-invitation-notifier.js';
import { accessContextService } from '../../access/access-context-service.js';
import { authSyncOperationLifecycle } from '../auth-sync-operations/operation-lifecycle.js';
import { scheduleExternalAuthRecovery } from '../auth-sync-operations/retry-policy.js';
import { auditWriter } from '../../audit/audit-writer.js';
import { acceptInvitation } from './accept-invitation.js';
import { issueInvitation } from './issue-invitation.js';
import { createInvitationReadService } from './invitation-read-service.js';
import { declineInvitation, revokeInvitation } from './restrict-invitation.js';
import { resendInvitation } from './resend-invitation.js';
import type {
  InvitationService,
  InvitationServiceDependencies,
  InvitationWorkflowContext,
} from './service-types.js';

const LEASE_DURATION_MS = 30_000;
const RECOVERY_DELAY_MS = 60_000;

export type { InvitationService } from './service-types.js';

export function createInvitationService({
  database,
  externalAuth,
  notifier = noopInvitationNotifier,
  operations = authSyncOperationLifecycle,
  audits = auditWriter,
  accessContext = accessContextService,
  now = () => new Date(),
  randomUuid = randomUUID,
}: InvitationServiceDependencies): InvitationService {
  const context: InvitationWorkflowContext = {
    database,
    externalAuth,
    notifier,
    operations,
    audits,
    accessContext,
    now,
    randomUuid,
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
  const readService = createInvitationReadService(context);

  return {
    ...readService,
    create: (identity, orgId, request, idempotencyKey) =>
      issueInvitation(context, identity, orgId, request, idempotencyKey),
    accept: (identity, request, idempotencyKey) =>
      acceptInvitation(context, identity, request, idempotencyKey),
    decline: (identity, invitationId, idempotencyKey) =>
      declineInvitation(context, identity, invitationId, idempotencyKey),
    revoke: (identity, orgId, invitationId, idempotencyKey) =>
      revokeInvitation(context, identity, orgId, invitationId, idempotencyKey),
    resend: (identity, orgId, invitationId, idempotencyKey) =>
      resendInvitation(context, identity, orgId, invitationId, idempotencyKey),
  };
}
