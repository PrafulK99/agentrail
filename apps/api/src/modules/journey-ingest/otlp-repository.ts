import { sql, type DatabaseExecutor } from '@agentrail/db';

import type { TelemetryLog, TelemetrySpan } from './otlp-schema.js';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}
interface Call extends Scope {
  readonly sourceId: string;
  readonly callId: string;
  readonly receivedAt: Date;
}

/** Bound each statement's parameters, not the accepted batch's total evidence. */
const RECORDS_PER_INSERT = 500;

export async function insertTelemetrySpans(
  executor: DatabaseExecutor,
  call: Call,
  records: readonly TelemetrySpan[],
) {
  const ordered = [...records].sort((a, b) =>
    `${a.traceId}:${a.spanId}`.localeCompare(`${b.traceId}:${b.spanId}`),
  );
  const inserted: { trace_id: string; span_id: string }[] = [];
  for (let at = 0; at < ordered.length; at += RECORDS_PER_INSERT) {
    // One transaction connection; chunks acquire overlapping keys in one order.
    // eslint-disable-next-line no-await-in-loop
    const rows = await executor
      .insertInto('journey_telemetry_spans')
      .values(
        ordered.slice(at, at + RECORDS_PER_INSERT).map((record) => ({
          org_id: call.orgId,
          workspace_id: call.workspaceId,
          source_id: call.sourceId,
          call_id: call.callId,
          received_at: call.receivedAt,
          trace_id: record.traceId,
          span_id: record.spanId,
          record: JSON.stringify(record),
        })),
      )
      .onConflict((conflict) =>
        conflict
          .columns(['org_id', 'workspace_id', 'trace_id', 'span_id'])
          .doNothing(),
      )
      .returning(['trace_id', 'span_id'])
      .execute();
    inserted.push(...rows);
  }
  return inserted;
}

export function findTelemetrySpans(
  executor: DatabaseExecutor,
  scope: Scope,
  records: readonly TelemetrySpan[],
) {
  return executor
    .selectFrom('journey_telemetry_spans')
    .select(['trace_id', 'span_id', 'record'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      sql<boolean>`(trace_id, span_id) in (
      select * from unnest(${records.map((record) => record.traceId)}::text[], ${records.map((record) => record.spanId)}::text[])
    )`,
    )
    .execute();
}

export async function insertTelemetryLogs(
  executor: DatabaseExecutor,
  call: Call,
  records: readonly TelemetryLog[],
) {
  const ordered = [...records].sort((a, b) =>
    a.recordId.localeCompare(b.recordId),
  );
  const inserted: { record_id: string; trace_id: string | null }[] = [];
  for (let at = 0; at < ordered.length; at += RECORDS_PER_INSERT) {
    // One transaction connection; chunks acquire overlapping keys in one order.
    // eslint-disable-next-line no-await-in-loop
    const rows = await executor
      .insertInto('journey_telemetry_logs')
      .values(
        ordered.slice(at, at + RECORDS_PER_INSERT).map((record) => ({
          org_id: call.orgId,
          workspace_id: call.workspaceId,
          source_id: call.sourceId,
          call_id: call.callId,
          received_at: call.receivedAt,
          record_id: record.recordId,
          trace_id: record.traceId,
          span_id: record.spanId,
          record: JSON.stringify(record),
        })),
      )
      .onConflict((conflict) =>
        conflict.columns(['org_id', 'workspace_id', 'record_id']).doNothing(),
      )
      .returning(['record_id', 'trace_id'])
      .execute();
    inserted.push(...rows);
  }
  return inserted;
}

export function findTelemetryLogs(
  executor: DatabaseExecutor,
  scope: Scope,
  ids: readonly string[],
) {
  return executor
    .selectFrom('journey_telemetry_logs')
    .select(['record_id', 'record'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('record_id', '=', sql<string>`any(${ids}::text[])`)
    .execute();
}

export async function insertTelemetryWork(
  executor: DatabaseExecutor,
  scope: Scope & { readonly callId: string },
  groups: readonly { readonly traceId: string; readonly records: number }[],
): Promise<void> {
  for (let at = 0; at < groups.length; at += RECORDS_PER_INSERT) {
    // Work groups share the call's transaction and its connection.
    // eslint-disable-next-line no-await-in-loop
    await executor
      .insertInto('journey_telemetry_work')
      .values(
        groups.slice(at, at + RECORDS_PER_INSERT).map((group) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          call_id: scope.callId,
          trace_id: group.traceId,
          records: group.records,
          linked_run_id: null,
        })),
      )
      .execute();
  }
}
