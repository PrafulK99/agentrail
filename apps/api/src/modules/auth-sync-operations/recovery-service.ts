import { createHash } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';

import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  AuthSyncLeaseLostError,
  authSyncOperationLifecycle,
  type AuthSyncOperation,
  type AuthSyncOperationLifecycle,
} from './operation-lifecycle.js';
import { classifyExternalAuthMutationError } from './provider-error-policy.js';
import { lockAndValidateFinalizationResource } from './recovery-finalization.js';
import { scheduleExternalAuthRecovery } from './retry-policy.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  finalizeInvitationPending,
  lockActiveOrganization,
} from '../invitations/repository.js';
import { invitationExpiryFor } from '../invitations/expiry-policy.js';
import type {
  ExternalAuthInvitation,
  IdentityDirectory,
} from '../../ports/external-auth.js';
import { ExternalAuthAdapterError } from '../../ports/external-auth-error.js';
import type { InvitationNotifier } from '../../ports/invitation-notifier.js';
import { InvariantViolationError } from '../../errors/index.js';
import { notifyInvitation } from '../invitations/notify-invitation.js';
import { findInvitationRecoveryContext } from './recovery-repository.js';

import {
  DEFAULT_RETRY_MS,
  LEASE_MS,
  RecoveryEvidenceDriftError,
  RecoveryNeedsOperatorError,
  recoveryAttribution,
  retryDelayMs,
  type AuthSyncRecoverySummary,
  type RecoveredInvitationEmail,
  type RecoveryContext,
} from './recovery-context.js';
import { recoverInvitationAcceptance } from './recover-invitation-acceptance.js';
import { recoverInvitationIssue } from './recover-invitation-issue.js';
import { recoverInvitationResend } from './recover-invitation-resend.js';
import { recoverInvitationRestriction } from './recover-invitation-restriction.js';
import { recoverMembership } from './recover-membership.js';
import { recoverOrganizationRename } from './recover-organization-rename.js';
import { recoverOrganizationSetup } from './recover-organization-setup.js';
import { recoverSupportUserDisable } from './recover-support-user-disable.js';
import {
  websiteSavedEvent,
  type GettingInRequestedPublisher,
} from '../brand-vaults/index.js';

const CLAIM_LIMIT = 50;

export interface AuthSyncOperationRecoveryService {
  claimDueOperations(runKey: string): Promise<string[]>;
  recover(
    operationId: string,
    runKey: string,
  ): Promise<AuthSyncRecoverySummary>;
  /**
   * Emails the recipient of an invitation `recover` finished, named by its
   * summary's `invitationEmail`. Separate from `recover`, so the recovery
   * function can retry a failed send without recovering again.
   */
  emailRecoveredInvitation(email: RecoveredInvitationEmail): Promise<void>;
  /**
   * Asks for getting in for the workspace a setup `recover` activated, named
   * by its summary's `gettingIn`. Separate from `recover` for the same
   * reason as the email.
   */
  askGettingIn(scope: {
    readonly orgId: string;
    readonly workspaceId: string;
  }): Promise<void>;
}

/**
 * Derives this run's lease owner token from its run key.
 *
 * Deterministic on purpose: an Inngest retry of the same run produces the same
 * token, so it reclaims the lease it already holds instead of contending with
 * itself and waiting out `LEASE_MS`. A random token would make every retry
 * look like a different worker.
 *
 * The result is formatted as a UUID because `auth_sync_operations.lease_token`
 * is a `uuid` column: the version nibble is forced to 7 and the variant nibble
 * to 8, and the two hex characters those overwrite are skipped rather than
 * reused, so the remaining 120 bits stay a straight slice of the digest.
 */
function deterministicOwnerToken(runKey: string): string {
  const hex = createHash('sha256').update(runKey).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function createAuthSyncOperationRecoveryService(input: {
  database: DatabaseRuntime['db'];
  externalAuth: IdentityDirectory;
  now?: () => Date;
  createOwnerToken?: (runKey: string) => string;
  jitter?: () => number;
  operations?: AuthSyncOperationLifecycle;
  audits?: AuditWriter;
  invitationNotifier?: InvitationNotifier;
  gettingIn?: GettingInRequestedPublisher;
}): AuthSyncOperationRecoveryService {
  const now = input.now ?? (() => new Date());
  const createOwnerToken = input.createOwnerToken ?? deterministicOwnerToken;
  const jitter = input.jitter ?? Math.random;
  const operations = input.operations ?? authSyncOperationLifecycle;
  const audits = input.audits ?? auditWriter;

  async function renewBeforeProviderCall(
    operation: AuthSyncOperation,
    ownerToken: string,
  ): Promise<AuthSyncOperation> {
    const renewedAt = now();
    return operations.renewLease(input.database, {
      operationId: operation.id,
      leaseToken: ownerToken,
      leaseExpiresAt: new Date(renewedAt.getTime() + LEASE_MS),
      now: renewedAt,
    });
  }

  async function beginProviderWrite(
    operation: AuthSyncOperation,
    ownerToken: string,
    at: Date,
  ): Promise<AuthSyncOperation> {
    if (operation.status === 'pending') {
      return operations.markStarted(input.database, {
        operationId: operation.id,
        leaseToken: ownerToken,
        nextAttemptAt: new Date(at.getTime() + DEFAULT_RETRY_MS),
        now: at,
      });
    }
    if (operation.status === 'in_progress') {
      return operations.markRecoveryMutationStarted(input.database, {
        operationId: operation.id,
        leaseToken: ownerToken,
        expectedStatuses: ['in_progress'],
        nextAttemptAt: new Date(at.getTime() + DEFAULT_RETRY_MS),
        now: at,
      });
    }
    throw new AuthSyncLeaseLostError();
  }

  /**
   * Starts a provider write for an operation that may already have advanced
   * past its first attempt.
   *
   * `beginProviderWrite` fences to `in_progress` because its callers have
   * proven, via `permitsFirstProviderWrite`, that nothing has been sent yet.
   * A recovery retry can legitimately observe `outcome_unknown`, so here the
   * fence is the status actually observed: a concurrent transition makes the
   * conditional update match no row and the write is lost rather than applied
   * over someone else's progress.
   */
  async function resumeProviderWrite(
    operation: AuthSyncOperation,
    ownerToken: string,
    at: Date,
  ): Promise<AuthSyncOperation> {
    if (operation.status === 'succeeded' || operation.status === 'failed') {
      throw new AuthSyncLeaseLostError();
    }
    if (operation.status === 'pending') {
      return operations.markStarted(input.database, {
        operationId: operation.id,
        leaseToken: ownerToken,
        nextAttemptAt: new Date(at.getTime() + DEFAULT_RETRY_MS),
        now: at,
      });
    }
    return operations.markRecoveryMutationStarted(input.database, {
      operationId: operation.id,
      leaseToken: ownerToken,
      expectedStatuses: [operation.status],
      nextAttemptAt: new Date(at.getTime() + DEFAULT_RETRY_MS),
      now: at,
    });
  }

  async function reschedule(
    operation: AuthSyncOperation,
    ownerToken: string,
    delayMs: number,
    errorCode?: string,
  ): Promise<void> {
    const at = now();
    await operations.reschedule(input.database, {
      operationId: operation.id,
      leaseToken: ownerToken,
      ...(errorCode === undefined ? {} : { errorCode }),
      nextAttemptAt: new Date(at.getTime() + delayMs),
      now: at,
    });
  }

  async function fail(
    operation: AuthSyncOperation,
    ownerToken: string,
    errorCode: string,
  ): Promise<void> {
    if (operation.status === 'failed' || operation.status === 'succeeded') {
      throw new AuthSyncLeaseLostError();
    }
    if (operation.status === 'outcome_unknown') {
      await reschedule(operation, ownerToken, DEFAULT_RETRY_MS);
      throw new RecoveryNeedsOperatorError(
        `Recovering a WorkOS change failed: it cannot go ahead (${errorCode}), and an earlier attempt may already have reached WorkOS`,
      );
    }
    const expectedStatus = operation.status;
    const at = now();
    await input.database.transaction().execute(async (tx) => {
      if (!(await lockAndValidateFinalizationResource(tx, operation))) {
        throw new AuthSyncLeaseLostError();
      }
      await operations.markFailedAfterRecovery(tx, {
        operationId: operation.id,
        leaseToken: ownerToken,
        expectedStatuses: [expectedStatus],
        errorCode,
        now: at,
      });
      await audits.append(tx, {
        orgId: operation.orgId,
        attribution: recoveryAttribution(operation),
        action: 'auth_sync.recovery_failed',
        resourceType: operation.resourceType,
        resourceId: operation.resourceId,
        metadata: { errorCode },
        correlationId: operation.id,
      });
    });
  }

  async function finalizeInvitation(
    operation: AuthSyncOperation,
    ownerToken: string,
    context: NonNullable<
      Awaited<ReturnType<typeof findInvitationRecoveryContext>>
    >,
    invitation: ExternalAuthInvitation,
  ): Promise<void> {
    const role = context.role;
    const at = now();
    await input.database.transaction().execute(async (tx) => {
      const organization = await lockActiveOrganization(tx, context.orgId);
      if (!organization) throw new AuthSyncLeaseLostError();
      const finalized = await finalizeInvitationPending(tx, {
        invitationId: context.invitationId,
        externalAuthId: invitation.externalAuthId,
        expiresAt: invitationExpiryFor(invitation.issuedAt),
        issuedAt: invitation.issuedAt,
        role,
        lifecycle: buildStatusChange({
          status: 'pending',
          changedBy: null,
          now: invitation.issuedAt,
        }),
      });
      if (!finalized && context.status !== 'pending') {
        throw new AuthSyncLeaseLostError();
      }
      await operations.markSucceeded(tx, {
        operationId: operation.id,
        leaseToken: ownerToken,
        changedBy: null,
        now: at,
      });
      await audits.append(tx, {
        orgId: context.orgId,
        attribution: recoveryAttribution(operation),
        action: 'invitation.issue_recovered',
        resourceType: 'invitation',
        resourceId: context.invitationId,
        metadata: { previousStatus: context.status, nextStatus: 'pending' },
        correlationId: operation.id,
      });
    });
  }

  async function finalizeOperation(
    operation: AuthSyncOperation,
    ownerToken: string,
    auditAction: string,
  ): Promise<void> {
    const at = now();
    await input.database.transaction().execute(async (tx) => {
      if (!(await lockAndValidateFinalizationResource(tx, operation))) {
        throw new AuthSyncLeaseLostError();
      }
      await operations.markSucceeded(tx, {
        operationId: operation.id,
        leaseToken: ownerToken,
        changedBy: null,
        now: at,
      });
      await audits.append(tx, {
        orgId: operation.orgId,
        attribution: recoveryAttribution(operation),
        action: auditAction,
        resourceType: operation.resourceType,
        resourceId: operation.resourceId,
        metadata: { outcome: 'converged' },
        correlationId: operation.id,
      });
    });
  }

  // The plumbing every command shares, bound once. Each command's own guards,
  // provider convergence, and persisted outcomes live in its own module.
  const deps: RecoveryContext = {
    database: input.database,
    externalAuth: input.externalAuth,
    operations,
    audits,
    now,
    jitter,
    invitationNotifier: input.invitationNotifier,
    gettingIn: input.gettingIn,
    renewBeforeProviderCall,
    beginProviderWrite,
    resumeProviderWrite,
    reschedule,
    fail,
    finalizeInvitation,
    finalizeOperation,
  };

  async function recover(
    operationId: string,
    runKey: string,
  ): Promise<AuthSyncRecoverySummary> {
    const ownerToken = createOwnerToken(runKey);
    const operation = await operations.findById(input.database, operationId);
    if (
      !operation ||
      operation.leaseToken !== ownerToken ||
      !operation.leaseExpiresAt ||
      operation.leaseExpiresAt <= now()
    ) {
      return { operationId, outcome: 'lease_lost' };
    }

    try {
      // Exhaustive over AuthSyncAction: adding an action without a recovery
      // path is a compile error here, not an operation that silently
      // reschedules forever.
      switch (operation.action) {
        case 'invitation_issue':
          return await recoverInvitationIssue(deps, operation, ownerToken);
        case 'organization_rename':
          return await recoverOrganizationRename(deps, operation, ownerToken);
        case 'organization_setup':
          return await recoverOrganizationSetup(deps, operation, ownerToken);
        case 'membership_activate':
        case 'membership_promote':
        case 'membership_demote':
        case 'membership_deactivate':
          return await recoverMembership(
            deps,
            operation,
            operation.action,
            ownerToken,
          );
        case 'invitation_decline':
        case 'invitation_revoke':
          return await recoverInvitationRestriction(
            deps,
            operation,
            ownerToken,
          );
        case 'invitation_accept':
          return await recoverInvitationAcceptance(deps, operation, ownerToken);
        case 'invitation_resend':
          return await recoverInvitationResend(deps, operation, ownerToken);
        case 'user_disable':
          return await recoverSupportUserDisable(deps, operation, ownerToken);
      }
    } catch (error) {
      if (error instanceof AuthSyncLeaseLostError) {
        return { operationId, outcome: 'lease_lost' };
      }
      if (error instanceof RecoveryNeedsOperatorError) {
        return { operationId, outcome: 'operator_required', error };
      }
      if (error instanceof RecoveryEvidenceDriftError) {
        await reschedule(operation, ownerToken, DEFAULT_RETRY_MS);
        return { operationId, outcome: 'operator_required', error };
      }
      if (error instanceof ExternalAuthAdapterError) {
        const disposition = classifyExternalAuthMutationError(error, {
          retryAfterMs: retryDelayMs(operation, jitter),
        });
        if (
          disposition.type === 'terminal' ||
          error.kind === 'contract_mismatch'
        ) {
          if (operation.status === 'pending' && operation.attemptCount === 0) {
            const failureAt = now();
            const current = await operations.findById(
              input.database,
              operation.id,
            );
            if (
              !current ||
              current.leaseToken !== ownerToken ||
              !current.leaseExpiresAt ||
              current.leaseExpiresAt <= failureAt ||
              (current.status !== 'pending' &&
                (current.status !== 'in_progress' ||
                  current.attemptCount !== 1))
            ) {
              return { operationId, outcome: 'lease_lost' };
            }
            try {
              await fail(current, ownerToken, disposition.errorCode);
            } catch (failureError) {
              if (failureError instanceof AuthSyncLeaseLostError) {
                return { operationId, outcome: 'lease_lost' };
              }
              throw failureError;
            }
            return { operationId, outcome: 'failed' };
          }
          await reschedule(operation, ownerToken, DEFAULT_RETRY_MS);
          return {
            operationId,
            outcome: 'operator_required',
            error: new RecoveryNeedsOperatorError(
              'Recovering a WorkOS change failed: WorkOS refused it, and an earlier attempt may already have reached WorkOS',
              { cause: error },
            ),
          };
        }
        const current = await operations.findById(input.database, operation.id);
        if (current?.status === 'in_progress') {
          const retryAt = now();
          await scheduleExternalAuthRecovery({
            database: input.database,
            operations,
            operation: current,
            leaseToken: ownerToken,
            disposition,
            now: retryAt,
          });
        } else {
          await reschedule(
            operation,
            ownerToken,
            disposition.retryAfterMs,
            disposition.errorCode,
          );
        }
        return { operationId, outcome: 'rescheduled' };
      }
      throw error;
    }
  }

  return {
    async claimDueOperations(runKey) {
      const at = now();
      const ownerToken = createOwnerToken(runKey);
      const claimed = await input.database.transaction().execute((tx) =>
        operations.claimDueOperations(tx, {
          now: at,
          limit: CLAIM_LIMIT,
          ownerToken,
          leaseExpiresAt: new Date(at.getTime() + LEASE_MS),
        }),
      );
      return claimed.map(({ id }) => id);
    },
    recover,
    async emailRecoveredInvitation(email) {
      // `recover` names an email only where this service has a notifier.
      if (!input.invitationNotifier) {
        throw new InvariantViolationError(
          `Recovery named an email for invitation ${email.invitationId}, but no invitation notifier is configured`,
        );
      }
      await notifyInvitation(
        { database: input.database, notifier: input.invitationNotifier },
        email,
      );
    },
    async askGettingIn(scope) {
      // `recover` names a scope only where this service has a publisher.
      if (!input.gettingIn) {
        throw new InvariantViolationError(
          'Recovery named a workspace to get in to, but no getting-in publisher is configured',
        );
      }
      await input.gettingIn.publish(websiteSavedEvent(scope));
    },
  };
}
