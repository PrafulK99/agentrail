import protobuf from 'protobufjs';

import { InvariantViolationError } from '../../errors/index.js';
import type { OtlpExport } from '../../modules/journey-ingest/otlp-schema.js';
import protocolSchema from './protocol-schema.json' with { type: 'json' };

export type OtlpEncoding = 'protobuf' | 'json';
export type OtlpSignal = OtlpExport['signal'];

// This generated upstream descriptor includes edition metadata newer than
// protobufjs's INamespace declaration; its public loader accepts that metadata.
const root = protobuf.Root.fromJSON(protocolSchema as protobuf.INamespace);
const requests = {
  traces: root.lookupType(
    'opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest',
  ),
  logs: root.lookupType(
    'opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest',
  ),
};
const responses = {
  traces: root.lookupType(
    'opentelemetry.proto.collector.trace.v1.ExportTraceServiceResponse',
  ),
  logs: root.lookupType(
    'opentelemetry.proto.collector.logs.v1.ExportLogsServiceResponse',
  ),
};
const status = root.lookupType('google.rpc.Status');
const IDS = new Set(['traceId', 'spanId', 'parentSpanId']);
const INTEGER_FIELDS = new Set([
  'startTimeUnixNano',
  'endTimeUnixNano',
  'timeUnixNano',
  'observedTimeUnixNano',
  'intValue',
]);

/** Expected malformed input, with no payload text in its message or cause. */
export class OtlpDecodingError extends Error {
  override readonly name = 'OtlpDecodingError';
  constructor(readonly reason: 'json_syntax' | 'utf8' | 'protobuf_wire') {
    super('The OTLP payload could not be decoded. Send a valid OTLP export.');
  }
}

function integerReviver(
  key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (!INTEGER_FIELDS.has(key)) return value;
  if (typeof value !== 'number') return value;
  // Node's JSON source context preserves the wire lexeme before IEEE-754
  // rounding. This receiver runs the repository's pinned Node 24 runtime.
  if (context?.source === undefined)
    throw new InvariantViolationError(
      'The OTLP JSON parser requires numeric source contexts.',
    );
  // Validation/decimal expansion runs only on known message fields later.
  // Unknown JSON subtrees must remain ignorable, including similarly named keys.
  return context.source;
}

function jsonOf(body: Uint8Array): unknown {
  let json: string;
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch (error) {
    if (error instanceof TypeError) throw new OtlpDecodingError('utf8');
    throw error;
  }
  try {
    return JSON.parse(json, integerReviver) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new OtlpDecodingError('json_syntax');
    throw error;
  }
}

/** Protobuf bytes are base64 in protobufjs JSON, while OTLP IDs are hex. */
function otlpIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(otlpIds);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      IDS.has(key) && typeof field === 'string'
        ? Buffer.from(field, 'base64').toString('hex')
        : otlpIds(field),
    ]),
  );
}

export function decodeOtlp(
  signal: OtlpSignal,
  encoding: OtlpEncoding,
  body: Uint8Array,
): OtlpExport {
  if (encoding === 'json') return { signal, request: jsonOf(body) };
  const type = requests[signal];
  try {
    const decoded = type.decode(body);
    return {
      signal,
      request: otlpIds(
        type.toObject(decoded, { longs: String, bytes: String }),
      ),
    };
  } catch (error) {
    if (
      error instanceof RangeError ||
      error instanceof protobuf.util.ProtocolError ||
      (error instanceof Error &&
        /^(?:invalid wire type|invalid varint)/u.test(error.message))
    )
      throw new OtlpDecodingError('protobuf_wire');
    throw error;
  }
}

export function encodeOtlpResponse(
  signal: OtlpSignal,
  encoding: OtlpEncoding,
): Uint8Array {
  return encoding === 'json'
    ? Buffer.from('{}')
    : responses[signal].encode({}).finish();
}

export function encodeOtlpError(
  encoding: OtlpEncoding,
  message: string,
): Uint8Array {
  return encoding === 'json'
    ? Buffer.from(JSON.stringify({ message }))
    : status.encode({ message }).finish();
}
