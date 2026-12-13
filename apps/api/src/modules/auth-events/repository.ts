import type { AuthEventType } from '@agentrail/contracts';
import { sql, type DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';

export const AUTH_EVENT_STREAM = 'auth_events' as const;

export interface CheckpointFence {
  readonly streamName: typeof AUTH_EVENT_STREAM;
  readonly leaseToken: string;
  readonly version: string;
  readonly windowStart: Date | null;
  readonly windowEnd: Date | null;
  readonly cursor: string | null;
  readonly cursorIssuedAt: Date | null;
}

export interface ClaimedCheckpoint extends CheckpointFence {
  readonly baselineAt: Date;
  readonly closedThroughAt: Date;
}

function checkpointSelection() {
  return [
    'stream_name',
    'lease_token',
    'version',
    'baseline_at',
    'closed_through_at',
    'window_start_at',
    'window_end_at',
    'external_cursor',
    'cursor_issued_at',
  ] as const;
}

function toClaimedCheckpoint(row: {
  stream_name: string;
  lease_token: string | null;
  version: string;
  baseline_at: Date;
  closed_through_at: Date;
  window_start_at: Date | null;
  window_end_at: Date | null;
  external_cursor: string | null;
  cursor_issued_at: Date | null;
}): ClaimedCheckpoint {
  if (row.stream_name !== AUTH_EVENT_STREAM || row.lease_token === null) {
    throw new InvariantViolationError(
      'Invalid auth-event checkpoint claim result',
    );
  }
  return {
    streamName: AUTH_EVENT_STREAM,
    leaseToken: row.lease_token,
    version: row.version,
    baselineAt: row.baseline_at,
    closedThroughAt: row.closed_through_at,
    windowStart: row.window_start_at,
    windowEnd: row.window_end_at,
    cursor: row.external_cursor,
    cursorIssuedAt: row.cursor_issued_at,
  };
}

function toFence(row: {
  stream_name: string;
  lease_token: string | null;
  version: string;
  window_start_at: Date | null;
  window_end_at: Date | null;
  external_cursor: string | null;
  cursor_issued_at: Date | null;
}): CheckpointFence {
  if (row.stream_name !== AUTH_EVENT_STREAM || row.lease_token === null) {
    throw new InvariantViolationError(
      'Invalid auth-event checkpoint fence result',
    );
  }
  return {
    streamName: AUTH_EVENT_STREAM,
    leaseToken: row.lease_token,
    version: row.version,
    windowStart: row.window_start_at,
    windowEnd: row.window_end_at,
    cursor: row.external_cursor,
    cursorIssuedAt: row.cursor_issued_at,
  };
}

export async function claimExpiredOrFreeCheckpoint(
  executor: DatabaseExecutor,
  input: { now: Date; leaseToken: string; leaseExpiresAt: Date },
): Promise<ClaimedCheckpoint | null> {
  const row = await executor
    .updateTable('auth_sync_checkpoints')
    .set({
      lease_token: input.leaseToken,
      lease_expires_at: input.leaseExpiresAt,
      version: sql`version + 1`,
      updated_at: input.now,
    })
    .where('stream_name', '=', AUTH_EVENT_STREAM)
    .where((expression) =>
      expression.or([
        expression('lease_token', 'is', null),
        expression('lease_expires_at', '<=', input.now),
      ]),
    )
    .returning(checkpointSelection())
    .executeTakeFirst();
  return row ? toClaimedCheckpoint(row) : null;
}

export async function findOwnedCheckpoint(
  executor: DatabaseExecutor,
  input: { leaseToken: string },
): Promise<ClaimedCheckpoint | null> {
  const row = await executor
    .selectFrom('auth_sync_checkpoints')
    .select(checkpointSelection())
    .where('stream_name', '=', AUTH_EVENT_STREAM)
    .where('lease_token', '=', input.leaseToken)
    .executeTakeFirst();
  return row ? toClaimedCheckpoint(row) : null;
}

export async function authEventCheckpointExists(
  executor: DatabaseExecutor,
): Promise<boolean> {
  const row = await executor
    .selectFrom('auth_sync_checkpoints')
    .select('stream_name')
    .where('stream_name', '=', AUTH_EVENT_STREAM)
    .executeTakeFirst();
  return row !== undefined;
}

export async function openCheckpointWindow(
  executor: DatabaseExecutor,
  input: {
    leaseToken: string;
    expectedVersion: string;
    windowStart: Date;
    windowEnd: Date;
    now: Date;
    leaseExpiresAt: Date;
  },
): Promise<CheckpointFence | null> {
  if (input.windowEnd <= input.windowStart) {
    throw new InvariantViolationError(
      'Auth-event checkpoint window must be positive',
    );
  }
  const row = await executor
    .updateTable('auth_sync_checkpoints')
    .set({
      window_start_at: input.windowStart,
      window_end_at: input.windowEnd,
      external_cursor: null,
      cursor_issued_at: null,
      lease_expires_at: input.leaseExpiresAt,
      version: sql`version + 1`,
      updated_at: input.now,
    })
    .where('stream_name', '=', AUTH_EVENT_STREAM)
    .where('lease_token', '=', input.leaseToken)
    .where('version', '=', input.expectedVersion)
    .where('window_start_at', 'is', null)
    .where('window_end_at', 'is', null)
    .where('external_cursor', 'is', null)
    .returning(checkpointSelection())
    .executeTakeFirst();
  return row ? toFence(row) : null;
}

function checkpointMutation(
  executor: DatabaseExecutor,
  fence: CheckpointFence,
) {
  let query = executor
    .updateTable('auth_sync_checkpoints')
    .where('stream_name', '=', fence.streamName)
    .where('lease_token', '=', fence.leaseToken)
    .where('version', '=', fence.version);
  query =
    fence.windowStart === null
      ? query.where('window_start_at', 'is', null)
      : query.where('window_start_at', '=', fence.windowStart);
  query =
    fence.windowEnd === null
      ? query.where('window_end_at', 'is', null)
      : query.where('window_end_at', '=', fence.windowEnd);
  query =
    fence.cursor === null
      ? query.where('external_cursor', 'is', null)
      : query.where('external_cursor', '=', fence.cursor);
  return fence.cursorIssuedAt === null
    ? query.where('cursor_issued_at', 'is', null)
    : query.where('cursor_issued_at', '=', fence.cursorIssuedAt);
}

async function mutateCheckpoint(
  executor: DatabaseExecutor,
  fence: CheckpointFence,
  values: Record<string, unknown>,
): Promise<CheckpointFence | null> {
  const row = await checkpointMutation(executor, fence)
    .set({ ...values, version: sql`version + 1` })
    .returning(checkpointSelection())
    .executeTakeFirst();
  return row ? toFence(row) : null;
}

export function renewCheckpointPageLease(
  executor: DatabaseExecutor,
  input: { fence: CheckpointFence; now: Date; leaseExpiresAt: Date },
) {
  return mutateCheckpoint(executor, input.fence, {
    lease_expires_at: input.leaseExpiresAt,
    updated_at: input.now,
  });
}

export function rebaseCheckpointCursor(
  executor: DatabaseExecutor,
  input: { fence: CheckpointFence; now: Date; leaseExpiresAt: Date },
) {
  return mutateCheckpoint(executor, input.fence, {
    external_cursor: null,
    cursor_issued_at: null,
    lease_expires_at: input.leaseExpiresAt,
    updated_at: input.now,
  });
}

export function advanceCheckpointPage(
  executor: DatabaseExecutor,
  input: {
    fence: CheckpointFence;
    nextCursor: string;
    now: Date;
    leaseExpiresAt: Date;
  },
) {
  if (!input.nextCursor)
    throw new InvariantViolationError('Next checkpoint cursor is required');
  return mutateCheckpoint(executor, input.fence, {
    external_cursor: input.nextCursor,
    cursor_issued_at: input.now,
    lease_expires_at: input.leaseExpiresAt,
    updated_at: input.now,
  });
}

export function closeCheckpointWindow(
  executor: DatabaseExecutor,
  input: { fence: CheckpointFence; now: Date; leaseExpiresAt: Date },
) {
  if (input.fence.windowEnd === null) {
    throw new InvariantViolationError('Active checkpoint window is required');
  }
  return mutateCheckpoint(executor, input.fence, {
    closed_through_at: input.fence.windowEnd,
    window_start_at: null,
    window_end_at: null,
    external_cursor: null,
    cursor_issued_at: null,
    last_succeeded_at: input.now,
    lease_expires_at: input.leaseExpiresAt,
    updated_at: input.now,
  });
}

export async function releaseCheckpointLease(
  executor: DatabaseExecutor,
  input: { fence: CheckpointFence; now: Date },
): Promise<boolean> {
  const result = await checkpointMutation(executor, input.fence)
    .set({
      lease_token: null,
      lease_expires_at: null,
      version: sql`version + 1`,
      updated_at: input.now,
    })
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

export function insertEventReceipt(
  executor: DatabaseExecutor,
  input: {
    externalEventId: string;
    eventType: AuthEventType;
    eventCreatedAt: Date;
    resourceUpdatedAt: Date;
    eventPrecedence: number;
  },
) {
  return executor
    .insertInto('auth_event_receipts')
    .values({
      external_event_id: input.externalEventId,
      event_type: input.eventType,
      event_created_at: input.eventCreatedAt,
      resource_updated_at: input.resourceUpdatedAt,
      event_precedence: input.eventPrecedence,
      result: 'reconciliation_scheduled',
      org_id: null,
      resource_type: null,
      resource_id: null,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning('external_event_id')
    .executeTakeFirst();
}

export function completeEventReceipt(
  executor: DatabaseExecutor,
  input: {
    externalEventId: string;
    result:
      | 'applied'
      | 'ignored_stale'
      | 'ignored_unmapped'
      | 'ignored_unsupported'
      | 'reconciliation_scheduled';
    orgId: string | null;
    resourceType: 'user' | 'organization' | 'membership' | 'invitation' | null;
    resourceId: string | null;
  },
) {
  return executor
    .updateTable('auth_event_receipts')
    .set({
      result: input.result,
      org_id: input.orgId,
      resource_type: input.resourceType,
      resource_id: input.resourceId,
    })
    .where('external_event_id', '=', input.externalEventId)
    .executeTakeFirst();
}

export function findLatestReceiptForResource(
  executor: DatabaseExecutor,
  input: {
    resourceType: 'user' | 'organization' | 'membership' | 'invitation';
    resourceId: string;
    excludingEventId: string;
  },
) {
  return executor
    .selectFrom('auth_event_receipts')
    .select(['external_event_id', 'event_precedence', 'resource_updated_at'])
    .where('resource_type', '=', input.resourceType)
    .where('resource_id', '=', input.resourceId)
    .where('external_event_id', '!=', input.excludingEventId)
    .orderBy('resource_updated_at', 'desc')
    .orderBy('event_precedence', 'desc')
    .orderBy('external_event_id', 'desc')
    .limit(1)
    .executeTakeFirst();
}

export function findUserForProjection(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('users')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .forUpdate()
    .executeTakeFirst();
}

export function listActiveAdminOrganizationsForUserProjection(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .select('organizations.id as orgId')
    .where('organization_memberships.user_id', '=', userId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('organizations.status', '=', 'active')
    .orderBy('organizations.id', 'asc')
    .execute();
}

export function lockOrganizationForProjection(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .forUpdate()
    .executeTakeFirst();
}

export function countOtherActiveAdminsForProjection(
  executor: DatabaseExecutor,
  input: { orgId: string; excludedUserId: string },
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select((expression) => expression.fn.countAll<number>().as('count'))
    .where('organization_memberships.org_id', '=', input.orgId)
    .where('organization_memberships.user_id', '!=', input.excludedUserId)
    .where('organization_memberships.status', '=', 'active')
    .where('organization_memberships.role', '=', 'admin')
    .where('users.status', '=', 'active')
    .executeTakeFirstOrThrow();
}

export function findOrganizationForProjection(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .forUpdate()
    .executeTakeFirst();
}

export function findMembershipForProjection(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function findMembershipIdentityForProjection(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .innerJoin(
      'organizations',
      'organizations.id',
      'organization_memberships.org_id',
    )
    .innerJoin('users', 'users.id', 'organization_memberships.user_id')
    .select([
      'organization_memberships.id',
      'organization_memberships.org_id',
      'organization_memberships.user_id',
      'organization_memberships.status',
      'organization_memberships.role',
      'organization_memberships.external_auth_id',
      'organizations.external_auth_id as org_external_auth_id',
      'users.external_auth_id as user_external_auth_id',
    ])
    .where('organization_memberships.external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function lockUserForProjection(
  executor: DatabaseExecutor,
  userId: string,
) {
  return executor
    .selectFrom('users')
    .selectAll()
    .where('id', '=', userId)
    .forUpdate()
    .executeTakeFirst();
}

export function findPendingOrganizationByIdForProjection(
  executor: DatabaseExecutor,
  orgId: string,
) {
  return executor
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .where('status', '=', 'pending_setup')
    .executeTakeFirst();
}

export function bindPendingOrganizationForProjection(
  executor: DatabaseExecutor,
  input: { orgId: string; externalAuthId: string; now: Date },
) {
  return executor
    .updateTable('organizations')
    .set({ external_auth_id: input.externalAuthId, updated_at: input.now })
    .where('id', '=', input.orgId)
    .where('status', '=', 'pending_setup')
    .where((expression) =>
      expression.or([
        expression('external_auth_id', 'is', null),
        expression('external_auth_id', '=', input.externalAuthId),
      ]),
    )
    .returningAll()
    .executeTakeFirst();
}

export function lockMembershipForProjection(
  executor: DatabaseExecutor,
  membershipId: string,
) {
  return executor
    .selectFrom('organization_memberships')
    .selectAll()
    .where('id', '=', membershipId)
    .forUpdate()
    .executeTakeFirst();
}

export function findInvitationForProjection(
  executor: DatabaseExecutor,
  externalAuthId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('external_auth_id', '=', externalAuthId)
    .executeTakeFirst();
}

export function lockInvitationForProjection(
  executor: DatabaseExecutor,
  invitationId: string,
) {
  return executor
    .selectFrom('organization_invitations')
    .selectAll()
    .where('id', '=', invitationId)
    .forUpdate()
    .executeTakeFirst();
}

export function transitionUserForProjection(
  executor: DatabaseExecutor,
  input: {
    userId: string;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('users')
    .set(input.lifecycle)
    .where('id', '=', input.userId)
    .where('status', '=', 'active')
    .returning('id')
    .executeTakeFirst();
}

export function transitionOrganizationForProjection(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    lifecycle: {
      status: 'disabled';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organizations')
    .set(input.lifecycle)
    .where('id', '=', input.orgId)
    .where('status', '!=', 'disabled')
    .returning('id')
    .executeTakeFirst();
}

export function transitionMembershipForProjection(
  executor: DatabaseExecutor,
  input: {
    membershipId: string;
    lifecycle: {
      status: 'inactive';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_memberships')
    .set(input.lifecycle)
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .returning('id')
    .executeTakeFirst();
}

export function promoteMembershipForProjection(
  executor: DatabaseExecutor,
  input: {
    membershipId: string;
    lifecycle: {
      status: 'active';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_memberships')
    .set({ role: 'admin', ...input.lifecycle })
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .where('role', '=', 'member')
    .returningAll()
    .executeTakeFirst();
}

export function demoteMembershipForProjection(
  executor: DatabaseExecutor,
  input: {
    membershipId: string;
    lifecycle: {
      status: 'active';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_memberships')
    .set({ role: 'member', ...input.lifecycle })
    .where('id', '=', input.membershipId)
    .where('status', '=', 'active')
    .where('role', '=', 'admin')
    .returningAll()
    .executeTakeFirst();
}

export function transitionInvitationForProjection(
  executor: DatabaseExecutor,
  input: {
    invitationId: string;
    lifecycle: {
      status: 'revoked';
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('organization_invitations')
    .set(input.lifecycle)
    .where('id', '=', input.invitationId)
    .where('status', '=', 'pending')
    .returning('id')
    .executeTakeFirst();
}
