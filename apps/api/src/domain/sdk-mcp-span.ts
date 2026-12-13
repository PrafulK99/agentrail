import {
  JOURNEY_MCP_METHODS,
  type JourneyMcpMethod,
} from '@agentrail/contracts';

/**
 * The MCP tool, resource or prompt a server SDK's span called. Every server
 * SDK (`agentrail-node` from 0.2.0, `agentrail-go` from v0.2.0,
 * `agentrail-python` from 0.1.0), in whichever workspace runs it, names a
 * wrapped callback's span `mcp.<method>:<name>` (`mcp.tools/call:search_docs`,
 * `mcp.resources/read:docs`, `mcp.prompts/get:summarize`), with the name it
 * was registered under, and marks it failed (OTLP status ERROR) when its
 * handler threw or a tool's result said it failed. The journey event keeps no
 * span name, so readers take it from the span's stored record.
 */
const STATUS_ERROR = 2;

/** What a stored span called, or null for a span that names no MCP call. */
export function sdkMcpCallOf(span: {
  readonly name: string;
  readonly status: number;
}): { method: JourneyMcpMethod; name: string; failed: boolean } | null {
  for (const method of JOURNEY_MCP_METHODS) {
    const prefix = `mcp.${method}:`;
    if (!span.name.startsWith(prefix)) continue;
    const name = span.name.slice(prefix.length);
    if (name === '') return null;
    return { method, name, failed: span.status === STATUS_ERROR };
  }
  return null;
}

/**
 * The `error.type` a server SDK sets when a tool answered with a result that
 * said it failed (`isError: true`): the OpenTelemetry MCP convention's
 * `tool_error`, and what each SDK set before it adopted that name
 * (`McpOperationError` in agentrail-node and agentrail-python,
 * `mcp.toolResultError` in agentrail-go).
 */
const TOOL_ERROR_TYPES: ReadonlySet<string> = new Set([
  'tool_error',
  'McpOperationError',
  'mcp.toolResultError',
]);

/**
 * How an SDK MCP call ended: it answered; a tool answered with a result
 * that said it failed; or its handler failed (it threw, returned an error or
 * panicked), which the MCP server answers with a JSON-RPC error or, for some
 * SDKs' tools, a failed result of its own.
 */
export type SdkMcpOutcome = 'answered' | 'tool_error' | 'failed';

export function sdkMcpOutcomeOf(span: {
  readonly status: number;
  readonly errorType: string | null;
}): SdkMcpOutcome {
  if (span.status !== STATUS_ERROR) return 'answered';
  return span.errorType !== null && TOOL_ERROR_TYPES.has(span.errorType)
    ? 'tool_error'
    : 'failed';
}
