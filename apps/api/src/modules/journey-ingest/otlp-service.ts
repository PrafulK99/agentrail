import { isDeepStrictEqual } from 'node:util';

import type { DatabaseExecutor } from '@agentrail/db';

import { ConflictError } from '../../errors/index.js';
import type { JourneyIngestSource } from './ingest-service.js';
import {
  findTelemetryLogs,
  findTelemetrySpans,
  insertTelemetryLogs,
  insertTelemetrySpans,
  insertTelemetryWork,
} from './otlp-repository.js';
import type {
  NormalizedTelemetryBatch,
  TelemetrySpan,
  TelemetryLog,
} from './otlp-schema.js';

export interface TelemetryRecordCounts {
  readonly accepted: number;
  readonly duplicates: number;
}

export interface TelemetryIngestCounts {
  readonly events: TelemetryRecordCounts;
  readonly spans: TelemetryRecordCounts;
  readonly logs: TelemetryRecordCounts;
}

export function spanKey(span: {
  readonly traceId: string;
  readonly spanId: string;
}): string {
  return `${span.traceId}:${span.spanId}`;
}

export function refusedTelemetryResend(): ConflictError {
  return new ConflictError(
    'An OTLP record differs from the stored record with that ID. Keep record IDs stable only for unchanged records.',
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameModelRecord(
  stored: Record<string, unknown>,
  sent: Record<string, unknown>,
): boolean {
  const { model: held, ...storedFacts } = stored;
  const { model: incoming, ...sentFacts } = sent;
  return (
    (held === undefined || incoming === undefined || held === incoming) &&
    isDeepStrictEqual(storedFacts, sentFacts)
  );
}

/** Compare copies across the model rollout, whether in one call or a resend. */
export function sameOtlpResend(
  stored: unknown,
  sent: unknown,
  record: 'span' | 'event',
): boolean {
  if (!isRecord(stored) || !isRecord(sent)) return false;
  const held = JSON.parse(JSON.stringify(stored)) as Record<string, unknown>;
  const json = JSON.parse(JSON.stringify(sent)) as Record<string, unknown>;
  if (record === 'span') return sameModelRecord(held, json);
  const { actor: storedActor, ...storedFacts } = held;
  const { actor: sentActor, ...sentFacts } = json;
  return (
    isRecord(storedActor) &&
    isRecord(sentActor) &&
    sameModelRecord(storedActor, sentActor) &&
    isDeepStrictEqual(storedFacts, sentFacts)
  );
}

/** Part of the existing ingest transaction, never an independent second commit. */
export async function storeTelemetry(
  tx: DatabaseExecutor,
  call: JourneyIngestSource & {
    readonly callId: string;
    readonly receivedAt: Date;
  },
  batch: Pick<NormalizedTelemetryBatch, 'spans' | 'logs'>,
): Promise<{ spans: TelemetrySpan[]; logs: TelemetryLog[] }> {
  const spans = await insertTelemetrySpans(tx, call, batch.spans);
  if (batch.spans.length > 0) {
    const held = new Map(
      (await findTelemetrySpans(tx, call, batch.spans)).map((row) => [
        `${row.trace_id}:${row.span_id}`,
        row.record,
      ]),
    );
    for (const span of batch.spans)
      if (!sameOtlpResend(held.get(spanKey(span)), span, 'span'))
        throw refusedTelemetryResend();
  }
  const logs = await insertTelemetryLogs(tx, call, batch.logs);
  if (batch.logs.length > 0) {
    const held = new Map(
      (
        await findTelemetryLogs(
          tx,
          call,
          batch.logs.map((record) => record.recordId),
        )
      ).map((row) => [row.record_id, row.record]),
    );
    for (const log of batch.logs)
      if (
        !isDeepStrictEqual(
          held.get(log.recordId),
          JSON.parse(JSON.stringify(log)),
        )
      )
        throw refusedTelemetryResend();
  }
  const groups = new Map<string, number>();
  for (const record of [...spans, ...logs]) {
    const traceId = record.trace_id ?? '';
    groups.set(traceId, (groups.get(traceId) ?? 0) + 1);
  }
  await insertTelemetryWork(
    tx,
    call,
    [...groups].map(([traceId, records]) => ({ traceId, records })),
  );
  const spanIds = new Set(
    spans.map((record) =>
      spanKey({ traceId: record.trace_id, spanId: record.span_id }),
    ),
  );
  const logIds = new Set(logs.map((record) => record.record_id));
  return {
    spans: batch.spans.filter((span) => spanIds.has(spanKey(span))),
    logs: batch.logs.filter((log) => logIds.has(log.recordId)),
  };
}
