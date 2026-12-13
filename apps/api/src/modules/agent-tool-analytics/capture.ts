import type { AgentToolOutcome, AgentToolSurface } from '@agentrail/contracts';
import {
  attachesForwardOnly,
  isMcpTransportDiagnostic,
  type LinkageEvent,
} from '@agentrail/capture-schema';

import { CLASSIFIER_VERSION, classifyClient, cliOf } from './classify.js';
import { agentNamed } from '../../domain/agent-names.js';
import { sdkMcpOutcomeOf } from '../../domain/sdk-mcp-span.js';
import { stepCallerOf } from '../../domain/step-caller.js';
import { storedToolName } from '../../domain/tool-names.js';

/** OTLP's status code for a span that failed. */
const STATUS_ERROR = 2;

/** The tool, resource or prompt a server SDK's span names after its method. */
const SDK_SPAN = /^mcp\.(?<method>[^:]+)(?::(?<name>.+))?$/u;

/** One stored step, with what its source recorded beside it. */
export interface RecordedStep {
  readonly event: LinkageEvent;
  /** A server SDK's MCP span: its name, OTLP status and `error.type`. */
  readonly mcpSpan?: {
    readonly name: string;
    readonly status: number;
    readonly errorType: string | null;
  };
  /** What a server SDK's transport wrapper recorded of the request. */
  readonly mcp?: {
    readonly method: string | null;
    readonly errorCode: number | null;
    readonly isError: boolean | null;
    readonly requestBytes: number | null;
    readonly responseBytes: number | null;
  };
}

/** A call's row, as `agent_tool_calls` stores it, without its scope. */
export interface AgentToolCallRow {
  readonly eventId: string;
  readonly surface: AgentToolSurface;
  readonly occurredAt: Date;
  readonly durationMs: number;
  readonly method: string;
  readonly name: string | null;
  readonly service: string | null;
  readonly clientName: string | null;
  readonly clientVersion: string | null;
  readonly protocol: string | null;
  readonly userAgent: string | null;
  readonly clientClass: ReturnType<typeof classifyClient>['clientClass'];
  readonly harness: string | null;
  readonly classifierVersion: number;
  readonly sessionId: string | null;
  readonly outcome: AgentToolOutcome;
  readonly httpStatus: number | null;
  readonly jsonrpcErrorCode: number | null;
  readonly errorType: string | null;
  readonly requestBytes: number | null;
  readonly responseBytes: number | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly verified: boolean;
}

const NON_API_CONTENT_TYPES = [
  'text/html',
  'text/markdown',
  'text/css',
  'text/javascript',
  'application/javascript',
  'image/',
  'font/',
  'audio/',
  'video/',
] as const;

const NON_API_PATHS = new Set([
  '/robots.txt',
  '/llms.txt',
  '/llms-full.txt',
  '/sitemap.xml',
  '/favicon.ico',
]);

/**
 * Whether an HTTP or edge step is a web page, static asset, discovery file,
 * browser fetch or MCP pass-through rather than a programmatic API call.
 * Browsers always send `Sec-Fetch-*` headers (`fetchMetadata !== null`);
 * programmatic API clients (curl, HTTP libraries, agent harnesses) do not.
 */
function isNonApiHttpEvent(event: LinkageEvent): boolean {
  if (event.actor.fetchMetadata !== null) return true;
  if (
    event.actor.userAgent?.startsWith('Mozilla/') === true &&
    agentNamed(event.actor.client, event.actor.userAgent) === null
  ) {
    return true;
  }
  if (event.kind === 'http.discovery' || event.kind.startsWith('mcp.'))
    return true;
  if (event.http === null || event.http.tool !== null) return true;
  const contentType = event.http.contentType?.toLowerCase() ?? null;
  if (
    contentType !== null &&
    NON_API_CONTENT_TYPES.some((prefix) => contentType.startsWith(prefix))
  ) {
    return true;
  }
  const path = routeOf(event);
  if (
    path !== null &&
    (NON_API_PATHS.has(path) || path.startsWith('/.well-known/'))
  ) {
    return true;
  }
  return false;
}

/**
 * Which tab a step is counted on, or null for a step that is none of them.
 * An HTTP/edge step is counted where it entered (`publicEntry !== false`):
 * - on `cli` when `event.cli` is present (`agentrail-cli-sdk`) or its user
 *   agent names a known CLI (`classify.ts`);
 * - on `api` for other programmatic HTTP/edge API requests (excluding browser
 *   traffic, HTML/Markdown/static assets, discovery files and MCP pass-throughs).
 */
function surfaceOf(event: LinkageEvent): AgentToolSurface | null {
  if (event.surface === 'mcp') return 'mcp';
  if (event.surface === 'browser')
    return event.webmcp != null ? 'webmcp' : null;
  if (
    (event.surface === 'http' || event.surface === 'edge') &&
    event.http !== null &&
    event.span?.publicEntry !== false
  ) {
    if (event.cli != null || cliOf(event.actor.userAgent) !== null)
      return 'cli';
    if (isNonApiHttpEvent(event)) return null;
    return 'api';
  }
  return null;
}

/** How a server SDK's span names its method and its tool, resource or prompt. */
function sdkMethodOf(
  step: RecordedStep,
): { method: string; name: string | null } | null {
  if (step.mcpSpan === undefined) return null;
  const named = SDK_SPAN.exec(step.mcpSpan.name)?.groups;
  if (named === undefined) return null;
  return {
    method: step.mcp?.method ?? named['method'] ?? 'request',
    name: named['name'] ?? null,
  };
}

/**
 * An MCP step's method and name. The API's own steps say them in their kind
 * (`mcp.<method>`, `tool.call`, `mcp.request` for a request with no
 * JSON-RPC body) and the tool on `http.tool`; a server SDK's in its span's
 * name (`mcp.<method>:<name>`) and its transport wrapper's method attribute.
 * A kind of `mcp.` alone names no method, and is a request as one with no
 * JSON-RPC body is: a row's method is never empty.
 */
function mcpMethodOf(step: RecordedStep): {
  method: string;
  name: string | null;
} {
  const sdk = sdkMethodOf(step);
  if (sdk !== null) return sdk;
  const { kind, http } = step.event;
  if (kind === 'tool.call')
    return { method: 'tools/call', name: http?.tool ?? null };
  if (kind === 'mcp.request')
    return { method: http?.method ?? 'request', name: null };
  if (kind.startsWith('mcp.')) {
    const method = kind.slice('mcp.'.length);
    return { method: method === '' ? 'request' : method, name: null };
  }
  return { method: kind, name: http?.tool ?? null };
}

/** What a step's method and name are on its tab. */
function methodOf(
  step: RecordedStep,
  surface: AgentToolSurface,
): { method: string; name: string | null } {
  const { event } = step;
  if (surface === 'mcp') return mcpMethodOf(step);
  if (surface === 'webmcp')
    return { method: 'execute', name: event.webmcp?.tool ?? null };
  return {
    method: event.http?.method ?? 'GET',
    name: (surface === 'cli' ? event.cli?.command : null) ?? routeOf(event),
  };
}

const WEBMCP_OUTCOMES = {
  answered: 'ok',
  is_error: 'tool_error',
  threw: 'error',
} as const;

/** How a server SDK's span says its call ended, where it failed. */
function spanOutcomeOf(step: RecordedStep): AgentToolOutcome | null {
  const { mcpSpan } = step;
  if (mcpSpan === undefined || mcpSpan.status !== STATUS_ERROR) return null;
  return sdkMcpOutcomeOf(mcpSpan) === 'tool_error' ? 'tool_error' : 'error';
}

/** The JSON-RPC error code a call was answered with, from the envelope. */
function errorCodeOf(step: RecordedStep): number | null {
  return step.event.content?.errorCode ?? step.mcp?.errorCode ?? null;
}

/** Whether the call's result said its tool failed (`isError`). */
function saidItFailed(step: RecordedStep): boolean {
  return step.event.content?.isError === true || step.mcp?.isError === true;
}

/**
 * How a call ended, by the rules of the product doc: a 405 to a GET, HEAD or
 * DELETE and a 401 to a request that sent no credential are no errors. Then,
 * first to say wins: a JSON-RPC error is an error; a handler that threw (a
 * failed span whose `error.type` is no tool-error name) is an error, though
 * some MCP SDKs answer a thrown tool with an `isError` result of their own;
 * a result that said it failed is a tool error, as is a span that names one;
 * a status of 400 or more is an error.
 */
function outcomeOf(step: RecordedStep): AgentToolOutcome {
  const { event } = step;
  if (isMcpTransportDiagnostic(event)) return 'unsupported_transport';
  if (event.surface === 'mcp' && attachesForwardOnly(event))
    return 'auth_challenge';
  if (event.webmcp != null) return WEBMCP_OUTCOMES[event.webmcp.outcome];
  if (errorCodeOf(step) !== null) return 'error';
  const span = spanOutcomeOf(step);
  if (span === 'error') return 'error';
  if (saidItFailed(step) || span === 'tool_error') return 'tool_error';
  return (event.http?.status ?? 0) >= 400 ? 'error' : 'ok';
}

/** The path a CLI called, without its query. */
function routeOf(event: LinkageEvent): string | null {
  if (event.http === null) return null;
  const query = event.http.path.indexOf('?');
  return query === -1 ? event.http.path : event.http.path.slice(0, query);
}

/** The sizes of what a call sent and what it was answered with. */
function sizesOf(step: RecordedStep): {
  requestBytes: number | null;
  responseBytes: number | null;
} {
  const { event, mcp } = step;
  return {
    requestBytes:
      mcp?.requestBytes ??
      event.webmcp?.argumentBytes ??
      event.http?.requestBytes ??
      null,
    responseBytes:
      mcp?.responseBytes ??
      event.webmcp?.resultBytes ??
      event.http?.responseBytes ??
      null,
  };
}

/** Who called: `event.cli` or the CLI a user agent names on the CLI tab, else the client. */
function clientOf(event: LinkageEvent, surface: AgentToolSurface) {
  const { userAgent } = event.actor;
  // What the client calls itself: a connected app's token's id is no name.
  const { name } = stepCallerOf(event);
  const classified = classifyClient(name, userAgent, surface);
  if (surface === 'cli' && event.cli != null) {
    return {
      clientName: event.cli.name,
      clientVersion: event.cli.version,
      protocol: event.actor.protocol ?? null,
      userAgent,
      clientClass: 'cli' as const,
      harness: event.cli.agent ?? classified.harness,
    };
  }
  const uaCli = surface === 'cli' ? cliOf(userAgent) : null;
  return {
    clientName: uaCli?.name ?? name,
    clientVersion: uaCli?.version ?? event.actor.clientVersion ?? null,
    protocol: event.actor.protocol ?? null,
    userAgent,
    clientClass: surface === 'cli' ? ('cli' as const) : classified.clientClass,
    harness: classified.harness,
  };
}

/**
 * The most of a method a row keeps, in characters. An event's kind has no
 * bound of its own, and a call the collector accepted must not fail on its
 * row: a longer method is cut, on a character boundary.
 */
const METHOD_CHARACTERS = 128;

/**
 * A method and name as a row holds them. A name has no bound of its own
 * either (a CLI's is the path it called, and any request to `/v1/` is
 * recorded, a 404 included) and is indexed, so one past what an index entry
 * holds would fail the call's whole transaction: it is kept to 256
 * characters, labelled as connector usage labels a long tool name.
 */
function bounded(named: { method: string; name: string | null }) {
  const characters = Array.from(named.method);
  return {
    method:
      characters.length <= METHOD_CHARACTERS
        ? named.method
        : characters.slice(0, METHOD_CHARACTERS).join(''),
    name: named.name === null ? null : storedToolName(named.name),
  };
}

/** An HTTP status, or none for a number no HTTP answer carries. */
function httpStatusOf(status: number | null): number | null {
  return status !== null && status >= 100 && status <= 599 ? status : null;
}

/** How a call ended, and what that was read from. */
function endingOf(step: RecordedStep) {
  const { event, mcpSpan } = step;
  return {
    outcome: outcomeOf(step),
    httpStatus: httpStatusOf(event.http?.status ?? null),
    jsonrpcErrorCode: errorCodeOf(step),
    errorType: mcpSpan?.errorType ?? null,
  };
}

/**
 * The call row a stored step makes, or null for a step that is no MCP
 * request, WebMCP tool run or CLI call. Pure: the same step always makes the
 * same row.
 */
export function callOf(
  step: RecordedStep,
  verified: boolean,
): AgentToolCallRow | null {
  const { event } = step;
  const surface = surfaceOf(event);
  if (surface === null) return null;
  return {
    eventId: event.id,
    surface,
    occurredAt: new Date(event.start),
    durationMs: Math.max(0, (event.end ?? event.start) - event.start),
    ...bounded(methodOf(step, surface)),
    service: event.resource.serviceName,
    ...clientOf(event, surface),
    classifierVersion: CLASSIFIER_VERSION,
    sessionId: event.session?.id ?? null,
    ...endingOf(step),
    ...sizesOf(step),
    traceId: event.span?.traceId ?? null,
    spanId: event.span?.spanId ?? null,
    verified,
  };
}
