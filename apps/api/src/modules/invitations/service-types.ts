import type {
  AuthSyncOperationResponse,
  AuthSyncOperationPendingResponse,
  InvitationAcceptanceRequest,
  InvitationAcceptanceResponse,
  InvitationCreateRequest,
  InvitationLink,
  InvitationResponse,
  OrganizationInvitationListResponse,
  PaginationQuery,
  PendingInvitationListResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  IdentityContext,
} from '../../access/access-context-service.js';
import type {
  AuthSyncOperation,
  AuthSyncOperationLifecycle,
} from '../auth-sync-operations/operation-lifecycle.js';
import type { AuditWriter } from '../../audit/audit-writer.js';
import type { IdentityDirectory } from '../../ports/external-auth.js';
import type { InvitationNotifier } from '../../ports/invitation-notifier.js';
import type { ExternalAuthMutationDisposition } from '../auth-sync-operations/provider-error-policy.js';

export interface InvitationServiceDependencies {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<
    IdentityDirectory,
    | 'createInvitation'
    | 'getInvitationByToken'
    | 'getInvitation'
    | 'getUser'
    | 'acceptInvitation'
    | 'listMemberships'
    | 'revokeInvitation'
  >;
  notifier?: InvitationNotifier;
  operations?: AuthSyncOperationLifecycle;
  audits?: AuditWriter;
  accessContext?: AccessContextService;
  now?: () => Date;
  randomUuid?: () => string;
}

export interface InvitationWorkflowContext extends Required<InvitationServiceDependencies> {
  readonly createLease: () => {
    readonly token: string;
    readonly expiresAt: Date;
  };
  readonly markStarted: (
    operation: AuthSyncOperation,
    leaseToken: string,
  ) => Promise<AuthSyncOperation>;
  readonly scheduleRecovery: (
    operation: AuthSyncOperation,
    leaseToken: string,
    disposition: Exclude<
      ExternalAuthMutationDisposition,
      { readonly type: 'terminal' }
    >,
  ) => Promise<AuthSyncOperation>;
  readonly renew: (
    operation: AuthSyncOperation,
    leaseToken: string,
  ) => Promise<AuthSyncOperation>;
}

/**
 * Domain outcomes. A service names what happened; the route decides what that
 * means over HTTP. Encoding a status here would stop these commands being
 * reusable from the CLI or a job, which is why `agentrail/apps/api/AGENTS.md` forbids it.
 */
export type InvitationCreateOutcome =
  | { readonly kind: 'created'; readonly invitation: InvitationResponse }
  | { readonly kind: 'replayed'; readonly operation: AuthSyncOperationResponse }
  | {
      readonly kind: 'pending';
      readonly operation: AuthSyncOperationPendingResponse;
    };

export type InvitationAcceptOutcome =
  | {
      readonly kind: 'accepted';
      readonly acceptance: InvitationAcceptanceResponse;
    }
  | { readonly kind: 'replayed'; readonly operation: AuthSyncOperationResponse }
  | {
      readonly kind: 'pending';
      readonly operation: AuthSyncOperationPendingResponse;
    };

export type InvitationRestrictionOutcome =
  | { readonly kind: 'restricted'; readonly invitation: InvitationResponse }
  | {
      readonly kind: 'replayed';
      readonly operation: AuthSyncOperationResponse;
    };

export type InvitationResendOutcome =
  | { readonly kind: 'created'; readonly invitation: InvitationResponse }
  | { readonly kind: 'replayed'; readonly operation: AuthSyncOperationResponse }
  | {
      readonly kind: 'pending';
      readonly operation: AuthSyncOperationPendingResponse;
    };

export interface InvitationService {
  getLink(orgId: string, invitationId: string): Promise<InvitationLink | null>;
  listPending(
    identity: IdentityContext,
    query: PaginationQuery,
  ): Promise<PendingInvitationListResponse>;
  listOrganization(
    identity: IdentityContext,
    orgId: string,
    query: PaginationQuery,
  ): Promise<OrganizationInvitationListResponse>;
  create(
    identity: IdentityContext,
    orgId: string,
    request: InvitationCreateRequest,
    idempotencyKey: string,
  ): Promise<InvitationCreateOutcome>;
  accept(
    identity: IdentityContext,
    request: InvitationAcceptanceRequest,
    idempotencyKey: string,
  ): Promise<InvitationAcceptOutcome>;
  decline(
    identity: IdentityContext,
    invitationId: string,
    idempotencyKey: string,
  ): Promise<InvitationRestrictionOutcome>;
  revoke(
    identity: IdentityContext,
    orgId: string,
    invitationId: string,
    idempotencyKey: string,
  ): Promise<InvitationRestrictionOutcome>;
  resend(
    identity: IdentityContext,
    orgId: string,
    invitationId: string,
    idempotencyKey: string,
  ): Promise<InvitationResendOutcome>;
}
