import { z } from 'zod';

import { JOURNEY_SOURCE_KINDS, JOURNEY_SURFACES } from './journey-ingest.js';
import { performanceEvidenceSchema } from './plugin-performance.js';

/**
 * One accepted journey ingest call on its way through the raw-event queue to
 * the ingest worker. Capture sends it; the worker stores it in the landing
 * log and ClickHouse and then writes the ledger the message names.
 *
 * Who writes the call's `journey_ingest_calls` row is decided by capture and
 * carried here, never read from the workspace's mode by the worker, so a mode
 * change cannot strand or duplicate a call:
 *
 * - `capture`: capture already committed the row and its side effects
 *   (`dual` and `clickhouse_reads`). The message carries only the rows that
 *   call newly inserted, so ClickHouse's per-call counts equal the ledger's.
 *   It holds nothing PostgreSQL does not also hold, which is what lets the
 *   repair sweep rebuild the same message from PostgreSQL.
 * - `worker`: the worker inserts the row and its side effects (queue-only
 *   capture), so the message carries everything capture would have written.
 *
 * The stored event, frame batch, fingerprint and telemetry records are the
 * types owned by the collector and API. They travel as JSON objects so the
 * worker can parse each with its own schema when it reads the message.
 */
export const RAW_CALL_SCHEMA_VERSION = 1;

/**
 * The largest canonical JSON envelope sent inline. SQS takes 1 MiB of body
 * and message attributes together; above this the message is stored in the
 * raw bucket's `claims/` and the envelope carries its key.
 */
export const RAW_CALL_INLINE_LIMIT_BYTES = 900 * 1024;

export const RAW_CALL_LEDGERS = ['capture', 'worker'] as const;
export type RawCallLedger = (typeof RAW_CALL_LEDGERS)[number];

/** The capture route that accepted a worker-ledger call. */
export const RAW_CALL_ROUTES = [
  'events',
  'browser',
  'browser_payloads',
  'otlp_traces',
  'otlp_logs',
] as const;

/** The SQS message attributes every message carries, beside its group id (the workspace). */
export const RAW_CALL_ATTRIBUTES = [
  'orgId',
  'workspaceId',
  'callId',
  'ledger',
] as const;

const count = z.number().int().nonnegative();
const storedObject = z.record(z.string(), z.json());

const countsSchema = z
  .object({
    /** The events the call added: the ledger's `accepted`. */
    events: count,
    frameBatches: count,
    fingerprints: count,
    spanRecords: count,
    logRecords: count,
    unknownFields: count,
    payloadsDropped: count,
  })
  .strict();

/** What both ledgers carry: the call and its raw rows. */
const callFields = {
  schemaVersion: z.literal(RAW_CALL_SCHEMA_VERSION),
  callId: z.uuid(),
  orgId: z.uuid(),
  workspaceId: z.uuid(),
  sourceId: z.uuid(),
  receivedAt: z.iso.datetime(),
  counts: countsSchema,
  /** Frame batches (`FrameBatch`), stored under `tab`. */
  behaviour: z.array(storedObject),
  /** Fingerprints (`Fingerprint`), stored under `tab`. */
  fingerprints: z.array(storedObject),
  /** Normalized OTLP spans and logs (`TelemetrySpan`, `TelemetryLog`). */
  telemetry: z
    .object({ spans: z.array(storedObject), logs: z.array(storedObject) })
    .strict()
    .nullable(),
};

const componentNameSchema = z.string().min(1).max(120);
const componentVersionSchema = z.string().min(1).max(64);

const captureLedgerMessageSchema = z
  .object({
    ...callFields,
    ledger: z.literal('capture'),
    component: z
      .object({ name: componentNameSchema, version: componentVersionSchema })
      .strict(),
    /**
     * The tab its frame batches and fingerprints were stored under (`''` for
     * none named), or null when the call stored neither.
     */
    tab: z.string().nullable(),
    /** The stored events (`LinkageEvent`), as `journey_events.event` holds them. */
    events: z.array(z.object({ event: storedObject }).strict()),
  })
  .strict();

const storedPayloadRangeSchema = z
  .object({ offset: count, length: count })
  .strict();

/** Where one event's captured payload was put (`StoredPayload`). */
export const storedPayloadSchema = z
  .object({
    eventId: z.string().min(1),
    objectKey: z.string().min(1),
    request: storedPayloadRangeSchema.nullable(),
    response: storedPayloadRangeSchema.nullable(),
    requestTruncated: z.boolean(),
    responseTruncated: z.boolean(),
  })
  .strict();

const workerLedgerEventEntrySchema = z
  .object({
    event: storedObject,
    /** The hash key the call named for this event, which evidence is checked with. */
    hashKeyId: z.string().nullable(),
    performance: performanceEvidenceSchema.optional(),
    /** A server SDK's MCP span beside the step: its name, status and `error.type`. */
    mcpSpan: z
      .object({
        name: z.string(),
        status: z.number().int(),
        errorType: z.string().nullable(),
      })
      .strict()
      .optional(),
    /** What a server SDK's transport wrapper recorded of the MCP request. */
    mcp: z
      .object({
        layer: z.enum(['transport', 'handler']).nullable(),
        method: z.string().nullable(),
        errorCode: z.number().int().nullable(),
        isError: z.boolean().nullable(),
        requestBytes: count.nullable(),
        responseBytes: count.nullable(),
      })
      .strict()
      .optional(),
  })
  .strict();

const workerLedgerMessageSchema = z
  .object({
    ...callFields,
    ledger: z.literal('worker'),
    sourceKind: z.enum(JOURNEY_SOURCE_KINDS),
    route: z.enum(RAW_CALL_ROUTES),
    component: z
      .object({
        name: componentNameSchema,
        version: componentVersionSchema,
        surfaces: z.array(z.enum(JOURNEY_SURFACES)),
      })
      .strict(),
    preserveSourceSurfaces: z.boolean(),
    tab: z.string().nullable(),
    events: z.array(workerLedgerEventEntrySchema),
    payloads: z
      .object({
        kept: count,
        dropped: count,
        stored: z.array(storedPayloadSchema),
      })
      .strict(),
  })
  .strict();

export const rawCallMessageSchema = z.discriminatedUnion('ledger', [
  captureLedgerMessageSchema,
  workerLedgerMessageSchema,
]);
export type RawCallMessage = z.infer<typeof rawCallMessageSchema>;
export type CaptureLedgerRawCall = z.infer<typeof captureLedgerMessageSchema>;
export type WorkerLedgerRawCall = z.infer<typeof workerLedgerMessageSchema>;

/** An SQS message body: the message itself, or the key of its claim. */
export const rawCallEnvelopeSchema = z.discriminatedUnion('carry', [
  z
    .object({ carry: z.literal('inline'), message: rawCallMessageSchema })
    .strict(),
  z
    .object({
      carry: z.literal('claim'),
      key: z.string().min(1),
      /** The stored claim's size, gzipped, which the reader checks. */
      bytes: z.number().int().positive(),
    })
    .strict(),
]);
export type RawCallEnvelope = z.infer<typeof rawCallEnvelopeSchema>;
