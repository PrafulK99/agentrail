import type {
  AuthSyncAction,
  AuthSyncResource,
  AuthSyncStatus,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

import type { RequestAttribution } from '../../access/access-context-service.js';
import {
  ApplicationError,
  AuthorizationError,
  ConflictError,
} from '../../errors/index.js';
import {
  findNonterminalOperationByResource,
  findAuthSyncOperationById,
  claimDueAuthSyncOperations,
  claimAuthSyncOperationForProjection,
  findSupportOperationByIdempotencyKey,
  findDelegatedOperationByIdempotencyKey,
  findSystemOperationByIdempotencyKey,
  findUserOperationByIdempotencyKey,
  insertAuthSyncOperation,
  markAuthSyncOperationOutcomeUnknown,
  markAuthSyncOperationFailed,
  markAuthSyncOperationFailedAfterRecovery,
  markAuthSyncRecoveryMutationStarted,
  markAuthSyncOperationStarted,
  markAuthSyncOperationSucceeded,
  renewAuthSyncOperationLease,
  releaseAuthSyncProjectionLease,
  rescheduleAuthSyncOperation,
} from './repository.js';
import {
  REQUEST_REUSED_MESSAGE,
  CHANGE_IN_PROGRESS_MESSAGE,
} from '../../errors/conflict-messages.js';

export type AuthSyncOperationAttribution =
  | RequestAttribution
  | {
      readonly caller:
        | { readonly type: 'support'; readonly ref: string }
        | { readonly type: 'system' };
      readonly authorityUserId: null;
      readonly authenticationMode: 'system';
    };

export interface ReserveAuthSyncOperationInput {
  readonly orgId: string | null;
  readonly action: AuthSyncAction;
  readonly resourceType: AuthSyncResource;
  readonly resourceId: string;
  readonly attribution: AuthSyncOperationAttribution;
  readonly idempotencyKey: string;
  readonly requestHash: Buffer;
  readonly leaseToken: string;
  readonly leaseExpiresAt: Date;
  readonly now: Date;
}

export interface AuthSyncOperation {
  readonly id: string;
  readonly orgId: string | null;
  readonly action: AuthSyncAction;
  readonly resourceType: AuthSyncResource;
  readonly resourceId: string;
  readonly status: AuthSyncStatus;
  readonly attribution: AuthSyncOperationAttribution;
  readonly idempotencyKey: string;
  readonly requestHash: Buffer;
  readonly attemptCount: number;
  readonly nextAttemptAt: Date | null;
  readonly leaseToken: string | null;
  readonly leaseExpiresAt: Date | null;
  readonly lastErrorCode: string | null;
  readonly statusChangedAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export class IdempotencyKeyReusedError extends ApplicationError {
  readonly code = 'IDEMPOTENCY_KEY_REUSED';
  readonly statusCode = 409;

  constructor() {
    super(REQUEST_REUSED_MESSAGE);
  }
}

export class ResourceOperationInProgressError extends ApplicationError {
  readonly code = 'RESOURCE_OPERATION_IN_PROGRESS';
  readonly statusCode = 409;

  constructor(readonly operationId: string) {
    super(CHANGE_IN_PROGRESS_MESSAGE);
  }
}

export class AuthSyncLeaseLostError extends ApplicationError {
  readonly code = 'AUTH_SYNC_LEASE_LOST';
  readonly statusCode = 409;

  constructor() {
    super(
      'This change is still being processed. Wait a moment and check again.',
    );
  }
}

type OperationRow = NonNullable<
  Awaited<ReturnType<typeof insertAuthSyncOperation>>
>;

// A connected app reaches only the MCP server, which administers no
// organization, membership or invitation.
function connectedAppRefused(): AuthorizationError {
  return new AuthorizationError(
    'A connected app cannot change an organization, its members or its invitations. Make this change in Agentrail instead.',
  );
}

function attributionColumns(attribution: AuthSyncOperationAttribution) {
  switch (attribution.caller.type) {
    case 'user':
      return {
        initiator_type: attribution.caller.type,
        initiator_user_id: attribution.caller.userId,
        initiator_ref: null,
        authority_user_id: attribution.authorityUserId,
        status_changed_by: attribution.authorityUserId,
      } as const;
    case 'support':
    case 'agent':
      return {
        initiator_type: attribution.caller.type,
        initiator_user_id: null,
        initiator_ref: attribution.caller.ref,
        authority_user_id: attribution.authorityUserId,
        status_changed_by: null,
      } as const;
    case 'system':
      return {
        initiator_type: attribution.caller.type,
        initiator_user_id: null,
        initiator_ref: null,
        authority_user_id: null,
        status_changed_by: null,
      } as const;
    case 'app':
      throw connectedAppRefused();
  }
}

function rowAttribution(row: OperationRow): AuthSyncOperationAttribution {
  if (
    row.initiator_type === 'user' &&
    row.initiator_user_id !== null &&
    row.authority_user_id !== null
  ) {
    return {
      caller: { type: 'user', userId: row.initiator_user_id },
      authorityUserId: row.authority_user_id,
      authenticationMode: 'direct_user',
    };
  }
  if (row.initiator_type === 'support' && row.initiator_ref !== null) {
    return row.authority_user_id === null
      ? {
          caller: { type: 'support', ref: row.initiator_ref },
          authorityUserId: null,
          authenticationMode: 'system',
        }
      : {
          caller: { type: 'support', ref: row.initiator_ref },
          authorityUserId: row.authority_user_id,
          authenticationMode: 'impersonated_user',
        };
  }
  if (
    row.initiator_type === 'agent' &&
    row.initiator_ref !== null &&
    row.authority_user_id !== null
  ) {
    return {
      caller: { type: 'agent', ref: row.initiator_ref },
      authorityUserId: row.authority_user_id,
      authenticationMode: 'claimed_agent',
    };
  }
  return {
    caller: { type: 'system' },
    authorityUserId: null,
    authenticationMode: 'system',
  };
}

function toOperation(row: OperationRow): AuthSyncOperation {
  return {
    id: row.id,
    orgId: row.org_id,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    status: row.status,
    attribution: rowAttribution(row),
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
    lastErrorCode: row.last_error_code,
    statusChangedAt: row.status_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function matchesReservation(
  row: OperationRow,
  input: ReserveAuthSyncOperationInput,
): boolean {
  return (
    row.org_id === input.orgId &&
    row.action === input.action &&
    row.resource_type === input.resourceType &&
    row.resource_id === input.resourceId &&
    row.request_hash.equals(input.requestHash)
  );
}

type ReplayCandidateInput = Pick<
  ReserveAuthSyncOperationInput,
  'action' | 'attribution' | 'idempotencyKey'
>;

async function findByIdempotencyKey(
  executor: DatabaseExecutor,
  input: ReplayCandidateInput,
) {
  switch (input.attribution.caller.type) {
    case 'user':
      return findUserOperationByIdempotencyKey(
        executor,
        input.attribution.caller.userId,
        input.idempotencyKey,
      );
    case 'support':
      if (input.attribution.authorityUserId !== null) {
        return findDelegatedOperationByIdempotencyKey(executor, {
          initiatorType: input.attribution.caller.type,
          initiatorRef: input.attribution.caller.ref,
          authorityUserId: input.attribution.authorityUserId,
          idempotencyKey: input.idempotencyKey,
        });
      }
      return findSupportOperationByIdempotencyKey(
        executor,
        input.attribution.caller.ref,
        input.idempotencyKey,
      );
    case 'agent':
      if (input.attribution.authorityUserId === null) {
        throw new ConflictError(
          'This agent cannot make this change on its own. Ask a member of the organization to make it.',
        );
      }
      return findDelegatedOperationByIdempotencyKey(executor, {
        initiatorType: input.attribution.caller.type,
        initiatorRef: input.attribution.caller.ref,
        authorityUserId: input.attribution.authorityUserId,
        idempotencyKey: input.idempotencyKey,
      });
    case 'app':
      throw connectedAppRefused();
    case 'system':
      return findSystemOperationByIdempotencyKey(
        executor,
        input.action,
        input.idempotencyKey,
      );
  }
}

function replayOrThrow(
  row: OperationRow,
  input: ReserveAuthSyncOperationInput,
): AuthSyncOperation {
  if (!matchesReservation(row, input)) {
    throw new IdempotencyKeyReusedError();
  }
  return toOperation(row);
}

async function reserveOperation(
  executor: DatabaseExecutor,
  input: ReserveAuthSyncOperationInput,
): Promise<AuthSyncOperation> {
  const replay = await findByIdempotencyKey(executor, input);
  if (replay) {
    return replayOrThrow(replay, input);
  }

  const resourceOwner = await findNonterminalOperationByResource(
    executor,
    input.resourceType,
    input.resourceId,
  );
  if (resourceOwner) {
    throw new ResourceOperationInProgressError(resourceOwner.id);
  }

  const inserted = await insertAuthSyncOperation(executor, {
    org_id: input.orgId,
    action: input.action,
    resource_type: input.resourceType,
    resource_id: input.resourceId,
    ...attributionColumns(input.attribution),
    idempotency_key: input.idempotencyKey,
    request_hash: input.requestHash,
    next_attempt_at: input.now,
    lease_token: input.leaseToken,
    lease_expires_at: input.leaseExpiresAt,
    status_changed_at: input.now,
    updated_at: input.now,
  });
  if (inserted) {
    return toOperation(inserted);
  }

  const concurrentReplay = await findByIdempotencyKey(executor, input);
  if (concurrentReplay) {
    return replayOrThrow(concurrentReplay, input);
  }
  const concurrentOwner = await findNonterminalOperationByResource(
    executor,
    input.resourceType,
    input.resourceId,
  );
  if (concurrentOwner) {
    throw new ResourceOperationInProgressError(concurrentOwner.id);
  }
  throw new ConflictError(
    'Another change to this started at the same moment. Try again.',
  );
}

async function findReplay(
  executor: DatabaseExecutor,
  input: ReserveAuthSyncOperationInput,
): Promise<AuthSyncOperation | null> {
  const row = await findByIdempotencyKey(executor, input);
  return row ? replayOrThrow(row, input) : null;
}

async function findReplayCandidate(
  executor: DatabaseExecutor,
  input: ReplayCandidateInput,
): Promise<AuthSyncOperation | null> {
  const row = await findByIdempotencyKey(executor, input);
  return row ? toOperation(row) : null;
}

async function findNonterminalByResource(
  executor: DatabaseExecutor,
  input: { resourceType: AuthSyncResource; resourceId: string },
): Promise<AuthSyncOperation | null> {
  const row = await findNonterminalOperationByResource(
    executor,
    input.resourceType,
    input.resourceId,
  );
  return row ? toOperation(row) : null;
}

async function findById(
  executor: DatabaseExecutor,
  operationId: string,
): Promise<AuthSyncOperation | null> {
  const row = await findAuthSyncOperationById(executor, operationId);
  return row ? toOperation(row) : null;
}

async function claimForProjection(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    expectedUpdatedAt: Date;
    leaseToken: string;
    leaseExpiresAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation | null> {
  const row = await claimAuthSyncOperationForProjection(executor, input);
  return row ? toOperation(row) : null;
}

async function claimDueOperations(
  executor: DatabaseExecutor,
  input: {
    now: Date;
    limit: number;
    ownerToken: string;
    leaseExpiresAt: Date;
  },
): Promise<AuthSyncOperation[]> {
  const rows = await claimDueAuthSyncOperations(executor, input);
  return rows.map(toOperation);
}

async function releaseProjectionLease(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation | null> {
  const row = await releaseAuthSyncProjectionLease(executor, input);
  return row ? toOperation(row) : null;
}

async function renewLease(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    leaseExpiresAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await renewAuthSyncOperationLease(executor, input);
  if (!row) {
    throw new AuthSyncLeaseLostError();
  }
  return toOperation(row);
}

async function markStarted(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncOperationStarted(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function markOutcomeUnknown(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode?: string;
    nextAttemptAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncOperationOutcomeUnknown(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function markSucceeded(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    changedBy: string | null;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncOperationSucceeded(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function markFailed(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode: string;
    changedBy: string | null;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncOperationFailed(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function reschedule(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode?: string;
    nextAttemptAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await rescheduleAuthSyncOperation(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function markRecoveryMutationStarted(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    expectedStatuses: readonly ('in_progress' | 'outcome_unknown')[];
    nextAttemptAt: Date;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncRecoveryMutationStarted(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

async function markFailedAfterRecovery(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    expectedStatuses: readonly (
      'pending' | 'in_progress' | 'outcome_unknown'
    )[];
    errorCode: string;
    now: Date;
  },
): Promise<AuthSyncOperation> {
  const row = await markAuthSyncOperationFailedAfterRecovery(executor, input);
  if (!row) throw new AuthSyncLeaseLostError();
  return toOperation(row);
}

export interface AuthSyncOperationLifecycle {
  findById: typeof findById;
  claimDueOperations: typeof claimDueOperations;
  findNonterminalByResource: typeof findNonterminalByResource;
  claimForProjection: typeof claimForProjection;
  releaseProjectionLease: typeof releaseProjectionLease;
  findReplay: typeof findReplay;
  findReplayCandidate: typeof findReplayCandidate;
  reserveOperation: typeof reserveOperation;
  renewLease: typeof renewLease;
  markStarted: typeof markStarted;
  markOutcomeUnknown: typeof markOutcomeUnknown;
  markFailed: typeof markFailed;
  markFailedAfterRecovery: typeof markFailedAfterRecovery;
  markRecoveryMutationStarted: typeof markRecoveryMutationStarted;
  markSucceeded: typeof markSucceeded;
  reschedule: typeof reschedule;
}

export const authSyncOperationLifecycle: AuthSyncOperationLifecycle = {
  findById,
  claimDueOperations,
  findNonterminalByResource,
  claimForProjection,
  releaseProjectionLease,
  findReplay,
  findReplayCandidate,
  reserveOperation,
  renewLease,
  markStarted,
  markOutcomeUnknown,
  markFailed,
  markFailedAfterRecovery,
  markRecoveryMutationStarted,
  markSucceeded,
  reschedule,
};
