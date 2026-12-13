import type {
  AuthSyncOperationResponse,
  AuthSyncOperationPendingResponse,
  LeaveOrganizationResponse,
  MembershipRoleUpdateRequest,
  OrganizationMemberListResponse,
  OrganizationMembershipMutationResponse,
  PaginationQuery,
  OrganizationPeopleQuery,
  OrganizationPeopleResponse,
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
import type { ExternalAuthMutationDisposition } from '../auth-sync-operations/provider-error-policy.js';

export interface MembershipServiceDependencies {
  database: DatabaseRuntime['db'];
  externalAuth: Pick<
    IdentityDirectory,
    'updateMembership' | 'deactivateMembership'
  >;
  operations?: AuthSyncOperationLifecycle;
  audits?: AuditWriter;
  accessContext?: AccessContextService;
  now?: () => Date;
  randomUuid?: () => string;
  /**
   * Logs and reports a failure the answer does not show: a change saved here
   * that the identity provider refused for good. The client is told the sync
   * failed; only a person can fix why.
   */
  reportFailure: (error: Error) => void;
}

export interface MembershipWorkflowContext extends Required<MembershipServiceDependencies> {
  readonly authorizeAdmin: (
    identity: IdentityContext,
    orgId: string,
  ) => Promise<void>;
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
 * means over HTTP.
 */
export type MembershipRoleUpdateOutcome =
  | {
      readonly kind: 'updated';
      readonly membership: OrganizationMembershipMutationResponse;
    }
  | { readonly kind: 'replayed'; readonly operation: AuthSyncOperationResponse }
  | {
      readonly kind: 'pending';
      readonly operation: AuthSyncOperationPendingResponse;
    };

export type MembershipRemovalOutcome =
  | {
      readonly kind: 'removed';
      readonly membership: OrganizationMembershipMutationResponse;
    }
  | {
      readonly kind: 'replayed';
      readonly operation: AuthSyncOperationResponse;
    };

export type MembershipLeaveOutcome =
  | { readonly kind: 'left'; readonly result: LeaveOrganizationResponse }
  | {
      readonly kind: 'replayed';
      readonly operation: AuthSyncOperationResponse;
    };

/**
 * `restrictMembership` answers with either a mutation or a replayed operation
 * and the two share no discriminant, so the shape is probed once here rather
 * than at each call site. The provider-facing union is what makes this
 * necessary; the service-facing outcomes above are properly tagged.
 */
export function isReplayedOperationResponse(
  value: OrganizationMembershipMutationResponse | AuthSyncOperationResponse,
): value is AuthSyncOperationResponse {
  return 'resourceType' in value;
}

export interface MembershipService {
  listPeople(
    identity: IdentityContext,
    orgId: string,
    query: OrganizationPeopleQuery,
  ): Promise<OrganizationPeopleResponse>;
  list(
    identity: IdentityContext,
    orgId: string,
    query: PaginationQuery,
  ): Promise<OrganizationMemberListResponse>;
  updateRole(
    identity: IdentityContext,
    orgId: string,
    membershipId: string,
    request: MembershipRoleUpdateRequest,
    idempotencyKey: string,
  ): Promise<MembershipRoleUpdateOutcome>;
  remove(
    identity: IdentityContext,
    orgId: string,
    membershipId: string,
    idempotencyKey: string,
  ): Promise<MembershipRemovalOutcome>;
  leave(
    identity: IdentityContext,
    orgId: string,
    idempotencyKey: string,
  ): Promise<MembershipLeaveOutcome>;
}
