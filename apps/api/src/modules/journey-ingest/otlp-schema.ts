import type { PerformanceEvidence } from '@agentrail/contracts';
import {
  SURFACES,
  modelNameSchema,
  type Surface,
  type UnstampedLinkageEvent,
} from '@agentrail/capture-schema';
import { z } from 'zod';
import { integerText } from './otlp-integer.js';

/** OTLP fields can be omitted when they have their protobuf zero value. */
const text = z
  .string()
  .max(4_096)
  .refine((value) => value.isWellFormed() && !value.includes('\u0000'));
export const otlpTextSchema = text;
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
const nanos = z
  .union([
    z.string().max(128).transform(integerText),
    z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .transform(String),
  ])
  .refine(
    (value) =>
      BigInt(value) >= 0n && BigInt(value) <= 18_446_744_073_709_551_615n,
  );

const value = z.object({
  arrayValue: z
    .object({
      values: z
        .array(z.object({ stringValue: z.string().optional() }))
        .default([]),
    })
    .optional(),
  stringValue: z.string().optional(),
  boolValue: z.boolean().optional(),
  intValue: z
    .union([
      z.string().max(128).transform(integerText),
      z.number().int().safe().transform(String),
    ])
    .refine(
      (value) =>
        BigInt(value) >= -9_223_372_036_854_775_808n &&
        BigInt(value) <= 9_223_372_036_854_775_807n,
    )
    .optional(),
  // Non-finite numeric values are valid OTLP, but never journey context.
  doubleValue: z
    .union([
      z.number(),
      z.nan(),
      z.literal(Infinity),
      z.literal(-Infinity),
      z.enum(['NaN', 'Infinity', '-Infinity']),
    ])
    .transform((value) =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined,
    )
    .optional(),
});
const attribute = z.object({ key: text, value });
const attributes = z.array(attribute).max(256).default([]);
const scope = z.object({ name: text.optional(), version: text.optional() });
const resource = z.object({ attributes });
const context = z.object({ traceId, spanId });

export const otlpSpanSchema = z.object({
  traceId,
  spanId,
  parentSpanId: z.union([spanId, z.literal('')]).optional(),
  name: text.min(1),
  kind: z.number().int().min(0).max(5).default(0),
  startTimeUnixNano: nanos,
  endTimeUnixNano: nanos,
  attributes,
  links: z.array(context).max(1_000).default([]),
  status: z
    .object({ code: z.number().int().min(0).max(2).default(0) })
    .optional(),
});

export const otlpLogSchema = z.object({
  timeUnixNano: nanos.optional(),
  observedTimeUnixNano: nanos.optional(),
  traceId: z.union([traceId, z.literal('')]).optional(),
  spanId: z.union([spanId, z.literal('')]).optional(),
  severityNumber: z.number().int().min(0).max(24).default(0),
  severityText: text.optional(),
  body: value.optional(),
  attributes,
  eventName: text.optional(),
});

export const otlpTraceExportSchema = z.object({
  resourceSpans: z
    .array(
      z.object({
        resource: resource.optional(),
        scopeSpans: z
          .array(
            z.object({
              scope: scope.optional(),
              spans: z.array(otlpSpanSchema).max(10_000).default([]),
            }),
          )
          .max(1_000)
          .default([]),
      }),
    )
    .max(1_000)
    .default([]),
});

export const otlpLogExportSchema = z.object({
  resourceLogs: z
    .array(
      z.object({
        resource: resource.optional(),
        scopeLogs: z
          .array(
            z.object({
              scope: scope.optional(),
              logRecords: z.array(otlpLogSchema).max(10_000).default([]),
            }),
          )
          .max(1_000)
          .default([]),
      }),
    )
    .max(1_000)
    .default([]),
});

export interface OtlpExport {
  readonly signal: 'traces' | 'logs';
  readonly request: unknown;
}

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

/** Stored canonical data has a version independently of the transport DTO. */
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
    links: z.array(context),
    entryEventId: z.string().nullable(),
    model: modelNameSchema.optional(),
    errorType: text.nullable(),
    status: z.number().int().min(0).max(2),
  })
  .strict();

export interface TelemetryLog extends TelemetryResource {
  readonly recordId: string;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly timestamp: number | null;
  readonly severityNumber: number;
  readonly severityText: string | null;
  readonly eventName: string | null;
  readonly errorType: string | null;
  readonly body: string | null;
}

/**
 * A stored log record, read back from where the collector put it (the raw
 * event queue's messages): its fields and their types, as the normalizer
 * writes them.
 */
export const telemetryLogRecordSchema: z.ZodType<TelemetryLog> = z
  .object({
    schemaVersion: z.literal(1),
    serviceName: z.string().min(1),
    serviceInstanceId: z.string().nullable(),
    componentName: z.string(),
    componentVersion: z.string(),
    hashKeyId: z.string().nullable(),
    surfaces: z.array(z.enum(SURFACES)).nullable(),
    recordId: z.string().min(1),
    traceId: z
      .string()
      .regex(/^[0-9a-f]{32}$/u)
      .nullable(),
    spanId: z
      .string()
      .regex(/^[0-9a-f]{16}$/u)
      .nullable(),
    timestamp: z.number().finite().nullable(),
    severityNumber: z.number().int().min(0).max(24),
    severityText: z.string().nullable(),
    eventName: z.string().nullable(),
    errorType: z.string().nullable(),
    body: z.string().nullable(),
  })
  .strict();

/**
 * What a server SDK recorded of one MCP request beside its step, for
 * analytics: never stored in the event or the span record.
 */
export interface McpCallFacts {
  readonly layer: 'transport' | 'handler' | null;
  readonly method: string | null;
  readonly errorCode: number | null;
  readonly isError: boolean | null;
  readonly requestBytes: number | null;
  readonly responseBytes: number | null;
}

/**
 * A request's and its answer's content as the SDK's redact hook let it
 * through, JSON text; null where it sent none. Stored only for a source
 * whose Admin turned payload capture on, and never in the database.
 */
export interface CapturedPayload {
  readonly request: string | null;
  readonly response: string | null;
  readonly requestTruncated: boolean;
  readonly responseTruncated: boolean;
}

export interface TelemetryEntry {
  readonly performance?: PerformanceEvidence;
  readonly event: UnstampedLinkageEvent;
  readonly hashKeyId: string | null;
  /**
   * An MCP step's span: its name, which names the tool, resource or prompt,
   * its OTLP status code and its `error.type`.
   */
  readonly mcpSpan?: {
    readonly name: string;
    readonly status: number;
    readonly errorType: string | null;
  };
  readonly mcp?: McpCallFacts;
  readonly payload?: CapturedPayload;
}

export interface OtlpObservedSpan {
  readonly span: TelemetrySpan;
  readonly attributes: readonly OtlpAttribute[];
}

export interface NormalizedTelemetryBatch {
  readonly spans: readonly TelemetrySpan[];
  readonly logs: readonly TelemetryLog[];
  readonly events: readonly TelemetryEntry[];
  readonly observedSpans?: readonly OtlpObservedSpan[];
}

export type OtlpAttribute = z.infer<typeof attribute>;
export type OtlpSpan = z.infer<typeof otlpSpanSchema>;
export type OtlpLog = z.infer<typeof otlpLogSchema>;
