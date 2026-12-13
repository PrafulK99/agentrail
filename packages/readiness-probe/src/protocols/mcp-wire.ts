import {
  object,
  boundedTree,
  parseMediaType,
} from '@agentrail/agent-readiness';
interface Decoded {
  value: unknown;
  reason: string | null;
}
function json(text: string): Decoded {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError)
      return { value: null, reason: 'mcp.invalid_envelope' };
    throw error;
  }
  return boundedTree(value)
    ? { value, reason: null }
    : { value: null, reason: 'mcp.parser_limit' };
}
function envelope(value: unknown, id: string): string | null {
  // JSON-RPC 2.0 answers an error with a null id when it could not read the
  // request's: a 2025-11-25 server asked anything before initialize says
  // "Server not initialized" that way (readiness.example.com's did, 2026-10-11).
  if (
    !object(value) ||
    value.jsonrpc !== '2.0' ||
    (value.id !== id && !(value.id === null && value.error !== undefined)) ||
    value.method !== undefined ||
    Object.hasOwn(value, 'result') === Object.hasOwn(value, 'error')
  )
    return 'mcp.invalid_envelope';
  if (
    value.error !== undefined &&
    (!object(value.error) ||
      !Number.isInteger(value.error.code) ||
      typeof value.error.message !== 'string')
  )
    return 'mcp.invalid_envelope';
  return null;
}
function stream(text: string): Decoded {
  const events = text.replace(/\r\n?/g, '\n').split('\n\n');
  if (events.pop()?.trim())
    return { value: null, reason: 'mcp.interrupted_stream' };
  let value: unknown = null;
  for (const event of events) {
    const lines = event.split('\n');
    if (
      lines.some(
        (line) =>
          line.startsWith('event:') && line.slice(6).trim() !== 'message',
      )
    )
      return { value: null, reason: 'mcp.unsupported_stream_event' };
    const data = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    const parsed = json(data);
    if (parsed.reason) return parsed;
    const m = parsed.value;
    if (!object(m) || m.jsonrpc !== '2.0')
      return { value: null, reason: 'mcp.invalid_envelope' };
    if (m.method !== undefined) {
      if (m.id !== undefined)
        return { value: null, reason: 'mcp.unsupported_server_request' };
      if (
        typeof m.method !== 'string' ||
        !m.method.startsWith('notifications/') ||
        m.result !== undefined ||
        m.error !== undefined
      )
        return { value: null, reason: 'mcp.invalid_envelope' };
      continue;
    }
    if (value !== null)
      return { value: null, reason: 'mcp.invalid_duplicate_response' };
    value = m;
  }
  return { value, reason: value === null ? 'mcp.interrupted_stream' : null };
}
export function decodeMcpResponse(
  text: string,
  contentType: string,
  status: number | null,
  id: string,
  notification: boolean,
): Decoded {
  if (notification)
    return {
      value: null,
      reason:
        status === 202 && text === ''
          ? null
          : 'mcp.invalid_notification_response',
    };
  if (status !== 200 && status !== 400)
    return { value: null, reason: 'mcp.http_unverified' };
  const media = parseMediaType(contentType);
  const decoded =
    media === 'text/event-stream'
      ? stream(text)
      : media === 'application/json'
        ? json(text)
        : {
            value: null,
            reason: status === 400 ? null : 'mcp.unsupported_response_media',
          };
  if (decoded.reason || decoded.value === null) return decoded;
  const reason = envelope(decoded.value, id);
  return {
    value: decoded.value,
    reason:
      reason ??
      (status === 400 &&
      object(decoded.value) &&
      decoded.value.result !== undefined
        ? 'mcp.invalid_http_envelope'
        : null),
  };
}
