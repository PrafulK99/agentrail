import {
  performanceEvidenceSchema,
  type PerformanceEvidence,
} from '@agentrail/contracts';
import { createHash } from 'node:crypto';

import {
  ipLocationSchema,
  modelNameSchema,
  PRINCIPAL_KINDS,
  SURFACES,
  unstampedLinkageEventSchema,
  type UnstampedLinkageEvent,
} from '@agentrail/capture-schema';
import { z } from 'zod';

import { ValidationError } from '../../errors/index.js';
import { cliFactsOf, cliSessionOf } from './otlp-cli.js';
import {
  mcpContentOf,
  mcpFactsOf,
  mcpRequestFactsOf,
  mcpSessionOf,
  payloadOf,
} from './otlp-mcp.js';
import {
  otlpLogExportSchema,
  otlpTraceExportSchema,
  otlpTextSchema,
  type NormalizedTelemetryBatch,
  type OtlpAttribute,
  type OtlpExport,
  type OtlpLog,
  type OtlpObservedSpan,
  type OtlpSpan,
  type TelemetryEntry,
  type TelemetryLog,
  type TelemetryResource,
  type TelemetrySpan,
} from './otlp-schema.js';

export interface NormalizeOtlpOptions {
  readonly extraBackendComponents?: ReadonlySet<string>;
  readonly collectSpanAttributes?: boolean;
}

const BACKEND_SDKS: ReadonlySet<string> = new Set([
  'agentrail-node',
  'agentrail-go',
  'agentrail-python',
]);

function isBackendSdk(
  componentName: string,
  extraBackendComponents?: ReadonlySet<string>,
): boolean {
  return (
    BACKEND_SDKS.has(componentName) ||
    extraBackendComponents?.has(componentName) === true
  );
}

const PERFORMANCE_ATTRIBUTES: ReadonlySet<string> = new Set([
  'agentrail.operation.namespace_id',
  'agentrail.operation.hash',
  'agentrail.environment',
  'agentrail.workflow.role',
  'agentrail.workflow.event_name',
  'agentrail.plugin.binding_id',
  'agentrail.plugin.invocation_id',
]);

type Attributes = ReadonlyMap<string, string | boolean | number>;
const hashKeyIdSchema = z.string().regex(/^[0-9a-f]{16}$/u);
const hashSchema = z.string().regex(/^[0-9a-f]{32}$/u);
const principalKindSchema = z.enum(PRINCIPAL_KINDS);
const KINDS = [
  'internal',
  'internal',
  'server',
  'client',
  'producer',
  'consumer',
] as const;

/** Preserve the fractional millisecond before converting to a JS clock value. */
export function millisecondsOf(nanoseconds: string): number {
  const value = BigInt(nanoseconds);
  return Number(value / 1_000_000n) + Number(value % 1_000_000n) / 1_000_000;
}

function attributesOf(input: readonly OtlpAttribute[]): Attributes {
  const result = new Map<string, string | boolean | number>();
  for (const { key, value } of input) {
    if (PERFORMANCE_ATTRIBUTES.has(key) && value.stringValue === undefined)
      throw new ValidationError('Performance attributes must be strings.');
    if (result.has(key))
      throw new ValidationError(
        'OTLP attributes repeat a key. Send each attribute once.',
      );
    const primitive = value.stringValue ?? value.boolValue ?? value.doubleValue;
    if (primitive !== undefined) result.set(key, primitive);
    else if (value.intValue !== undefined) {
      const integer = BigInt(value.intValue);
      if (
        integer >= BigInt(Number.MIN_SAFE_INTEGER) &&
        integer <= BigInt(Number.MAX_SAFE_INTEGER)
      )
        result.set(key, Number(integer));
    }
  }
  return result;
}

function stringOf(attributes: Attributes, key: string): string | null {
  const value = attributes.get(key);
  return typeof value === 'string' ? otlpTextSchema.parse(value) : null;
}

export function declaredModelOf(attributes: Attributes): string | undefined {
  for (const key of [
    'gen_ai.response.model',
    'gen_ai.request.model',
    'ai.model.id',
    'llm.model_name',
  ]) {
    const value = attributes.get(key);
    if (typeof value !== 'string') continue;
    const model = modelNameSchema.safeParse(value.trim());
    if (model.success) return model.data;
  }
  return undefined;
}

function resourceOf(attributes: Attributes): TelemetryResource {
  const serviceName = stringOf(attributes, 'service.name');
  if (serviceName === null || serviceName.length === 0)
    throw new ValidationError(
      'OTLP records require a resource service.name. Configure the producing service name.',
    );
  const key = stringOf(attributes, 'agentrail.hash_key_id');
  const surfaces = stringOf(attributes, 'agentrail.capture.surfaces');
  return {
    schemaVersion: 1,
    serviceName,
    serviceInstanceId: stringOf(attributes, 'service.instance.id'),
    componentName:
      stringOf(attributes, 'agentrail.component.name') ?? 'opentelemetry',
    componentVersion:
      stringOf(attributes, 'agentrail.component.version') ?? 'unspecified',
    hashKeyId: key === null ? null : hashKeyIdSchema.parse(key),
    surfaces:
      surfaces === null
        ? null
        : z
            .array(z.enum(SURFACES))
            .parse(surfaces === '' ? [] : surfaces.split(',')),
  };
}

function hashedValue(
  attributes: Attributes,
  key: string,
  resource: TelemetryResource,
): string | null {
  const value = stringOf(attributes, key);
  if (value === null) return null;
  if (resource.hashKeyId === null)
    throw new ValidationError(
      'A hashed OTLP identity requires a resource hash key ID. Configure agentrail.hash_key_id.',
    );
  return hashSchema.parse(value);
}

function principalOf(
  attributes: Attributes,
  resource: TelemetryResource,
  extraBackendComponents?: ReadonlySet<string>,
): UnstampedLinkageEvent['principal'] {
  if (
    attributes.get('agentrail.identity.verified') !== true ||
    !isBackendSdk(resource.componentName, extraBackendComponents)
  )
    return null;
  const id = hashedValue(attributes, 'agentrail.principal.id_hash', resource);
  if (id === null)
    throw new ValidationError(
      'Verified OTLP identity requires its hashed principal.',
    );
  return {
    kind: principalKindSchema.parse(
      stringOf(attributes, 'agentrail.principal.kind'),
    ),
    id,
    actingUserId: hashedValue(
      attributes,
      'agentrail.principal.acting_user_hash',
      resource,
    ),
  };
}

/** A request URL retains the marker lane only, never arbitrary query data. */
function httpOf(attributes: Attributes): UnstampedLinkageEvent['http'] {
  const method = stringOf(attributes, 'http.request.method');
  const full = stringOf(attributes, 'url.full');
  if (method === null || full === null || !URL.canParse(full)) return null;
  const url = new URL(full);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const query = new URLSearchParams();
  for (const marker of url.searchParams.getAll('h')) query.append('h', marker);
  const status = attributes.get('http.response.status_code');
  return {
    method,
    host: url.host,
    path: url.pathname + (query.size === 0 ? '' : `?${query.toString()}`),
    status:
      typeof status === 'number' && Number.isInteger(status) ? status : null,
    location: null,
    contentType: null,
    linksOut: [],
    requestBytes: null,
    responseBytes: null,
    tool: null,
  };
}

function errorTypeOf(attributes: Attributes): string | null {
  return (
    stringOf(attributes, 'error.type') ?? stringOf(attributes, 'exception.type')
  );
}

function markersOf(http: UnstampedLinkageEvent['http']): string[] {
  return http === null
    ? []
    : new URL(http.path, 'https://marker.test').searchParams.getAll('h');
}

function performanceOf(
  attributes: Attributes,
): PerformanceEvidence | undefined {
  if (![...PERFORMANCE_ATTRIBUTES].some((key) => attributes.has(key)))
    return undefined;
  const namespaceId = stringOf(attributes, 'agentrail.operation.namespace_id');
  const bindingId = stringOf(attributes, 'agentrail.plugin.binding_id');
  const invocationId = stringOf(attributes, 'agentrail.plugin.invocation_id');
  return performanceEvidenceSchema.parse({
    namespaceId,
    operationHash: stringOf(attributes, 'agentrail.operation.hash'),
    environment: stringOf(attributes, 'agentrail.environment'),
    role: stringOf(attributes, 'agentrail.workflow.role'),
    eventName: stringOf(attributes, 'agentrail.workflow.event_name'),
    plugin:
      bindingId === null && invocationId === null
        ? null
        : {
            bindingId,
            invocationId,
          },
  });
}

function entryOf(
  span: OtlpSpan,
  resource: TelemetryResource,
  attributes: Attributes,
  performance: PerformanceEvidence | undefined,
  model: string | undefined,
  extraBackendComponents?: ReadonlySet<string>,
): TelemetryEntry {
  const namespaceId = performance?.namespaceId ?? null;
  const http = httpOf(attributes);
  const milestoneSurface = stringOf(attributes, 'agentrail.step.surface');
  const sdk = isBackendSdk(resource.componentName, extraBackendComponents);
  const surface =
    sdk && milestoneSurface !== null
      ? milestoneSurface
      : span.kind === 5 || (performance !== undefined && http === null)
        ? 'custom'
        : 'http';
  const egress = hashedValue(
    attributes,
    'agentrail.client.address_hash',
    resource,
  );
  const principal = principalOf(attributes, resource, extraBackendComponents);
  const sdkMcp = sdk && milestoneSurface === 'mcp';
  const mcp = sdkMcp ? mcpFactsOf(attributes) : undefined;
  const payload = sdkMcp ? payloadOf(attributes) : undefined;
  const start = millisecondsOf(span.startTimeUnixNano);
  const mcpSession = sdkMcp ? mcpSessionOf(attributes, resource, start) : null;
  // A customer's CLI said who it is on the request (x-agentrail-cli): only
  // our server SDKs read the header and send what it said.
  const facts = sdk ? cliFactsOf(attributes) : { cli: null, notTaken: [] };
  const cliSession =
    mcpSession === null
      ? cliSessionOf(attributes, facts.cli, resource, start)
      : { session: null, notTaken: [] };
  const session = mcpSession ?? cliSession.session;
  const kind = KINDS[span.kind];
  if (kind === undefined)
    throw new ValidationError('The OTLP span kind is not supported.');
  const stepKind =
    (sdk ? stringOf(attributes, 'agentrail.step.kind') : null) ??
    (performance !== undefined && http === null
      ? namespaceId === null
        ? 'plugin.invocation'
        : 'business.event'
      : span.kind === 5
        ? 'messaging.consume'
        : 'http.request');
  // What an SDK's MCP step says of the HTTP request that carried its
  // message, a transport span's or a handler's that is the step itself; over
  // stdio it says none, and its step is given no request.
  const wire = sdkMcp ? mcpRequestFactsOf(attributes, stepKind) : null;
  const event = unstampedLinkageEventSchema.parse({
    schemaVersion: 1,
    id: `otel:${span.traceId}:${span.spanId}`,
    surface,
    kind: stepKind,
    start: millisecondsOf(span.startTimeUnixNano),
    end: millisecondsOf(span.endTimeUnixNano),
    clock: 'backend',
    emittedBy: sdk ? 'argus' : 'other',
    resource: {
      serviceName: resource.serviceName,
      serviceInstanceId: resource.serviceInstanceId,
    },
    span: {
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId:
        span.parentSpanId === undefined || span.parentSpanId === ''
          ? null
          : span.parentSpanId,
      kind,
      publicEntry:
        span.kind === 2 &&
        !(sdk && attributes.get('agentrail.ingress.verified') === true),
      subtreeSpanIds: [],
      links: span.links,
    },
    session,
    http:
      http === null || wire === null
        ? http
        : {
            ...http,
            // The message's own size, as the SDK encodes it; null, never
            // zero, where it measured none.
            requestBytes: mcp?.requestBytes ?? null,
            responseBytes: mcp?.responseBytes ?? null,
            tool: wire.tool,
          },
    content: mcpContentOf(mcp, wire?.jsonrpcId ?? null),
    actor: {
      egress,
      ...(model === undefined ? {} : { model }),
      location: locationOf(attributes, millisecondsOf(span.startTimeUnixNano)),
      userAgent: stringOf(attributes, 'user_agent.original'),
      client: stringOf(attributes, 'agentrail.mcp.client.name'),
      clientVersion: stringOf(attributes, 'agentrail.mcp.client.version'),
      protocol: stringOf(attributes, 'agentrail.mcp.protocol.version'),
      accept: wire?.accept ?? null,
      transport: wire?.transport ?? null,
    },
    principal,
    registration: null,
    markers: {
      served: [],
      seen: markersOf(http),
    },
    ...(facts.cli === null ? {} : { cli: facts.cli }),
    redactions: [
      { field: 'attributes', reason: 'attribute_allowlist' },
      ...(session === null
        ? []
        : [{ field: 'session.id', reason: 'keyed_hash' }]),
      ...[
        ...(wire?.notTaken ?? []),
        ...facts.notTaken,
        ...cliSession.notTaken,
      ].map((field) => ({
        field,
        reason: 'outside_limits',
      })),
    ],
  });
  return {
    event,
    ...(performance === undefined ? {} : { performance }),
    ...(sdkMcp
      ? {
          mcpSpan: {
            name: span.name,
            status: span.status?.code ?? 0,
            errorType: errorTypeOf(attributes),
          },
        }
      : {}),
    ...(mcp === undefined ? {} : { mcp }),
    ...(payload === undefined ? {} : { payload }),
    hashKeyId:
      egress !== null ||
      principal !== null ||
      namespaceId !== null ||
      session !== null
        ? resource.hashKeyId
        : null,
  };
}

function locationOf(attributes: Attributes, observedAt: number) {
  const country = stringOf(attributes, 'agentrail.client.location.country');
  const region = stringOf(attributes, 'agentrail.client.location.region');
  const city = stringOf(attributes, 'agentrail.client.location.city');
  // Preserve the shape of pre-enrichment entries when the export has no location.
  if (country === null && region === null && city === null) return undefined;
  return ipLocationSchema.parse({
    country,
    region,
    city,
    source:
      stringOf(attributes, 'agentrail.client.location.source') ?? 'source',
    observedAt: new Date(observedAt).toISOString(),
  });
}

function spanRecordOf(
  span: OtlpSpan,
  resource: TelemetryResource,
  scopeName: string | null,
  extraBackendComponents?: ReadonlySet<string>,
): {
  span: TelemetrySpan;
  event: TelemetryEntry | null;
} {
  const attributes = attributesOf(span.attributes);
  const start = millisecondsOf(span.startTimeUnixNano);
  const end = millisecondsOf(span.endTimeUnixNano);
  if (BigInt(span.endTimeUnixNano) < BigInt(span.startTimeUnixNano))
    throw new ValidationError(
      'An OTLP span ends before it starts. Send consistent span timestamps.',
    );
  const performance = performanceOf(attributes);
  const entry =
    performance !== undefined ||
    span.kind === 2 ||
    span.kind === 5 ||
    (isBackendSdk(resource.componentName, extraBackendComponents) &&
      attributes.get('agentrail.step') === true);
  const model = declaredModelOf(attributes);
  const event = entry
    ? entryOf(
        span,
        resource,
        attributes,
        performance,
        model,
        extraBackendComponents,
      )
    : null;
  return {
    event,
    span: {
      ...resource,
      traceId: span.traceId,
      spanId: span.spanId,
      parentSpanId:
        span.parentSpanId === undefined || span.parentSpanId === ''
          ? null
          : span.parentSpanId,
      name: span.name,
      kind: span.kind,
      start,
      end,
      scopeName,
      links: span.links,
      entryEventId: event?.event.id ?? null,
      ...(model === undefined ? {} : { model }),
      errorType: errorTypeOf(attributes),
      status: span.status?.code ?? 0,
    },
  };
}

function normalizeTraces(
  request: unknown,
  options?: NormalizeOtlpOptions,
): NormalizedTelemetryBatch {
  const decoded = otlpTraceExportSchema.parse(request);
  const spans: TelemetrySpan[] = [];
  const events: TelemetryEntry[] = [];
  const observedSpans: OtlpObservedSpan[] = [];
  for (const group of decoded.resourceSpans) {
    if (!group.scopeSpans.some((scope) => scope.spans.length > 0)) continue;
    const resource = resourceOf(attributesOf(group.resource?.attributes ?? []));
    for (const scope of group.scopeSpans)
      for (const span of scope.spans) {
        const normalized = spanRecordOf(
          span,
          resource,
          scope.scope?.name ?? null,
          options?.extraBackendComponents,
        );
        spans.push(normalized.span);
        if (options?.collectSpanAttributes === true) {
          observedSpans.push({
            span: normalized.span,
            attributes: span.attributes,
          });
        }
        if (normalized.event !== null) events.push(normalized.event);
      }
  }
  if (spans.length > 10_000)
    throw new ValidationError(
      'An OTLP export contains too many spans. Send smaller batches.',
    );
  return {
    spans,
    events,
    logs: [],
    ...(observedSpans.length === 0 ? {} : { observedSpans }),
  };
}

function logRecordOf(log: OtlpLog, resource: TelemetryResource): TelemetryLog {
  const attributes = attributesOf(log.attributes);
  if (log.spanId && !log.traceId)
    throw new ValidationError('An OTLP log span ID requires its trace ID.');
  const canonical = {
    ...resource,
    traceId:
      log.traceId === undefined || log.traceId === '' ? null : log.traceId,
    spanId: log.spanId === undefined || log.spanId === '' ? null : log.spanId,
    timestamp: logTimeOf(log),
    severityNumber: log.severityNumber,
    severityText: log.severityText ?? null,
    eventName: log.eventName ?? null,
    errorType: errorTypeOf(attributes),
    body:
      attributes.get('agentrail.log.body_allowed') === true
        ? log.body?.stringValue === undefined
          ? null
          : otlpTextSchema.parse(log.body.stringValue)
        : null,
  };
  return {
    ...canonical,
    recordId: logIdOf(attributes, canonical),
  };
}

function logTimeOf(log: OtlpLog): number | null {
  const nanos = [log.timeUnixNano, log.observedTimeUnixNano].find(
    (value) => value !== undefined && BigInt(value) !== 0n,
  );
  return nanos === undefined ? null : millisecondsOf(nanos);
}

function logIdOf(
  attributes: Attributes,
  record: Omit<TelemetryLog, 'recordId'>,
): string {
  const id = stringOf(attributes, 'agentrail.log.id');
  return id === null
    ? `sha256:${createHash('sha256').update(JSON.stringify(record)).digest('hex')}`
    : z.string().min(1).max(256).parse(id);
}

function normalizeLogs(request: unknown): NormalizedTelemetryBatch {
  const decoded = otlpLogExportSchema.parse(request);
  const logs: TelemetryLog[] = [];
  for (const group of decoded.resourceLogs) {
    if (!group.scopeLogs.some((scope) => scope.logRecords.length > 0)) continue;
    const resource = resourceOf(attributesOf(group.resource?.attributes ?? []));
    for (const scope of group.scopeLogs)
      for (const log of scope.logRecords) logs.push(logRecordOf(log, resource));
  }
  if (logs.length > 10_000)
    throw new ValidationError(
      'An OTLP export contains too many logs. Send smaller batches.',
    );
  return { spans: [], events: [], logs };
}

/** The transport's unknown data is validated once at this domain boundary. */
export function normalizeOtlp(
  input: OtlpExport,
  options?: NormalizeOtlpOptions,
): NormalizedTelemetryBatch {
  return input.signal === 'traces'
    ? normalizeTraces(input.request, options)
    : normalizeLogs(input.request);
}
