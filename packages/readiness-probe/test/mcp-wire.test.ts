import { expect, it } from 'vitest';
import { decodeMcpResponse } from '../src/protocols/mcp-wire.js';

it("reads a 2025-11-25 server's error before initialize, so discovery falls back", () => {
  // Fails if someone rejects a JSON-RPC error whose id is null: a
  // 2025-11-25 server asked server/discover before initialize answers 400
  // this way (the TypeScript SDK's "Server not initialized"; readiness.example.com's two
  // servers did on 2026-10-11, and were never reached until it was read).
  // The body is the SDK's documented answer: MCP bodies are not kept.
  const decoded = decodeMcpResponse(
    JSON.stringify({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Bad Request: Server not initialized' },
      id: null,
    }),
    'application/json',
    400,
    '1',
    false,
  );
  expect(decoded.reason).toBeNull();
});
