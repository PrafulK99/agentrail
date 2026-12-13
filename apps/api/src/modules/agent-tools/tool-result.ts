/**
 * Whether an MCP answer to a `tools/call` said its tool failed, for the
 * journey step the recorder writes of it. A stateless server answers with
 * the response itself, or with an SSE stream (a 2025-era client) whose event
 * carrying the response may follow notifications. The response's
 * `result.isError` is the answer, false where a result leaves it out; null
 * when the response is no result (a JSON-RPC error), when the request was no
 * `tools/call`, or when the body holds no response this can read.
 */
export function toolCallIsError(
  requestBody: unknown,
  answer: string,
): boolean | null {
  if (recordOf(requestBody)?.method !== 'tools/call') return null;
  const result = recordOf(responseOf(answer)?.result);
  return result === null ? null : result.isError === true;
}

/**
 * The code of the JSON-RPC error a request was answered with, or null for an
 * answer that was a result or that holds no response to read.
 */
export function jsonRpcErrorCode(answer: string): number | null {
  const error = recordOf(responseOf(answer)?.error);
  const code = error?.code;
  return typeof code === 'number' && Number.isInteger(code) ? code : null;
}

/** The answer's JSON-RPC response: a message with a result or an error. */
function responseOf(answer: string): Record<string, unknown> | null {
  const messages = answer.trimStart().startsWith('{')
    ? [answer]
    : sseEvents(answer);
  for (const text of messages) {
    const message = recordOf(parsed(text));
    if (message !== null && ('result' in message || 'error' in message))
      return message;
  }
  return null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    // A message that is not JSON holds no response to read.
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
}

/** Each SSE event's `data` lines, joined as the stream's reader joins them. */
function sseEvents(answer: string): string[] {
  return answer
    .split(/\r?\n\r?\n/u)
    .map((event) =>
      event
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).replace(/^ /u, ''))
        .join('\n'),
    )
    .filter((data) => data !== '');
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
