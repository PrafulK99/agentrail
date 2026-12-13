import type { LinkageEvent } from '@agentrail/capture-schema';

import type { RawEventStore } from '../../ports/raw-event-store.js';

export interface TelemetryLimits {
  readonly perTrace: number;
  readonly perRun: number;
}

/**
 * The spans a run reads at most of one trace, and of all its traces: past the
 * first a trace is a leaked context and gives no ancestry, past the second the
 * run waits for a smaller stretch. Run truth's window reads by the same
 * bounds, so its relink is projected as the run's was.
 */
export const TELEMETRY_LIMITS: TelemetryLimits = {
  perTrace: 10_000,
  perRun: 50_000,
};
interface Work {
  readonly call_id: string;
  readonly trace_id: string;
  readonly records: number;
}

/** Admit whole traces, never a convenient prefix of their ancestry. */
export function selectTelemetryWork(
  groups: readonly Work[],
  counts: ReadonlyMap<string, number>,
  limits: TelemetryLimits,
) {
  const work: Work[] = [];
  const admitted = new Set<string>();
  const oversized = new Set<string>();
  let spans = 0;
  for (const group of groups) {
    const count = counts.get(group.trace_id) ?? 0;
    if (count > limits.perTrace) oversized.add(group.trace_id);
    else if (!admitted.has(group.trace_id)) {
      if (spans + count > limits.perRun) break;
      admitted.add(group.trace_id);
      spans += count;
    }
    work.push(group);
  }
  return { work, admitted, oversized, spans };
}

/** Bounded evidence from the same repeatable-read snapshot as the entries. */
export async function readTelemetry(
  scope: { readonly orgId: string; readonly workspaceId: string },
  events: readonly LinkageEvent[],
  memberEvents: readonly LinkageEvent[],
  selected: ReturnType<typeof selectTelemetryWork>,
  limits: TelemetryLimits,
  settledBefore: Date,
  raw: RawEventStore,
) {
  // Saved journeys must keep their complete evidence before new pending work
  // spends this run's budget. Otherwise rebuilding from base entries loses it.
  const traceIds = [
    ...new Set([
      ...memberEvents
        .flatMap((event) => (event.span === null ? [] : [event.span.traceId]))
        .sort(),
      ...selected.work.map((group) => group.trace_id).sort(),
      ...events
        .flatMap((event) => (event.span === null ? [] : [event.span.traceId]))
        .sort(),
    ]),
  ];
  const counts = await raw.countTelemetrySpans(scope, traceIds);
  const admitted = new Set<string>();
  const oversized = new Set(selected.oversized);
  const deferred = new Set<string>();
  let spans = 0;
  for (const traceId of traceIds) {
    const count = counts.get(traceId) ?? 0;
    if (count > limits.perTrace) oversized.add(traceId);
    else if (!admitted.has(traceId)) {
      if (spans + count > limits.perRun) deferred.add(traceId);
      else {
        admitted.add(traceId);
        spans += count;
      }
    }
  }
  const admittedIds = [...admitted];
  const records = await raw.telemetrySpans(scope, admittedIds);
  const knownSpans = [
    ...records.map(({ record }) => ({
      traceId: record.traceId,
      spanId: record.spanId,
    })),
    ...events.flatMap((event) => {
      const span = event.span;
      if (span === null || !admitted.has(span.traceId)) return [];
      return [span.spanId, ...span.subtreeSpanIds].map((spanId) => ({
        traceId: span.traceId,
        spanId,
      }));
    }),
  ];
  return {
    completedWork: selected.work.filter(
      (group) => admitted.has(group.trace_id) || oversized.has(group.trace_id),
    ),
    spans: records,
    logs: await raw.telemetryLogSummaries(scope, traceIds, knownSpans),
    oversizedTraceIds: oversized,
    deferredTraceIds: deferred,
    traceSpanCounts: counts,
    // Entry IDs are bounded by the admitted span snapshot. In
    // `clickhouse_settled` the raw store also reads the settled journeys the
    // hot-window prune moved; it reads ClickHouse only where the linker reads
    // outside a PostgreSQL transaction.
    settledEntryIds: await raw.settledEntryIds(
      scope,
      records.flatMap(({ record }) =>
        record.entryEventId === null ? [] : [record.entryEventId],
      ),
      settledBefore,
    ),
  };
}
