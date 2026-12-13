import type { DatabaseExecutor } from './database.js';

const AUTH_EVENT_STREAM = 'auth_events';

export class AuthEventCheckpointBaselineMismatchError extends Error {
  override readonly name = 'AuthEventCheckpointBaselineMismatchError';
}

/** The baseline handed in is not a valid instant, or is in the future. */
export class AuthEventCheckpointBaselineInputError extends Error {
  override readonly name = 'AuthEventCheckpointBaselineInputError';
}

export interface AuthEventCheckpointBaselineVerification {
  readonly streamName: typeof AUTH_EVENT_STREAM;
  readonly baselineAt: Date;
  readonly closedThroughAt: Date;
  readonly hasWindow: boolean;
  readonly hasCursor: boolean;
  readonly hasLease: boolean;
  readonly version: string;
  readonly lastSucceededAt: Date | null;
  readonly createdAt: Date;
}

export async function establishAuthEventCheckpointBaseline(
  database: DatabaseExecutor,
  baselineAt: Date,
): Promise<AuthEventCheckpointBaselineVerification> {
  if (!Number.isFinite(baselineAt.getTime()) || baselineAt > new Date()) {
    throw new AuthEventCheckpointBaselineInputError(
      'Establishing the auth-event checkpoint baseline failed: the baseline must be a past UTC instant',
    );
  }
  await database
    .insertInto('auth_sync_checkpoints')
    .values({
      stream_name: AUTH_EVENT_STREAM,
      baseline_at: baselineAt,
      closed_through_at: baselineAt,
      window_start_at: null,
      window_end_at: null,
      external_cursor: null,
      cursor_issued_at: null,
      lease_token: null,
      lease_expires_at: null,
      version: 0,
      last_succeeded_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .onConflict((conflict) => conflict.column('stream_name').doNothing())
    .execute();
  const checkpoint = await database
    .selectFrom('auth_sync_checkpoints')
    .selectAll()
    .where('stream_name', '=', AUTH_EVENT_STREAM)
    .executeTakeFirstOrThrow();
  if (checkpoint.baseline_at.getTime() !== baselineAt.getTime()) {
    throw new AuthEventCheckpointBaselineMismatchError(
      'Auth-event checkpoint baseline differs from the reviewed deployment input',
    );
  }
  return {
    streamName: AUTH_EVENT_STREAM,
    baselineAt: checkpoint.baseline_at,
    closedThroughAt: checkpoint.closed_through_at,
    hasWindow:
      checkpoint.window_start_at !== null || checkpoint.window_end_at !== null,
    hasCursor: checkpoint.external_cursor !== null,
    hasLease: checkpoint.lease_token !== null,
    version: checkpoint.version,
    lastSucceededAt: checkpoint.last_succeeded_at,
    createdAt: checkpoint.created_at,
  };
}
