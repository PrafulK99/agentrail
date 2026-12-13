import { z } from 'zod';

import {
  SURFACES,
  linkageEventSchema,
  modelNameSchema,
  type LinkageEvent,
  type Surface,
} from './event.js';

/**
 * The OpenTelemetry records a linking run reads beside its events, as the
 * collector stores them, and what a run makes of them (a telemetry
 * projection): each span and log summary owned by the event whose request it
 * belongs to, and what could not be placed, by reason. A data shape only.
 */

const text = z
  .string()
  .max(4_096)
  .refine((value) => value.isWellFormed() && !value.includes('\u0000'));
const traceId = z
  .string()
  .regex(/^[0-9a-f]{32}$/iu)
  .refine((value) => !/^0+$/u.test(value))
  .transform((value) => value.toLowerCase());
const spanId = z
  .string()
  .regex(/^[0-9a-f]{16}$/iu)
  .refine((value) => !/^0+$/u.test(value))
  .transform((value) => value.toLowerCase());
const spanContext = z.object({ traceId, spanId });

export interface TelemetryResource {
  readonly schemaVersion: 1;
  readonly serviceName: string;
  readonly serviceInstanceId: string | null;
  readonly componentName: string;
  readonly componentVersion: string;
  readonly hashKeyId: string | null;
  readonly surfaces: readonly Surface[] | null;
}

export interface TelemetrySpan extends TelemetryResource {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly kind: number;
  readonly start: number;
  readonly end: number;
  readonly scopeName: string | null;
  readonly links: readonly { traceId: string; spanId: string }[];
  readonly entryEventId: string | null;
  readonly model?: string | undefined;
  readonly errorType: string | null;
  readonly status: number;
}

/** A stored span record, read independently of the transport it came by. */
export const telemetrySpanRecordSchema: z.ZodType<TelemetrySpan> = z
  .object({
    schemaVersion: z.literal(1),
    serviceName: text.min(1),
    serviceInstanceId: text.nullable(),
    componentName: text,
    componentVersion: text,
    hashKeyId: z.string().nullable(),
    surfaces: z.array(z.enum(SURFACES)).nullable(),
    traceId,
    spanId,
    parentSpanId: spanId.nullable(),
    name: text,
    kind: z.number().int().min(0).max(5),
    start: z.number().finite(),
    end: z.number().finite(),
    scopeName: text.nullable(),
    links: z.array(spanContext),
    entryEventId: z.string().nullable(),
    model: modelNameSchema.optional(),
    errorType: text.nullable(),
    status: z.number().int().min(0).max(2),
  })
  .strict();

export interface StoredTelemetrySpan {
  readonly record: TelemetrySpan;
  readonly receivedAt: number;
}

/** One trace's or span's logs as a run reads them: counted, never their text. */
export const logSummarySchema = z.object({
  traceId: z.string(),
  spanId: z.string().nullable(),
  logs: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  maxSeverity: z.number().int().min(0).max(24),
  errorTypes: z.number().int().nonnegative(),
  exampleErrorType: z.string().nullable(),
  latestReceivedAt: z.number().finite(),
});
export type StoredTelemetryLogSummary = z.infer<typeof logSummarySchema>;

/** Why records of a trace were left unplaced. */
export const TELEMETRY_DIAGNOSTIC_REASONS = [
  'missing_parent',
  'resource_boundary',
  'missing_entry',
  'ancestry_cycle',
  'ambiguous_span',
  'unmatched_logs',
  'trace_evidence_limit',
  'segment_evidence_limit',
  'outside_open_window',
] as const;
export type TelemetryDiagnosticReason =
  (typeof TELEMETRY_DIAGNOSTIC_REASONS)[number];

export const telemetryDiagnosticSchema = z.object({
  traceId: z.string(),
  reason: z.enum(TELEMETRY_DIAGNOSTIC_REASONS),
  records: z.number().int().nonnegative(),
});
export type TelemetryDiagnostic = z.infer<typeof telemetryDiagnosticSchema>;

export const telemetryProjectionSchema = z.object({
  schemaVersion: z.literal(1),
  events: z.array(linkageEventSchema),
  logs: z.array(logSummarySchema.extend({ eventId: z.string() })),
  diagnostics: z.array(telemetryDiagnosticSchema),
});
export type TelemetryProjection = z.infer<typeof telemetryProjectionSchema>;

/** What a run hands `projectTelemetry`: its events, and the records read beside them. */
export interface TelemetryInput {
  readonly events: readonly LinkageEvent[];
  readonly spans: readonly StoredTelemetrySpan[];
  readonly logs: readonly StoredTelemetryLogSummary[];
  /** Traces with more records than a run reads: none of theirs is placed. */
  readonly oversizedTraceIds: ReadonlySet<string>;
  /** Each trace's whole record count, where more were stored than read. */
  readonly traceSpanCounts?: ReadonlyMap<string, number>;
  /** Traces whose records a later run reads: none of theirs is placed now. */
  readonly deferredTraceIds?: ReadonlySet<string>;
  /** Entry steps of journeys already settled: spans entered there stay out. */
  readonly settledEntryIds?: ReadonlySet<string>;
}

/** Where a span belongs: an event of the run, or the reason it belongs to none. */
type Owner =
  { readonly eventId: string } | { readonly reason: TelemetryDiagnosticReason };

const keyOf = (trace: string, span: string) => `${trace}:${span}`;

const parentKeyOf = (record: TelemetrySpan) =>
  record.parentSpanId === null
    ? null
    : keyOf(record.traceId, record.parentSpanId);

/** Records left unplaced, summed by trace and reason. */
class Diagnostics {
  readonly #byKey = new Map<string, TelemetryDiagnostic>();

  add(traceId: string, reason: TelemetryDiagnosticReason, records: number) {
    const key = `${traceId}:${reason}`;
    const held = this.#byKey.get(key)?.records ?? 0;
    this.#byKey.set(key, { traceId, reason, records: held + records });
  }

  sorted(): TelemetryDiagnostic[] {
    return [...this.#byKey.values()].sort(
      (a, b) =>
        a.traceId.localeCompare(b.traceId) || a.reason.localeCompare(b.reason),
    );
  }
}

/** Two records are the same when every field is, an absent one and an undefined one apart; key order aside. */
function sameRecord(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameRecord(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
  );
}

/** What every step of a projection reads and adds to. */
interface Projection {
  readonly diagnostics: Diagnostics;
  /** Traces none of whose records are placed. */
  readonly blocked: Set<string>;
  readonly spans: Map<string, StoredTelemetrySpan>;
}

/** The records by span; one span stored twice differently makes its trace unreadable. */
function indexSpans(
  input: TelemetryInput,
  projection: Projection,
): Map<string, number> {
  const perTrace = new Map<string, number>();
  for (const stored of input.spans) {
    const { traceId, spanId } = stored.record;
    const key = keyOf(traceId, spanId);
    const held = projection.spans.get(key);
    if (held === undefined)
      perTrace.set(traceId, (perTrace.get(traceId) ?? 0) + 1);
    else if (!sameRecord(held.record, stored.record)) {
      projection.blocked.add(traceId);
      projection.diagnostics.add(traceId, 'ambiguous_span', 1);
    }
    projection.spans.set(key, stored);
  }
  return perTrace;
}

/** A parent chain that loops makes its trace unreadable; entries included. */
function blockCycles({ spans, blocked, diagnostics }: Projection) {
  const walked = new Set<string>();
  for (const [start, stored] of spans) {
    const { traceId } = stored.record;
    if (walked.has(start) || blocked.has(traceId)) continue;
    const order = new Map<string, number>();
    let at: string | null = start;
    while (at !== null && !walked.has(at)) {
      const seenAt = order.get(at);
      if (seenAt !== undefined) {
        blocked.add(traceId);
        diagnostics.add(traceId, 'ancestry_cycle', order.size - seenAt);
        break;
      }
      const record = spans.get(at)?.record;
      if (record === undefined) break;
      order.set(at, order.size);
      at = parentKeyOf(record);
    }
    for (const key of order.keys()) walked.add(key);
  }
}

/**
 * The spans each event claims. A browser claims only its own span, and never
 * one a server stored; two browsers claiming one span lose it; two other
 * events claiming one span make the trace unreadable.
 */
function claimedOwners(
  events: readonly LinkageEvent[],
  projection: Projection,
): Map<string, Owner> {
  const claims = new Map<string, LinkageEvent>();
  const contested = new Set<string>();
  const claim = (key: string, event: LinkageEvent, traceId: string) => {
    const held = claims.get(key);
    if (held === undefined) claims.set(key, event);
    else if (held.id === event.id) return;
    else if (event.surface === 'browser') {
      if (held.surface !== 'browser') return;
      claims.delete(key);
      contested.add(key);
    } else if (held.surface === 'browser') claims.set(key, event);
    else {
      projection.blocked.add(traceId);
      projection.diagnostics.add(traceId, 'ambiguous_span', 1);
    }
  };
  for (const event of events) {
    const { span } = event;
    if (span === null) continue;
    const browser = event.surface === 'browser';
    const ids = browser ? [span.spanId] : [span.spanId, ...span.subtreeSpanIds];
    for (const id of ids) {
      const key = keyOf(span.traceId, id);
      if (browser && (contested.has(key) || projection.spans.has(key)))
        continue;
      claim(key, event, span.traceId);
    }
  }
  return new Map(
    [...claims].map(([key, event]): [string, Owner] => [
      key,
      { eventId: event.id },
    ]),
  );
}

/** A span entered at a step outside the run is not this run's to place. */
function markEntries(
  input: TelemetryInput,
  spans: ReadonlyMap<string, StoredTelemetrySpan>,
  owners: Map<string, Owner>,
) {
  const eventIds = new Set(input.events.map((event) => event.id));
  for (const [key, { record }] of spans) {
    const entry = record.entryEventId;
    if (entry === null) continue;
    if (input.settledEntryIds?.has(entry) === true)
      owners.set(key, { reason: 'outside_open_window' });
    else if (!eventIds.has(entry)) owners.set(key, { reason: 'missing_entry' });
  }
}

/** Why a span with no owner of its own has none: the next step up, or nothing. */
function stepUp(
  record: TelemetrySpan | undefined,
  spans: ReadonlyMap<string, StoredTelemetrySpan>,
): { readonly reason: TelemetryDiagnosticReason } | { readonly next: string } {
  if (record === undefined) return { reason: 'missing_parent' };
  const parentKey = parentKeyOf(record);
  if (parentKey === null) return { reason: 'missing_entry' };
  const parent = spans.get(parentKey)?.record;
  if (
    parent !== undefined &&
    (parent.serviceName !== record.serviceName ||
      parent.serviceInstanceId !== record.serviceInstanceId)
  )
    return { reason: 'resource_boundary' };
  return { next: parentKey };
}

/** The owner of a span: its own, else its nearest owned ancestor's on one resource. */
function ownerOf(
  key: string,
  spans: ReadonlyMap<string, StoredTelemetrySpan>,
  owners: Map<string, Owner>,
): Owner {
  const path: string[] = [];
  const onPath = new Set<string>();
  let at = key;
  let found: Owner | undefined = owners.get(at);
  while (found === undefined) {
    if (onPath.has(at)) {
      found = { reason: 'ancestry_cycle' };
      break;
    }
    const record = spans.get(at)?.record;
    if (record !== undefined) {
      path.push(at);
      onPath.add(at);
    }
    const step = stepUp(record, spans);
    if ('reason' in step) {
      found = step;
      break;
    }
    at = step.next;
    found = owners.get(at);
  }
  for (const visited of path) owners.set(visited, found);
  return found;
}

/** What the placed records add to each event. */
interface Placed {
  readonly receipts: Map<string, number>;
  readonly subtrees: Map<string, Set<string>>;
  readonly models: Map<string, Set<string>>;
}

function addTo(map: Map<string, Set<string>>, key: string, value: string) {
  const held = map.get(key) ?? new Set<string>();
  held.add(value);
  map.set(key, held);
}

function receive(placed: Placed, eventId: string, at: number) {
  placed.receipts.set(
    eventId,
    Math.max(placed.receipts.get(eventId) ?? -Infinity, at),
  );
}

function placeSpans(
  projection: Projection,
  owners: Map<string, Owner>,
  placed: Placed,
) {
  for (const [key, stored] of projection.spans) {
    const { record } = stored;
    if (projection.blocked.has(record.traceId)) continue;
    const owner = ownerOf(key, projection.spans, owners);
    if ('reason' in owner) {
      projection.diagnostics.add(record.traceId, owner.reason, 1);
      continue;
    }
    addTo(placed.subtrees, owner.eventId, record.spanId);
    if (record.model !== undefined)
      addTo(placed.models, owner.eventId, record.model);
    receive(placed, owner.eventId, stored.receivedAt);
  }
}

function placeLogs(
  summaries: readonly StoredTelemetryLogSummary[],
  projection: Projection,
  owners: ReadonlyMap<string, Owner>,
  placed: Placed,
): TelemetryProjection['logs'] {
  const logs: TelemetryProjection['logs'] = [];
  for (const summary of summaries) {
    const owner =
      summary.spanId === null || projection.blocked.has(summary.traceId)
        ? undefined
        : owners.get(keyOf(summary.traceId, summary.spanId));
    if (owner === undefined || 'reason' in owner) {
      projection.diagnostics.add(
        summary.traceId,
        'unmatched_logs',
        summary.logs,
      );
      continue;
    }
    logs.push({ ...summary, eventId: owner.eventId });
    receive(placed, owner.eventId, summary.latestReceivedAt);
  }
  return logs.sort(
    (a, b) =>
      a.eventId.localeCompare(b.eventId) ||
      (a.spanId ?? '').localeCompare(b.spanId ?? ''),
  );
}

/** Its declared model, unless the spans placed on it named another. */
function modelOf(
  event: LinkageEvent,
  names: Set<string> | undefined,
): LinkageEvent['actor']['model'] {
  const declared = event.actor.model;
  if (names === undefined || declared === null) return declared;
  if (declared !== undefined) names.add(declared);
  return names.size === 1 ? [...names][0] : null;
}

/** An event as the run links it: its placed spans in its subtree, its model and receipt updated. */
function projectEvent(
  event: LinkageEvent,
  projection: Projection,
  placed: Placed,
): LinkageEvent {
  const model = modelOf(event, placed.models.get(event.id));
  const { span } = event;
  const browser = event.surface === 'browser';
  const dropped =
    span === null ||
    projection.blocked.has(span.traceId) ||
    (browser && projection.spans.has(keyOf(span.traceId, span.spanId)));
  return {
    ...event,
    actor: model === undefined ? event.actor : { ...event.actor, model },
    observedAt: Math.max(
      event.observedAt,
      placed.receipts.get(event.id) ?? event.observedAt,
    ),
    span: dropped
      ? null
      : {
          ...span,
          subtreeSpanIds: [
            ...new Set([
              ...(browser ? [] : span.subtreeSpanIds),
              ...(placed.subtrees.get(event.id) ?? []),
            ]),
          ]
            .filter((id) => id !== span.spanId)
            .sort(),
        },
  };
}

/**
 * Places a run's OpenTelemetry records on its events. A span belongs to the
 * event that claims it (its own span, or one of its subtree's), or to the
 * event its nearest claimed ancestor on the same service instance belongs
 * to; a log summary to its span's event. What cannot be placed is counted
 * by reason. Each event comes back with the spans placed on it added to its
 * subtree, its declared model reconciled with theirs, and its receive time
 * moved to the latest record placed on it. Pure: no clock, I/O or batch
 * order decides ownership.
 */
export function projectTelemetry(input: TelemetryInput): TelemetryProjection {
  const projection: Projection = {
    diagnostics: new Diagnostics(),
    blocked: new Set([
      ...input.oversizedTraceIds,
      ...(input.deferredTraceIds ?? []),
    ]),
    spans: new Map(),
  };
  const perTrace = indexSpans(input, projection);
  const recordsOf = (traceId: string) =>
    input.traceSpanCounts?.get(traceId) ?? perTrace.get(traceId) ?? 0;
  for (const traceId of input.oversizedTraceIds)
    projection.diagnostics.add(
      traceId,
      'trace_evidence_limit',
      recordsOf(traceId),
    );
  for (const traceId of input.deferredTraceIds ?? [])
    projection.diagnostics.add(
      traceId,
      'segment_evidence_limit',
      recordsOf(traceId),
    );
  blockCycles(projection);
  const owners = claimedOwners(input.events, projection);
  markEntries(input, projection.spans, owners);
  const placed: Placed = {
    receipts: new Map(),
    subtrees: new Map(),
    models: new Map(),
  };
  placeSpans(projection, owners, placed);
  const logs = placeLogs(input.logs, projection, owners, placed);
  return {
    schemaVersion: 1,
    events: input.events.map((event) =>
      projectEvent(event, projection, placed),
    ),
    logs,
    diagnostics: projection.diagnostics.sorted(),
  };
}
