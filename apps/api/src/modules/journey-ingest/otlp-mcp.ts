import {
  ACTOR_LIMITS,
  CONTENT_LIMITS,
  JSON_RPC_CODE,
  MCP_SESSION_PREFIX,
  TOOL_NAME,
  callersHeaderNames,
  type IngestEvent,
} from '@agentrail/capture-schema';
import { z } from 'zod';
import { ValidationError } from '../../errors/index.js';
import type {
  CapturedPayload,
  McpCallFacts,
  TelemetryResource,
} from './otlp-schema.js';

/**
 * The span attributes a server SDK sets on an MCP request, as
 * `agentrail/apps/api/sdk-contract.json` names them (`otlp.mcpAttributes`). A
 * transport span is one JSON-RPC message the server received; a handler
 * span is the tool, resource or prompt callback inside it, and is no step of
 * its own when a transport span holds it.
 */
export const MCP_ATTRIBUTES = {
  layer: 'agentrail.mcp.layer',
  method: 'agentrail.mcp.method',
  sessionHash: 'agentrail.mcp.session.id_hash',
  errorCode: 'agentrail.mcp.jsonrpc.error_code',
  isError: 'agentrail.mcp.result.is_error',
  requestBytes: 'agentrail.mcp.request.bytes',
  responseBytes: 'agentrail.mcp.response.bytes',
  requestPayload: 'agentrail.mcp.request.payload',
  responsePayload: 'agentrail.mcp.response.payload',
  requestTruncated: 'agentrail.mcp.request.truncated',
  responseTruncated: 'agentrail.mcp.response.truncated',
  /** The HTTP request that carried the message: its header names, never a value. */
  headerNames: 'agentrail.http.request.header_names',
  accept: 'agentrail.http.request.accept',
  acceptEncoding: 'agentrail.http.request.accept_encoding',
  /** The message's own JSON-RPC id, as text. */
  jsonrpcId: 'agentrail.mcp.jsonrpc.id',
} as const;

/** The requested tool's name on a `tools/call` transport span (OpenTelemetry's GenAI convention). */
const TOOL_NAME_ATTRIBUTE = 'gen_ai.tool.name';

type Attributes = ReadonlyMap<string, string | boolean | number>;

const layerSchema = z.enum(['transport', 'handler']);
const methodSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_./-]+$/u);
const hashSchema = z.string().regex(/^[0-9a-f]{32}$/u);
const byteCountSchema = z.number().int().nonnegative();
/** A JSON-RPC error code, within what the call row's column holds. */
const errorCodeSchema = z
  .number()
  .int()
  .min(JSON_RPC_CODE.min)
  .max(JSON_RPC_CODE.max);

function typed<T>(
  attributes: Attributes,
  key: string,
  schema: z.ZodType<T>,
): T | null {
  if (!attributes.has(key)) return null;
  const parsed = schema.safeParse(attributes.get(key));
  if (!parsed.success)
    throw new ValidationError(
      `The OTLP attribute ${key} is not what the SDK contract names. Send it as the contract's otlp.mcpAttributes describes.`,
    );
  return parsed.data;
}

/** A payload is the JSON text a redact hook let through, whole: no length of ours bounds it. */
function payloadText(attributes: Attributes, key: string): string | null {
  const value = attributes.get(key);
  if (value === undefined) return null;
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    value.includes('\u0000')
  )
    throw new ValidationError(
      `The OTLP attribute ${key} must be well-formed JSON text without NUL characters.`,
    );
  return value;
}

/** Whether a span is one an SDK wrote for an MCP request: it names its layer. */
export function isMcpSdkSpan(attributes: Attributes): boolean {
  return attributes.has(MCP_ATTRIBUTES.layer);
}

/** What a server SDK recorded of one MCP request, for analytics. */
export function mcpFactsOf(attributes: Attributes): McpCallFacts | undefined {
  if (!isMcpSdkSpan(attributes)) return undefined;
  return {
    layer: typed(attributes, MCP_ATTRIBUTES.layer, layerSchema),
    method: typed(attributes, MCP_ATTRIBUTES.method, methodSchema),
    errorCode: typed(attributes, MCP_ATTRIBUTES.errorCode, errorCodeSchema),
    isError: typed(attributes, MCP_ATTRIBUTES.isError, z.boolean()),
    requestBytes: typed(
      attributes,
      MCP_ATTRIBUTES.requestBytes,
      byteCountSchema,
    ),
    responseBytes: typed(
      attributes,
      MCP_ATTRIBUTES.responseBytes,
      byteCountSchema,
    ),
  };
}

/** The request's and its answer's content, where the SDK was set to send it. */
export function payloadOf(attributes: Attributes): CapturedPayload | undefined {
  const request = payloadText(attributes, MCP_ATTRIBUTES.requestPayload);
  const response = payloadText(attributes, MCP_ATTRIBUTES.responsePayload);
  if (request === null && response === null) return undefined;
  return {
    request,
    response,
    requestTruncated:
      typed(attributes, MCP_ATTRIBUTES.requestTruncated, z.boolean()) ?? false,
    responseTruncated:
      typed(attributes, MCP_ATTRIBUTES.responseTruncated, z.boolean()) ?? false,
  };
}

/** A UTC day: what caps an MCP session that never goes idle. */
const SESSION_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The step's session: the keyed hash of the `Mcp-Session-Id` the server
 * issued and the UTC day the span started, named apart from every other
 * session id. A hash needs the key it was taken with, as a principal's does.
 *
 * The day stays in the key, as in a consent's session: a client can hold one
 * session open for days, a journey settles only after a whole window of
 * quiet, and a session id reopens the journey that holds it, so a session
 * that never went idle would be one journey without end.
 */
export function mcpSessionOf(
  attributes: Attributes,
  resource: TelemetryResource,
  start: number,
): IngestEvent['session'] {
  const hash = typed(attributes, MCP_ATTRIBUTES.sessionHash, hashSchema);
  if (hash === null) return null;
  if (resource.hashKeyId === null)
    throw new ValidationError(
      'A hashed MCP session requires a resource hash key ID. Configure agentrail.hash_key_id.',
    );
  const day = String(Math.floor(start / SESSION_DAY_MS));
  return { id: `${MCP_SESSION_PREFIX}${hash}:${day}`, previousId: null };
}

/**
 * What a transport span says of the HTTP request that carried its message,
 * as the API's own recorder takes it from the socket: the header names,
 * the caller's own and within the event's limits, the `Accept` and
 * `Accept-Encoding` cut to them, the message's JSON-RPC id, and the tool a
 * `tools/call` asked for. These are a remote client's own text, so one
 * outside what an event holds is not taken, and the event names it in
 * `redactions`: refused, it would refuse every event the export carries. A
 * span with no header names says nothing of the wire (`transport` null);
 * one with names and no `Accept-Encoding` says the request sent none.
 */
export interface McpRequestFacts {
  readonly accept: string | null;
  readonly transport: {
    readonly headerNames: string;
    readonly acceptEncoding: string | null;
  } | null;
  readonly jsonrpcId: string | null;
  readonly tool: string | null;
  /** The event fields a sent fact was not taken into. */
  readonly notTaken: readonly string[];
}

/** One HTTP token, as a header name is written. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

/** Text cut to `limit` code units on a character boundary; null where none is left. */
function cut(value: string, limit: number): string | null {
  const kept = value.slice(0, limit);
  if (kept.isWellFormed()) return kept.length === 0 ? null : kept;
  const whole = kept.slice(0, -1);
  return whole.length > 0 && whole.isWellFormed() ? whole : null;
}

export function mcpRequestFactsOf(
  attributes: Attributes,
  kind: string,
): McpRequestFacts {
  const notTaken: string[] = [];
  const text = (key: string, field: string): string | null => {
    const value = attributes.get(key);
    if (value === undefined) return null;
    // Text the recorder would not store (a NUL, half a surrogate pair) is
    // not taken, so it never reaches a check that refuses the whole export.
    if (
      typeof value === 'string' &&
      !value.includes('\u0000') &&
      value.isWellFormed()
    )
      return value;
    notTaken.push(field);
    return null;
  };
  const cutTo = (value: string | null, limit: number, field: string) => {
    if (value === null || value.length === 0) return null;
    const kept = cut(value, limit);
    if (kept === null) notTaken.push(field);
    return kept;
  };

  const sentNames = text(MCP_ATTRIBUTES.headerNames, 'actor.transport');
  const names = sentNames?.split(',') ?? null;
  // A name that is no HTTP token is a value, or a value's start: the whole
  // list goes, since no part of it can be trusted to be names only.
  const headerNames =
    names === null
      ? null
      : names.every((name) => HEADER_NAME.test(name))
        ? callersHeaderNames(names)
        : (notTaken.push('actor.transport'), null);
  const acceptEncoding = cutTo(
    text(MCP_ATTRIBUTES.acceptEncoding, 'actor.transport.acceptEncoding'),
    ACTOR_LIMITS.acceptEncoding,
    'actor.transport.acceptEncoding',
  );
  const jsonrpcId = text(MCP_ATTRIBUTES.jsonrpcId, 'content.jsonrpcId');
  const tool =
    kind === 'tool.call' ? text(TOOL_NAME_ATTRIBUTE, 'http.tool') : null;
  return {
    accept: cutTo(
      text(MCP_ATTRIBUTES.accept, 'actor.accept'),
      ACTOR_LIMITS.accept,
      'actor.accept',
    ),
    transport: headerNames === null ? null : { headerNames, acceptEncoding },
    jsonrpcId:
      jsonrpcId === null ||
      (jsonrpcId.length > 0 && jsonrpcId.length <= CONTENT_LIMITS.jsonrpcId)
        ? jsonrpcId
        : (notTaken.push('content.jsonrpcId'), null),
    // A name outside MCP's alphabet is not taken, as the recorder takes none.
    tool: tool !== null && TOOL_NAME.test(tool) ? tool : null,
    notTaken: [...new Set(notTaken)],
  };
}

/**
 * The protocol envelope a step's span read, transport or handler (a handler
 * span reaches here only where it is the step, with no transport span over
 * it): whether a tool's result said it failed, the code of a JSON-RPC error,
 * and the message's JSON-RPC id where the SDK sent it. The SDK sends no
 * progress token or capability names, so they are null, as from a source
 * that reads none.
 */
export function mcpContentOf(
  facts: McpCallFacts | undefined,
  jsonrpcId: string | null,
): IngestEvent['content'] {
  if (facts === undefined) return null;
  return {
    jsonrpcId,
    isError: facts.isError,
    progressToken: null,
    capabilities: null,
    errorCode: facts.errorCode,
  };
}
