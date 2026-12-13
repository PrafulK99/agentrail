import {
  sql,
  type ConnectedAppAuthRecordKind,
  type DatabaseExecutor,
} from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';

/**
 * The sign-in server's records. Every read is by an exact key the server handed out,
 * never by a tenant: agentrail/packages/db/AGENTS.md names this table's exception.
 */

export interface StoredRecord {
  readonly payload: Record<string, unknown>;
  readonly consumedAt: Date | null;
}

export interface RecordWrite {
  readonly kind: ConnectedAppAuthRecordKind;
  readonly idHash: Buffer;
  readonly payload: Record<string, unknown>;
  readonly grantId: string | null;
  readonly sessionUid: string | null;
  readonly userCode: string | null;
  readonly expiresAt: Date;
}

/**
 * Writes a record, replacing one with the same key. A replaced record keeps
 * when it was consumed and its polling state: the library saves a record
 * again after changing it, never to undo either.
 */
export async function upsertRecord(
  executor: DatabaseExecutor,
  record: RecordWrite,
): Promise<void> {
  const payload = sql<string>`${JSON.stringify(record.payload)}::jsonb`;
  await executor
    .insertInto('connected_app_auth_records')
    .values({
      kind: record.kind,
      id_hash: record.idHash,
      payload,
      grant_id: record.grantId,
      session_uid: record.sessionUid,
      user_code: record.userCode,
      expires_at: record.expiresAt,
    })
    .onConflict((conflict) =>
      conflict.columns(['kind', 'id_hash']).doUpdateSet({
        payload,
        grant_id: record.grantId,
        session_uid: record.sessionUid,
        user_code: record.userCode,
        expires_at: record.expiresAt,
      }),
    )
    .execute();
}

const LIVE_COLUMNS = ['payload', 'consumed_at'] as const;

function storedRecordOf(
  row: { payload: unknown; consumed_at: Date | null } | undefined,
): StoredRecord | undefined {
  if (row === undefined) return undefined;
  return {
    payload: row.payload as Record<string, unknown>,
    consumedAt: row.consumed_at,
  };
}

/** A record that has not ended, by its kind and the hash of its id. */
export async function findLiveRecord(
  executor: DatabaseExecutor,
  input: { kind: ConnectedAppAuthRecordKind; idHash: Buffer; now: Date },
): Promise<StoredRecord | undefined> {
  const row = await executor
    .selectFrom('connected_app_auth_records')
    .select(LIVE_COLUMNS)
    .where('kind', '=', input.kind)
    .where('id_hash', '=', input.idHash)
    .where('expires_at', '>', input.now)
    .executeTakeFirst();
  return storedRecordOf(row);
}

/** A live session by its uid, which the library looks sessions up by. */
export async function findLiveSessionByUid(
  executor: DatabaseExecutor,
  input: { uid: string; now: Date },
): Promise<StoredRecord | undefined> {
  const row = await executor
    .selectFrom('connected_app_auth_records')
    .select(LIVE_COLUMNS)
    .where('kind', '=', 'session')
    .where('session_uid', '=', input.uid)
    .where('expires_at', '>', input.now)
    .executeTakeFirst();
  return storedRecordOf(row);
}

/** A live device sign-in by the user code the person typed, as the library normalised it. */
export async function findLiveDeviceByUserCode(
  executor: DatabaseExecutor,
  input: { userCode: string; now: Date },
): Promise<StoredRecord | undefined> {
  const row = await executor
    .selectFrom('connected_app_auth_records')
    .select(LIVE_COLUMNS)
    .where('kind', '=', 'device_code')
    .where('user_code', '=', input.userCode)
    .where('expires_at', '>', input.now)
    .executeTakeFirst();
  return storedRecordOf(row);
}

/**
 * Marks a code or refresh token used. False when it already was, or is gone:
 * the second of two concurrent uses learns it here.
 */
export async function consumeRecord(
  executor: DatabaseExecutor,
  input: { kind: ConnectedAppAuthRecordKind; idHash: Buffer; now: Date },
): Promise<boolean> {
  const result = await executor
    .updateTable('connected_app_auth_records')
    .set({ consumed_at: input.now })
    .where('kind', '=', input.kind)
    .where('id_hash', '=', input.idHash)
    .where('consumed_at', 'is', null)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

export async function deleteRecord(
  executor: DatabaseExecutor,
  input: { kind: ConnectedAppAuthRecordKind; idHash: Buffer },
): Promise<void> {
  await executor
    .deleteFrom('connected_app_auth_records')
    .where('kind', '=', input.kind)
    .where('id_hash', '=', input.idHash)
    .execute();
}

/** Ends everything issued under one grant: its codes and tokens. */
export async function deleteRecordsOfGrant(
  executor: DatabaseExecutor,
  grantId: string,
): Promise<void> {
  await executor
    .deleteFrom('connected_app_auth_records')
    .where('grant_id', '=', grantId)
    .execute();
}

/**
 * Moves a self-registered client's end to `expiresAt` when it would end
 * sooner than `renewBefore`: a client in use stays, one nobody uses expires.
 */
export async function renewClientRecord(
  executor: DatabaseExecutor,
  input: { idHash: Buffer; expiresAt: Date; renewBefore: Date },
): Promise<void> {
  await executor
    .updateTable('connected_app_auth_records')
    .set({ expires_at: input.expiresAt })
    .where('kind', '=', 'client')
    .where('id_hash', '=', input.idHash)
    .where('expires_at', '<', input.renewBefore)
    .execute();
}

/**
 * Records a device sign-in's poll and answers whether it came too soon. A
 * poll sooner than the current interval after the last one grows the
 * interval by `step` (RFC 8628 §3.5) and is refused. The row is locked while
 * it is read, so of two polls at once the second sees the first.
 */
export async function recordDevicePoll(
  executor: DatabaseExecutor,
  input: { idHash: Buffer; now: Date; intervalSeconds: number; step: number },
): Promise<'on_time' | 'too_soon' | 'unknown'> {
  const result = await sql<{ too_soon: boolean }>`
    with previous as (
      select
        last_polled_at,
        coalesce(poll_interval_seconds, ${input.intervalSeconds}) as interval_seconds
      from connected_app_auth_records
      where kind = 'device_code'
        and id_hash = ${input.idHash}
        and expires_at > ${input.now}
      for update
    ),
    judged as (
      select
        interval_seconds,
        last_polled_at is not null
          and last_polled_at + make_interval(secs => interval_seconds) > ${input.now}
          as too_soon
      from previous
    )
    update connected_app_auth_records r
    set
      poll_interval_seconds = case
        when judged.too_soon then judged.interval_seconds + ${input.step}
        else judged.interval_seconds
      end,
      last_polled_at = ${input.now}
    from judged
    where r.kind = 'device_code' and r.id_hash = ${input.idHash}
    returning judged.too_soon
  `.execute(executor);
  const [row] = result.rows;
  if (row === undefined) return 'unknown';
  return row.too_soon ? 'too_soon' : 'on_time';
}

/** Deletes up to `limit` ended records, oldest end first; the count deleted. */
export async function deleteEndedRecords(
  executor: DatabaseExecutor,
  input: { now: Date; limit: number },
): Promise<number> {
  const result = await sql`
    delete from connected_app_auth_records r
    using (
      select kind, id_hash from connected_app_auth_records
      where expires_at <= ${input.now}
      order by expires_at
      limit ${input.limit}
    ) ended
    where r.kind = ended.kind and r.id_hash = ended.id_hash
  `.execute(executor);
  if (result.numAffectedRows === undefined) {
    throw new InvariantViolationError(
      'PostgreSQL reported no row count for a delete',
    );
  }
  return Number(result.numAffectedRows);
}
