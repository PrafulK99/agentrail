import {
  NONTERMINAL_AUTH_SYNC_STATUSES,
  type AuthSyncAction,
  type AuthSyncInitiator,
  type AuthSyncResource,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';

export interface AuthSyncOperationInsert {
  org_id: string | null;
  action: AuthSyncAction;
  resource_type: AuthSyncResource;
  resource_id: string;
  initiator_type: AuthSyncInitiator;
  initiator_user_id: string | null;
  initiator_ref: string | null;
  authority_user_id: string | null;
  idempotency_key: string;
  request_hash: Buffer;
  next_attempt_at: Date;
  lease_token: string;
  lease_expires_at: Date;
  status_changed_at: Date;
  status_changed_by: string | null;
  updated_at: Date;
}

export function insertAuthSyncOperation(
  executor: DatabaseExecutor,
  values: AuthSyncOperationInsert,
) {
  return executor
    .insertInto('auth_sync_operations')
    .values(values)
    .onConflict((conflict) => conflict.doNothing())
    .returningAll()
    .executeTakeFirst();
}

export function findUserOperationByIdempotencyKey(
  executor: DatabaseExecutor,
  userId: string,
  idempotencyKey: string,
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('initiator_type', '=', 'user')
    .where('initiator_user_id', '=', userId)
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();
}

export function findSupportOperationByIdempotencyKey(
  executor: DatabaseExecutor,
  supportRef: string,
  idempotencyKey: string,
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('initiator_type', '=', 'support')
    .where('initiator_ref', '=', supportRef)
    .where('authority_user_id', 'is', null)
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();
}

export function findDelegatedOperationByIdempotencyKey(
  executor: DatabaseExecutor,
  input: {
    initiatorType: 'support' | 'agent';
    initiatorRef: string;
    authorityUserId: string;
    idempotencyKey: string;
  },
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('initiator_type', '=', input.initiatorType)
    .where('initiator_ref', '=', input.initiatorRef)
    .where('authority_user_id', '=', input.authorityUserId)
    .where('idempotency_key', '=', input.idempotencyKey)
    .executeTakeFirst();
}

export function findSystemOperationByIdempotencyKey(
  executor: DatabaseExecutor,
  action: AuthSyncAction,
  idempotencyKey: string,
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('initiator_type', '=', 'system')
    .where('action', '=', action)
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();
}

export function findNonterminalOperationByResource(
  executor: DatabaseExecutor,
  resourceType: AuthSyncResource,
  resourceId: string,
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('resource_type', '=', resourceType)
    .where('resource_id', '=', resourceId)
    .where('status', 'in', NONTERMINAL_AUTH_SYNC_STATUSES)
    .executeTakeFirst();
}

export function findAuthSyncOperationById(
  executor: DatabaseExecutor,
  operationId: string,
) {
  return executor
    .selectFrom('auth_sync_operations')
    .selectAll()
    .where('id', '=', operationId)
    .executeTakeFirst();
}

export async function claimDueAuthSyncOperations(
  executor: DatabaseExecutor,
  input: {
    now: Date;
    limit: number;
    ownerToken: string;
    leaseExpiresAt: Date;
  },
) {
  const due = await executor
    .selectFrom('auth_sync_operations')
    .select('id')
    .where('status', 'in', NONTERMINAL_AUTH_SYNC_STATUSES)
    .where('next_attempt_at', '<=', input.now)
    .where((expression) =>
      expression.or([
        expression('lease_token', 'is', null),
        expression('lease_expires_at', '<=', input.now),
      ]),
    )
    .orderBy('next_attempt_at', 'asc')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .forUpdate()
    .skipLocked()
    .execute();
  if (due.length === 0) return [];

  const claimed = await executor
    .updateTable('auth_sync_operations')
    .set({
      lease_token: input.ownerToken,
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
    })
    .where(
      'id',
      'in',
      due.map(({ id }) => id),
    )
    .returningAll()
    .execute();
  const rowsById = new Map(claimed.map((row) => [row.id, row]));
  return due.flatMap(({ id }) => {
    const row = rowsById.get(id);
    return row ? [row] : [];
  });
}

export function rescheduleAuthSyncOperation(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode?: string;
    nextAttemptAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      last_error_code: input.errorCode ?? null,
      next_attempt_at: input.nextAttemptAt,
      lease_token: null,
      lease_expires_at: null,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', 'in', NONTERMINAL_AUTH_SYNC_STATUSES)
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncRecoveryMutationStarted(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    expectedStatuses: readonly ('in_progress' | 'outcome_unknown')[];
    nextAttemptAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set((expression) => ({
      status: 'in_progress',
      attempt_count: expression('attempt_count', '+', 1),
      last_error_code: null,
      next_attempt_at: input.nextAttemptAt,
      status_changed_at: input.now,
      updated_at: input.now,
    }))
    .where('id', '=', input.operationId)
    .where('status', 'in', input.expectedStatuses)
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncOperationFailedAfterRecovery(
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
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      status: 'failed',
      next_attempt_at: null,
      lease_token: null,
      lease_expires_at: null,
      last_error_code: input.errorCode,
      status_changed_at: input.now,
      status_changed_by: null,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', 'in', input.expectedStatuses)
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function claimAuthSyncOperationForProjection(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    expectedUpdatedAt: Date;
    leaseToken: string;
    leaseExpiresAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      lease_token: input.leaseToken,
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('updated_at', '=', input.expectedUpdatedAt)
    .where('status', 'in', ['in_progress', 'outcome_unknown'])
    .where('attempt_count', '>', 0)
    .where((expression) =>
      expression.or([
        expression('lease_token', 'is', null),
        expression('lease_expires_at', '<=', input.now),
      ]),
    )
    .returningAll()
    .executeTakeFirst();
}

export function releaseAuthSyncProjectionLease(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      lease_token: null,
      lease_expires_at: null,
      next_attempt_at: input.nextAttemptAt,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', 'in', NONTERMINAL_AUTH_SYNC_STATUSES)
    .where('lease_token', '=', input.leaseToken)
    .returningAll()
    .executeTakeFirst();
}

export function renewAuthSyncOperationLease(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    leaseExpiresAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', 'in', NONTERMINAL_AUTH_SYNC_STATUSES)
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncOperationStarted(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    nextAttemptAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set((expression) => ({
      status: 'in_progress',
      attempt_count: expression('attempt_count', '+', 1),
      next_attempt_at: input.nextAttemptAt,
      status_changed_at: input.now,
      updated_at: input.now,
    }))
    .where('id', '=', input.operationId)
    .where('status', '=', 'pending')
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncOperationOutcomeUnknown(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode?: string;
    nextAttemptAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      status: 'outcome_unknown',
      last_error_code: input.errorCode,
      next_attempt_at: input.nextAttemptAt,
      lease_token: null,
      lease_expires_at: null,
      status_changed_at: input.now,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', '=', 'in_progress')
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncOperationSucceeded(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    changedBy: string | null;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      status: 'succeeded',
      next_attempt_at: null,
      lease_token: null,
      lease_expires_at: null,
      last_error_code: null,
      status_changed_at: input.now,
      status_changed_by: input.changedBy,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', 'in', ['pending', 'in_progress', 'outcome_unknown'])
    .where('lease_token', '=', input.leaseToken)
    .where('lease_expires_at', '>', input.now)
    .returningAll()
    .executeTakeFirst();
}

export function markAuthSyncOperationFailed(
  executor: DatabaseExecutor,
  input: {
    operationId: string;
    leaseToken: string;
    errorCode: string;
    changedBy: string | null;
    now: Date;
  },
) {
  return executor
    .updateTable('auth_sync_operations')
    .set({
      status: 'failed',
      next_attempt_at: null,
      lease_token: null,
      lease_expires_at: null,
      last_error_code: input.errorCode,
      status_changed_at: input.now,
      status_changed_by: input.changedBy,
      updated_at: input.now,
    })
    .where('id', '=', input.operationId)
    .where('status', '=', 'in_progress')
    .where('lease_token', '=', input.leaseToken)
    .returningAll()
    .executeTakeFirst();
}
