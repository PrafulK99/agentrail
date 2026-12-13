import {
  linkageEventSchema,
  type LinkageEvent,
} from '@agentrail/capture-schema';
import { describe, expect, it } from 'vitest';

import { normalizeOtlp } from '../../src/modules/journey-ingest/otlp-normalize.js';
import {
  projectTelemetry,
  type StoredTelemetrySpan,
  type StoredTelemetryLogSummary,
} from '../../src/modules/journey-linking/telemetry-projection.js';
import { selectTelemetryWork } from '../../src/modules/journey-linking/telemetry-snapshot.js';

const TRACE = '1'.repeat(32);
const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const C = 'c'.repeat(16);
const D = 'd'.repeat(16);
const NOW = 1_793_743_200_000;

function capture(
  rows: readonly { id: string; parent?: string; kind?: number }[],
) {
  const batch = normalizeOtlp({
    signal: 'traces',
    request: {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'agentrail-api' } },
              {
                key: 'agentrail.component.name',
                value: { stringValue: 'agentrail-node' },
              },
            ],
          },
          scopeSpans: [
            {
              spans: rows.map((row) => ({
                traceId: TRACE,
                spanId: row.id,
                parentSpanId: row.parent,
                name: 'request',
                kind: row.kind ?? 2,
                startTimeUnixNano: `${NOW}000000`,
                endTimeUnixNano: `${NOW + 10}000000`,
              })),
            },
          ],
        },
      ],
    },
  });
  return {
    events: batch.events.map(({ event }) =>
      linkageEventSchema.parse({
        ...event,
        tenant: 'workspace',
        observedAt: NOW,
        hashKeyId: null,
      }),
    ),
    spans: batch.spans.map((record): StoredTelemetrySpan => ({
      record,
      receivedAt: NOW + 100,
    })),
  };
}

const log = (spanId: string | null, logs = 1): StoredTelemetryLogSummary => ({
  traceId: TRACE,
  spanId,
  logs,
  errors: logs,
  maxSeverity: 17,
  errorTypes: 1,
  exampleErrorType: 'DownstreamUnavailable',
  latestReceivedAt: NOW + 200,
});

describe('backend evidence projection', () => {
  // Fails if supporting ancestry/log ownership can jump to another service or instance without an owning entry.
  it.each(['service', 'instance'] as const)(
    'stops at an unexplained %s boundary and accepts an explicit downstream entry',
    (boundary) => {
      const input = capture([{ id: A }, { id: B, parent: A, kind: 1 }]);
      const spans = input.spans.map((span) =>
        span.record.spanId === B
          ? {
              ...span,
              record: {
                ...span.record,
                serviceName:
                  boundary === 'service'
                    ? 'background-worker'
                    : span.record.serviceName,
                serviceInstanceId:
                  boundary === 'instance'
                    ? 'worker-instance'
                    : span.record.serviceInstanceId,
              },
            }
          : span,
      );
      const result = projectTelemetry({
        ...input,
        spans,
        logs: [log(B)],
        oversizedTraceIds: new Set(),
      });
      expect(result.events[0]?.span?.subtreeSpanIds).toEqual([]);
      expect(result.logs).toEqual([]);
      expect(
        result.diagnostics.some(
          (diagnostic) => diagnostic.reason === 'resource_boundary',
        ),
      ).toBe(true);
      const complete = capture([
        { id: A },
        { id: C, parent: A },
        { id: B, parent: C, kind: 1 },
      ]);
      const owned = complete.spans.map((span) =>
        span.record.spanId === A
          ? span
          : {
              ...span,
              record: {
                ...span.record,
                serviceName: 'background-worker',
                serviceInstanceId: 'worker-instance',
              },
            },
      );
      const projected = projectTelemetry({
        ...complete,
        events: complete.events.map((event) =>
          event.id === complete.events[0]?.id
            ? event
            : {
                ...event,
                resource: {
                  serviceName: 'background-worker',
                  serviceInstanceId: 'worker-instance',
                },
              },
        ),
        spans: owned,
        logs: [log(B)],
        oversizedTraceIds: new Set(),
      });
      expect(projected.events[0]?.span?.subtreeSpanIds).toEqual([]);
      expect(projected.events[1]?.span?.subtreeSpanIds).toEqual([B]);
      expect(projected.logs[0]?.eventId).toBe(complete.events[1]?.id);
    },
  );

  // Fails if repeated trace groups consume the budget twice or oversized work stalls it.
  it('charges each trace once and leaves only whole groups for the next run', () => {
    const groups = ['first', 'first', 'second', 'oversized'].map(
      (trace_id, index) => ({ call_id: `call-${index}`, trace_id, records: 1 }),
    );
    const counts = new Map([
      ['first', 2],
      ['second', 2],
      ['oversized', 3],
    ]);
    const limits = { perTrace: 2, perRun: 2 };
    const first = selectTelemetryWork(groups, counts, limits);
    expect(first.work).toEqual(groups.slice(0, 2));
    expect(first.spans).toBe(2);
    const next = selectTelemetryWork(groups.slice(2), counts, limits);
    expect(next.work).toEqual(groups.slice(2));
    expect([...next.admitted]).toEqual(['second']);
    expect([...next.oversized]).toEqual(['oversized']);
  });
  // Fails if ownership depends on arrival order or crosses a nested entry.
  it('folds exact ancestry to the nearest entry with deterministic order', () => {
    const input = capture([
      { id: A },
      { id: B, parent: A, kind: 3 },
      { id: C, parent: B },
      { id: D, parent: C, kind: 1 },
    ]);
    const projected = projectTelemetry({
      ...input,
      logs: [],
      oversizedTraceIds: new Set(),
    });
    expect(projected.events.map((event) => event.span?.subtreeSpanIds)).toEqual(
      [[B], [D]],
    );
    expect(projected.events.map((event) => event.id)).toEqual(
      input.events.map((event) => event.id),
    );
    expect(
      projectTelemetry({
        ...input,
        spans: [...input.spans].reverse(),
        logs: [],
        oversizedTraceIds: new Set(),
      }),
    ).toEqual(projected);
    expect(input.events[0]?.span?.subtreeSpanIds).toEqual([]);
    const missingNested = projectTelemetry({
      ...input,
      events: input.events.slice(0, 1),
      logs: [],
      oversizedTraceIds: new Set(),
    });
    expect(missingNested.events[0]?.span?.subtreeSpanIds).toEqual([B]);
    expect(missingNested.diagnostics).toContainEqual({
      traceId: TRACE,
      reason: 'missing_entry',
      records: 2,
    });
  });

  // Fails if an absent/cyclic/colliding parent is guessed from shared trace IDs.
  it('refuses ambiguous ancestry without assigning an unrelated entry', () => {
    const input = capture([
      { id: A },
      { id: B, parent: D, kind: 1 },
      { id: C, parent: D, kind: 1 },
      { id: D, parent: C, kind: 1 },
    ]);
    const result = projectTelemetry({
      ...input,
      logs: [log(B), log(null, 2)],
      oversizedTraceIds: new Set(),
    });
    expect(result.events[0]?.span).toBeNull();
    expect(result.logs).toEqual([]);
    expect(
      result.diagnostics.some((row) => row.reason === 'ancestry_cycle'),
    ).toBe(true);
    expect(
      result.diagnostics
        .filter((row) => row.reason === 'unmatched_logs')
        .reduce((sum, row) => sum + row.records, 0),
    ).toBe(3);
    const entryCycle = capture([
      { id: A, parent: C },
      { id: B, parent: A, kind: 3 },
      { id: C, parent: B },
    ]);
    expect(
      projectTelemetry({
        ...entryCycle,
        logs: [],
        oversizedTraceIds: new Set(),
      }).events.every((event) => event.span === null),
    ).toBe(true);
    const collision = projectTelemetry({
      ...input,
      spans: [
        ...input.spans,
        {
          ...input.spans[0]!,
          record: {
            ...input.spans[0]!.record,
            serviceInstanceId: 'other-process',
          },
        },
      ],
      logs: [],
      oversizedTraceIds: new Set(),
    });
    expect(
      collision.diagnostics.some((row) => row.reason === 'ambiguous_span'),
    ).toBe(true);
    expect(collision.events[0]?.span).toBeNull();
  });

  // Fails if correlated logs attach to every step of a trace or reveal bodies.
  it('attaches log summaries only to the span owner and records incomplete evidence', () => {
    const input = capture([
      { id: A },
      { id: B, parent: A, kind: 3 },
      { id: C, parent: B },
    ]);
    const result = projectTelemetry({
      ...input,
      logs: [log(B, 3), log(C), log(null, 2)],
      oversizedTraceIds: new Set(),
    });
    expect(result.logs.map((row) => [row.eventId, row.logs])).toEqual([
      [`otel:${TRACE}:${A}`, 3],
      [`otel:${TRACE}:${C}`, 1],
    ]);
    expect(result.events.map((event) => event.observedAt)).toEqual([
      NOW + 200,
      NOW + 200,
    ]);
    expect(result.diagnostics).toContainEqual({
      traceId: TRACE,
      reason: 'unmatched_logs',
      records: 2,
    });
    const absent = capture([{ id: A }, { id: B, parent: D, kind: 3 }]);
    expect(
      projectTelemetry({ ...absent, logs: [], oversizedTraceIds: new Set() })
        .diagnostics,
    ).toContainEqual({ traceId: TRACE, reason: 'missing_parent', records: 1 });
  });

  // Fails if a bounded-out trace still supplies trace proofs or blocks other traces.
  it('disables oversized trace evidence while preserving ordinary events', () => {
    const input = capture([{ id: A }, { id: B, parent: A }]);
    const unrelated: LinkageEvent = {
      ...input.events[0]!,
      id: 'ordinary',
      span: null,
    };
    const result = projectTelemetry({
      ...input,
      events: [...input.events, unrelated],
      logs: [],
      oversizedTraceIds: new Set([TRACE]),
    });
    expect(result.events).toHaveLength(3);
    expect(result.events.map((event) => event.span)).toEqual([
      null,
      null,
      null,
    ]);
    expect(result.diagnostics).toContainEqual({
      traceId: TRACE,
      reason: 'trace_evidence_limit',
      records: 2,
    });
  });
});
