import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';

import {
  externalExpiryMatchesPolicy,
  INVITATION_EVIDENCE_MATCH_WINDOW_MS,
} from '../invitations/expiry-policy.js';

import type {
  AuditAttribution,
  AuditWriter,
} from '../../audit/audit-writer.js';
import type {
  ExternalAuthInvitation,
  IdentityDirectory,
} from '../../ports/external-auth.js';
import type { InvitationNotifier } from '../../ports/invitation-notifier.js';
import type {
  AuthSyncOperation,
  AuthSyncOperationLifecycle,
} from './operation-lifecycle.js';
import type { findInvitationRecoveryContext } from './recovery-repository.js';
import type { GettingInRequestedPublisher } from '../brand-vaults/index.js';

export type InvitationRecoveryContext = NonNullable<
  Awaited<ReturnType<typeof findInvitationRecoveryContext>>
>;

/**
 * The dependencies and lifecycle operations every recovery command shares.
 *
 * Only genuinely identical plumbing lives here -- lease renewal, the
 * provider-write fences, rescheduling, failing, and finalization. Each
 * command's own guards, provider convergence, and persisted outcomes stay in
 * its own module: two commands whose helpers merely look alike do not share
 * one.
 */
export interface RecoveryContext {
  readonly database: DatabaseRuntime['db'];
  readonly externalAuth: IdentityDirectory;
  readonly operations: AuthSyncOperationLifecycle;
  readonly audits: AuditWriter;
  readonly now: () => Date;
  readonly jitter: () => number;
  /**
   * Emails an invitation recovery finishes. Absent where WorkOS emails
   * invitations itself (`AUTH_EMAIL_SENDER=workos`), which it does when it
   * creates one, whoever asked.
   */
  readonly invitationNotifier: InvitationNotifier | undefined;
  /**
   * Asks for getting in once a recovered setup activates the workspace. Absent only in tests that build no brand discovery.
   */
  readonly gettingIn: GettingInRequestedPublisher | undefined;

  /** Extends the lease immediately before a provider call. */
  readonly renewBeforeProviderCall: (
    operation: AuthSyncOperation,
    ownerToken: string,
  ) => Promise<AuthSyncOperation>;

  /**
   * Fences to `in_progress` for an operation whose caller has proven, via
   * `permitsFirstProviderWrite`, that nothing has been sent yet.
   */
  readonly beginProviderWrite: (
    operation: AuthSyncOperation,
    ownerToken: string,
    at: Date,
  ) => Promise<AuthSyncOperation>;

  /**
   * Fences on the status actually observed, for an operation that may already
   * have advanced past its first attempt.
   */
  readonly resumeProviderWrite: (
    operation: AuthSyncOperation,
    ownerToken: string,
    at: Date,
  ) => Promise<AuthSyncOperation>;

  readonly reschedule: (
    operation: AuthSyncOperation,
    ownerToken: string,
    delayMs: number,
    errorCode?: string,
  ) => Promise<void>;

  readonly fail: (
    operation: AuthSyncOperation,
    ownerToken: string,
    errorCode: string,
  ) => Promise<void>;

  readonly finalizeInvitation: (
    operation: AuthSyncOperation,
    ownerToken: string,
    context: InvitationRecoveryContext,
    invitation: ExternalAuthInvitation,
  ) => Promise<void>;

  readonly finalizeOperation: (
    operation: AuthSyncOperation,
    ownerToken: string,
    auditAction: string,
  ) => Promise<void>;
}

export const LEASE_MS = 2 * 60 * 1_000;
export const DEFAULT_RETRY_MS = 30_000;
export const MAX_RETRY_MS = 30 * 60 * 1_000;
export const TRANSPORT_BEFORE_SEND_ERROR_CODE =
  'EXTERNAL_AUTH_TRANSPORT_BEFORE_SEND';

// Not part of the HTTP error contract: `recover` turns both into an
// `operator_required` outcome that carries the error, and the recovery job
// logs and reports it. Neither reaches a response, so neither extends
// ApplicationError.

/**
 * Recovery cannot finish an operation by itself: what WorkOS holds does not
 * match what we hold, or a change may already have reached WorkOS. No retry
 * settles it; a person must look.
 */
export class RecoveryNeedsOperatorError extends Error {
  override readonly name = 'RecoveryNeedsOperatorError';
}

/** What we hold moved away from what WorkOS confirmed while recovery ran. */
export class RecoveryEvidenceDriftError extends Error {
  override readonly name = 'RecoveryEvidenceDriftError';
}

/**
 * Recovery activated an organization still in setup, but none of its
 * workspaces is left: each was deleted since. Getting in is not asked for, as
 * there is nothing to sign in for; the recovery job logs and reports it.
 */
export class RecoveredSetupWorkspaceDeletedError extends Error {
  override readonly name = 'RecoveredSetupWorkspaceDeletedError';
}

/**
 * What a setup recovery that activated the workspace leaves for getting in:
 * the scope to ask for it in, or why it cannot be asked for.
 */
export type RecoveredGettingIn =
  | {
      readonly kind: 'ask';
      readonly scope: { readonly orgId: string; readonly workspaceId: string };
    }
  | {
      readonly kind: 'workspace_deleted';
      readonly error: RecoveredSetupWorkspaceDeletedError;
    };

export type AuthSyncRecoveryOutcome =
  'succeeded' | 'failed' | 'rescheduled' | 'operator_required' | 'lease_lost';

/** An `operator_required` outcome always carries why, built where it was found. */
/** What it takes to email the recipient of an invitation recovery finished. */
export interface RecoveredInvitationEmail {
  readonly orgId: string;
  readonly invitationId: string;
  readonly recipientEmail: string;
  readonly acceptanceUrl: string;
}

export type AuthSyncRecoverySummary =
  | {
      readonly operationId: string;
      readonly outcome: Exclude<AuthSyncRecoveryOutcome, 'operator_required'>;
      /**
       * Set when recovery finished an invitation whose email WorkOS no longer
       * sends. The recovery function sends it in a step of its own, so a
       * failed send is retried without recovering the finished operation
       * again, which would find it done and send nothing.
       */
      readonly invitationEmail?: RecoveredInvitationEmail;
      /**
       * Set when setup recovery activated the workspace. The recovery
       * function asks for getting in in a step of its own, for the same
       * reason as the email: recovering again finds the setup done and
       * would ask for nothing.
       */
      readonly gettingIn?: RecoveredGettingIn;
    }
  | {
      readonly operationId: string;
      readonly outcome: 'operator_required';
      readonly error: RecoveryNeedsOperatorError | RecoveryEvidenceDriftError;
    };

export function recoveryAttribution(
  operation: AuthSyncOperation,
): AuditAttribution {
  const { caller, authorityUserId } = operation.attribution;
  switch (caller.type) {
    case 'user':
      if (authorityUserId === null) {
        throw new InvariantViolationError(
          `User operation ${operation.id} has no authority user`,
        );
      }
      return { caller, authorityUserId, authenticationMode: 'direct_user' };
    case 'support':
      return authorityUserId === null
        ? { caller, authorityUserId, authenticationMode: 'system' }
        : {
            caller,
            authorityUserId,
            authenticationMode: 'impersonated_user',
          };
    case 'agent':
      if (authorityUserId === null) {
        throw new InvariantViolationError(
          `Agent operation ${operation.id} has no authority user`,
        );
      }
      return { caller, authorityUserId, authenticationMode: 'claimed_agent' };
    case 'system':
      return {
        caller: { type: 'system', ref: 'auth-sync-recovery' },
        authorityUserId: null,
        authenticationMode: 'system',
      };
    case 'app':
      throw new InvariantViolationError(
        `Operation ${operation.id} was started by a connected app`,
      );
  }
}

export function retryDelayMs(
  operation: AuthSyncOperation,
  jitter: () => number,
): number {
  const exponential = Math.min(
    MAX_RETRY_MS,
    DEFAULT_RETRY_MS * 2 ** Math.min(operation.attemptCount, 16),
  );
  return Math.min(
    MAX_RETRY_MS,
    Math.round(exponential + exponential * 0.2 * jitter()),
  );
}

export function invitationMatches(
  candidate: ExternalAuthInvitation,
  context: NonNullable<
    Awaited<ReturnType<typeof findInvitationRecoveryContext>>
  >,
): boolean {
  return (
    candidate.externalOrgId === context.externalOrgId &&
    candidate.email.toLowerCase() === context.email.toLowerCase() &&
    candidate.role === context.role &&
    candidate.inviterExternalUserId === context.inviterExternalUserId &&
    candidate.status === 'pending' &&
    candidate.issuedAt.getTime() >=
      context.createdAt.getTime() - INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
    candidate.issuedAt.getTime() <=
      context.createdAt.getTime() + INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
    externalExpiryMatchesPolicy(candidate.issuedAt, candidate.expiresAt)
  );
}

/**
 * Whether this operation may issue its first provider write.
 *
 * True only where no request can already be in flight: a pending operation
 * that has never been attempted, or one whose last failure is evidence the
 * request was never put on the wire. Any other state may have reached the
 * provider, so recovery reads before it writes rather than risking a duplicate
 * organization, membership, or invitation.
 */
export function permitsFirstProviderWrite(
  operation: AuthSyncOperation,
): boolean {
  return (
    (operation.status === 'pending' && operation.attemptCount === 0) ||
    (operation.status === 'in_progress' &&
      operation.attemptCount > 0 &&
      operation.lastErrorCode === TRANSPORT_BEFORE_SEND_ERROR_CODE)
  );
}
