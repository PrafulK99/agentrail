import { describe, expect, it } from 'vitest';

import {
  jsonRpcErrorCode,
  toolCallIsError,
} from '../src/modules/agent-tools/tool-result.js';

const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} };
const failed = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  result: { content: [], isError: true },
});

describe('whether a tool call failed', () => {
  // Fails if someone reads only one of the two answers a stateless server
  // gives (a 2025-era client is answered with an SSE stream, a later one
  // with JSON), reads a notification ahead of the response as the answer,
  // or reads a JSON-RPC error or another request's answer as a tool's own
  // result.
  it.each([
    ['a JSON result that failed', call, failed, true],
    [
      'a JSON result that succeeded',
      call,
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [] } }),
      false,
    ],
    [
      'an SSE event whose result failed',
      call,
      `event: message\ndata: ${failed}\n\n`,
      true,
    ],
    [
      'a JSON-RPC error',
      call,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32602, message: 'm' },
      }),
      null,
    ],
    [
      'an SSE stream whose result follows a notification',
      call,
      `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\ndata: ${failed}\n\n`,
      true,
    ],
    ['an answer that is not JSON', call, 'Bad Gateway', null],
    ['an answer that is broken JSON', call, '{"jsonrpc":', null],
    [
      'another method’s answer',
      { ...call, method: 'tools/list' },
      failed,
      null,
    ],
  ])('%s', (_, request, answer, expected) => {
    expect(toolCallIsError(request, answer)).toBe(expected);
  });
});

describe('the JSON-RPC error a request was answered with', () => {
  const error = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32602, message: 'Invalid params' },
  });
  // Fails if someone reads the code from JSON only, so a 2025-era client's
  // SSE answer loses it, or reads a result as an error: analytics counts
  // each by its code.
  it.each([
    ['a JSON error', error, -32602],
    ['an SSE error', `event: message\ndata: ${error}\n\n`, -32602],
    ['a result', failed, null],
    ['an unreadable answer', 'not json', null],
  ])('%s', (_, answer, expected) => {
    expect(jsonRpcErrorCode(answer)).toBe(expected);
  });
});
