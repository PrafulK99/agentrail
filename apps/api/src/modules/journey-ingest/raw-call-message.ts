import {
  RAW_CALL_SCHEMA_VERSION,
  type CaptureLedgerRawCall,
  type WorkerLedgerRawCall,
} from '@agentrail/contracts';

import { InvariantViolationError } from '../../errors/index.js';

/**
 * One call's rows as PostgreSQL holds them: what capture just inserted, or
 * what the repair sweep reads back. A capture-ledger message is a function
 * of these alone, so capture and the repair sweep build the same message,
 * byte for byte, for the same call.
 */
export interface StoredCallRows {
  readonly callId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly sourceId: string;
  readonly receivedAt: Date;
  readonly componentName: string;
  readonly componentVersion: string;
  /** The ledger row's counts. */
  readonly counts: CaptureLedgerRawCall['counts'];
  /** The stored events, as `journey_events.event` holds them. */
  readonly events: readonly unknown[];
  readonly behaviour: readonly {
    readonly id: string;
    readonly page: string;
    readonly frames: unknown;
  }[];
  readonly fingerprints: readonly {
    readonly id: string;
    readonly page: string;
    readonly components: unknown;
  }[];
  /** The tab the frames and fingerprints were stored under; null with neither. */
  readonly tab: string | null;
  /** The stored span records, as `journey_telemetry_spans.record` holds them. */
  readonly spans: readonly unknown[];
  /** The stored log records, as `journey_telemetry_logs.record` holds them. */
  readonly logs: readonly unknown[];
}

type JsonObject = CaptureLedgerRawCall['behaviour'][number];

/** A value as JSON text holds it: what PostgreSQL's `jsonb` gives back. */
function asJson(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function textOf(record: JsonObject, field: string): string {
  const value = record[field];
  if (typeof value !== 'string')
    throw new InvariantViolationError(
      `A stored raw row has no text ${field} to order it by`,
    );
  return value;
}

function byText<Item>(key: (item: Item) => string) {
  return (a: Item, b: Item) => {
    const left = key(a);
    const right = key(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
}

/** The call's message for the queue, written by capture's own ledger. */
export function captureLedgerRawCall(
  rows: StoredCallRows,
): CaptureLedgerRawCall {
  const events = rows.events
    .map(asJson)
    .sort(byText((event) => textOf(event, 'id')));
  const behaviour = rows.behaviour
    .map((batch) =>
      asJson({ id: batch.id, page: batch.page, frames: batch.frames }),
    )
    .sort(byText((batch) => textOf(batch, 'id')));
  const fingerprints = rows.fingerprints
    .map((print) =>
      asJson({ id: print.id, page: print.page, components: print.components }),
    )
    .sort(byText((print) => textOf(print, 'id')));
  const spans = rows.spans
    .map(asJson)
    .sort(
      byText((span) => `${textOf(span, 'traceId')}:${textOf(span, 'spanId')}`),
    );
  const logs = rows.logs
    .map(asJson)
    .sort(byText((log) => textOf(log, 'recordId')));
  return {
    schemaVersion: RAW_CALL_SCHEMA_VERSION,
    ledger: 'capture',
    callId: rows.callId,
    orgId: rows.orgId,
    workspaceId: rows.workspaceId,
    sourceId: rows.sourceId,
    receivedAt: rows.receivedAt.toISOString(),
    component: { name: rows.componentName, version: rows.componentVersion },
    counts: rows.counts,
    tab: behaviour.length + fingerprints.length === 0 ? null : rows.tab,
    events: events.map((event) => ({ event })),
    behaviour,
    fingerprints,
    telemetry: spans.length + logs.length === 0 ? null : { spans, logs },
  };
}

/**
 * What queue-only capture knows of one call when it sends it: everything the
 * ingest worker writes for it, since nothing is in PostgreSQL yet. Its rows are capture's own, deduplicated within
 * the call and stamped, in the order the call sent them.
 */
export interface QueuedCallRows {
  readonly callId: string;
  readonly orgId: string;
  readonly workspaceId: string;
  readonly sourceId: string;
  readonly sourceKind: WorkerLedgerRawCall['sourceKind'];
  readonly route: WorkerLedgerRawCall['route'];
  readonly receivedAt: Date;
  readonly component: WorkerLedgerRawCall['component'];
  readonly preserveSourceSurfaces: boolean;
  readonly counts: WorkerLedgerRawCall['counts'];
  /** Each stamped event with what the call sent beside it. */
  readonly events: readonly {
    readonly event: unknown;
    readonly hashKeyId: string | null;
    readonly performance?: WorkerLedgerRawCall['events'][number]['performance'];
    readonly mcpSpan?: WorkerLedgerRawCall['events'][number]['mcpSpan'];
    readonly mcp?: WorkerLedgerRawCall['events'][number]['mcp'];
  }[];
  readonly behaviour: readonly unknown[];
  readonly fingerprints: readonly unknown[];
  /** The tab the frames and fingerprints are stored under (`''` for none named). */
  readonly tab: string;
  readonly spans: readonly unknown[];
  readonly logs: readonly unknown[];
  readonly payloads: WorkerLedgerRawCall['payloads'];
}

/** The call's message for the queue, whose ledger row the worker writes. */
export function workerLedgerRawCall(rows: QueuedCallRows): WorkerLedgerRawCall {
  const framed = rows.behaviour.length + rows.fingerprints.length > 0;
  return {
    schemaVersion: RAW_CALL_SCHEMA_VERSION,
    ledger: 'worker',
    callId: rows.callId,
    orgId: rows.orgId,
    workspaceId: rows.workspaceId,
    sourceId: rows.sourceId,
    sourceKind: rows.sourceKind,
    route: rows.route,
    receivedAt: rows.receivedAt.toISOString(),
    component: rows.component,
    preserveSourceSurfaces: rows.preserveSourceSurfaces,
    counts: rows.counts,
    tab: framed ? rows.tab : null,
    events: rows.events.map((entry) => ({
      event: asJson(entry.event),
      hashKeyId: entry.hashKeyId,
      ...(entry.performance === undefined
        ? {}
        : { performance: entry.performance }),
      ...(entry.mcpSpan === undefined ? {} : { mcpSpan: entry.mcpSpan }),
      ...(entry.mcp === undefined ? {} : { mcp: entry.mcp }),
    })),
    behaviour: rows.behaviour.map(asJson),
    fingerprints: rows.fingerprints.map(asJson),
    telemetry:
      rows.spans.length + rows.logs.length === 0
        ? null
        : { spans: rows.spans.map(asJson), logs: rows.logs.map(asJson) },
    payloads: rows.payloads,
  };
}
