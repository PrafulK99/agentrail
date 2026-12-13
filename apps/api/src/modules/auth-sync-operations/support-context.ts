import { createHash } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';

import { ApplicationError } from '../../errors/index.js';
import type { AuditWriter } from '../../audit/audit-writer.js';
import type {
  ExternalAuthInvitation,
  IdentityDirectory,
} from '../../ports/external-auth.js';
import type { AuthSyncOperationLifecycle } from './operation-lifecycle.js';
import {
  externalExpiryMatchesPolicy,
  INVITATION_EVIDENCE_MATCH_WINDOW_MS,
} from '../invitations/expiry-policy.js';
import type { findInvitationRecoveryContext } from './recovery-repository.js';

export class SupportCommandError extends ApplicationError {
  readonly statusCode = 409;

  constructor(
    readonly code:
      | 'SUPPORT_OPERATOR_REQUIRED'
      | 'SUPPORT_COMMAND_INVALID'
      | 'SUPPORT_EVIDENCE_STALE',
    message: string,
  ) {
    super(message);
  }
}

export const UNFINISHED_OPERATION_MESSAGE =
  'This change was already started and has not finished yet. Wait a moment, then apply it again.';
export const EXECUTION_ID_REUSED_MESSAGE =
  'This execution id was already used for a different change. Use a new execution id.';
export const ORGANIZATION_CHANGED_AFTER_PLAN_MESSAGE =
  'This organization changed after it was reviewed. Review the change again, then apply it.';
export const USER_CHANGED_AFTER_PLAN_MESSAGE =
  'This user changed after it was reviewed. Review the change again, then apply it.';
export const USER_CHANGED_WHILE_APPLYING_MESSAGE =
  'This user changed partway through. Review the change again, then apply it.';

export interface DisableUserSupportCommand {
  action: 'disable-user';
  resourceId: string;
  expectedUpdatedAt: Date;
  /** Null when the admin panel acted with no ticket; the CLI always names one. */
  ticketRef: string | null;
  reasonCode: string;
}

export interface DisableUserSupportPlan {
  action: 'disable-user';
  mode: 'plan';
  resourceId: string;
  currentStatus: 'active' | 'disabled';
  affectedOrganizationIds: string[];
  planHash: string;
}

export interface DisableUserSupportResult {
  action: 'disable-user';
  mode: 'apply';
  resourceId: string;
  operationId: string;
  status: 'succeeded';
}

export interface ResolveInvitationSupportCommand {
  action: 'resolve-invitation';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
  resolution: 'bind' | 'proven-none' | 'revoke-all';
  externalId?: string;
}

export interface ResolveInvitationSupportPlan {
  action: 'resolve-invitation';
  mode: 'plan';
  resourceId: string;
  invitationId: string;
  resolution: ResolveInvitationSupportCommand['resolution'];
  candidateIds: string[];
  planHash: string;
}

export interface ResolveInvitationSupportResult {
  action: 'resolve-invitation';
  mode: 'apply';
  resourceId: string;
  operationId: string;
  status: 'succeeded' | 'failed';
}

export interface ReconcileDisabledIdentitySupportCommand {
  action: 'reconcile-disabled-identity';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
}

export interface ReconcileDisabledIdentitySupportPlan {
  action: 'reconcile-disabled-identity';
  mode: 'plan';
  resourceId: string;
  affectedOrganizationIds: string[];
  planHash: string;
}

export interface ReactivateOrganizationSupportCommand {
  action: 'reactivate-organization';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
}

export interface ReactivateOrganizationSupportPlan {
  action: 'reactivate-organization';
  mode: 'plan';
  resourceId: string;
  verifiedAdminMembershipIds: string[];
  planHash: string;
}

export interface DisableOrganizationSupportCommand {
  action: 'disable-organization';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
}

export interface DisableOrganizationSupportPlan {
  action: 'disable-organization';
  mode: 'plan';
  resourceId: string;
  currentStatus: 'active' | 'disabled' | 'pending_setup';
  /** Active members of the organization, who lose access with it. */
  activeMemberCount: number;
  planHash: string;
}

export interface DisableOrganizationSupportResult {
  action: 'disable-organization';
  mode: 'apply';
  resourceId: string;
  status: 'succeeded';
}

export interface DeleteOrganizationSupportCommand {
  action: 'delete-organization';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
}

export interface DeleteOrganizationSupportPlan {
  action: 'delete-organization';
  mode: 'plan';
  resourceId: string;
  currentStatus: 'active' | 'disabled' | 'pending_setup';
  /** Active members of the organization, who lose access with it. */
  activeMemberCount: number;
  planHash: string;
}

export interface DeleteOrganizationSupportResult {
  action: 'delete-organization';
  mode: 'apply';
  resourceId: string;
  status: 'succeeded';
}

export interface DeleteUserSupportCommand {
  action: 'delete-user';
  resourceId: string;
  expectedUpdatedAt: Date;
  ticketRef: string | null;
  reasonCode: string;
}

export interface DeleteUserSupportPlan {
  action: 'delete-user';
  mode: 'plan';
  resourceId: string;
  currentStatus: 'active' | 'disabled';
  affectedOrganizationIds: string[];
  planHash: string;
}

export interface DeleteUserSupportResult {
  action: 'delete-user';
  mode: 'apply';
  resourceId: string;
  status: 'succeeded';
}

export interface SupportApplyResult {
  action: 'reconcile-disabled-identity' | 'reactivate-organization';
  mode: 'apply';
  resourceId: string;
  operationId: string;
  status: 'succeeded';
}

export type SupportCommand =
  | DisableUserSupportCommand
  | DeleteUserSupportCommand
  | ResolveInvitationSupportCommand
  | ReconcileDisabledIdentitySupportCommand
  | ReactivateOrganizationSupportCommand
  | DisableOrganizationSupportCommand
  | DeleteOrganizationSupportCommand;

export function hashPlan(value: Readonly<Record<string, unknown>>): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function supportAttribution(ref: string) {
  return {
    caller: { type: 'support' as const, ref },
    authorityUserId: null,
    authenticationMode: 'system' as const,
  };
}

export function isPlausibleInvitation(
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
    candidate.issuedAt.getTime() >=
      context.createdAt.getTime() - INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
    candidate.issuedAt.getTime() <=
      context.createdAt.getTime() + INVITATION_EVIDENCE_MATCH_WINDOW_MS &&
    externalExpiryMatchesPolicy(candidate.issuedAt, candidate.expiresAt)
  );
}

/**
 * The dependencies and cross-command plumbing every support command shares.
 *
 * Only injected capabilities and identical execution-key and audit plumbing
 * live here. Each command's authorization, target resolution, provider
 * convergence, and final state rules stay in its own module.
 */
import type { WakeReadiness } from '../agent-readiness/index.js';
import type { BrandVaultRunCanceller } from './stop-organization-runs.js';
export interface SupportContext {
  readonly wakeReadiness?: WakeReadiness;
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly cancelBrandVaultRuns?: BrandVaultRunCanceller;
  readonly database: DatabaseRuntime['db'];
  readonly externalAuth: IdentityDirectory;
  readonly operations: AuthSyncOperationLifecycle;
  readonly audits: AuditWriter;
  readonly now: () => Date;
  readonly createOwnerToken: () => string;

  /** Organizations that would lose their last effective admin. */
  readonly affectedOrganizationIds: (userId: string) => Promise<string[]>;

  readonly auditRejected: (input: {
    command: SupportCommand;
    operatorRef: string;
    executionId: string;
    planHash: string | null;
    idempotencyKey?: string | null;
  }) => Promise<void>;

  readonly assertExecutionKeyAvailable: (input: {
    command: SupportCommand;
    operatorRef: string;
    executionId: string;
    idempotencyKey: string;
  }) => Promise<void>;

  readonly hasResolvedTarget: (command: SupportCommand) => Promise<boolean>;
}
