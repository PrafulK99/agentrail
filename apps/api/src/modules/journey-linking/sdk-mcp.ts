import type { JourneyStep } from '@agentrail/contracts';
import type { LinkageEvent } from '@agentrail/capture-schema';

export { sdkMcpCallOf } from '../../domain/sdk-mcp-span.js';

/**
 * The span to read for this event's call: an MCP step one of our server SDKs
 * sent over OTLP (`otel:<trace>:<span>`). A customer's own OpenTelemetry
 * setup is `other` and names no MCP step. How the span names its call is in
 * `domain/sdk-mcp-span.ts`.
 */
export function sdkMcpSpanOf(
  event: LinkageEvent,
): { traceId: string; spanId: string } | null {
  if (!event.id.startsWith('otel:') || event.emittedBy !== 'argus') return null;
  if (event.surface !== 'mcp' || event.span === null) return null;
  return { traceId: event.span.traceId, spanId: event.span.spanId };
}

/**
 * The MCP tool, resource or prompt a step called: any of them by a server
 * SDK's span (`sdk`, read from it), which says how its call ended, or else a
 * tool named by a recording of the MCP request itself. An SDK that sends the
 * request's facts names its tool on the step too, so the span comes first.
 * Any other step called none.
 */
export function mcpCallOf(
  event: Pick<LinkageEvent, 'http' | 'content'>,
  sdk: NonNullable<JourneyStep['mcp']> | undefined,
): JourneyStep['mcp'] {
  if (sdk !== undefined) return sdk;
  if (event.http !== null && event.http.tool !== null)
    return {
      method: 'tools/call',
      name: event.http.tool,
      // An event stored before the envelope was read has no content.
      failed: event.content === null ? null : event.content.isError,
    };
  return null;
}
