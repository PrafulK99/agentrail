import { describe, expect, it } from 'vitest';

import { connectorClientOf } from '../../src/modules/connector-usage/clients.js';

describe('connector usage clients', () => {
  // Fails if someone maps Claude Code to a client of its own (or to other),
  // drops the fallback so an unnamed client is not counted, or matches a
  // known name inside another client's.
  it.each([
    ['claude-code', 'claude'],
    ['claude-ai', 'claude'],
    ['ChatGPT', 'chatgpt'],
    ['codex-mcp-client', 'codex'],
    ['cursor-vscode', 'cursor'],
    ['not-codex-client', 'other'],
    ['windsurf', 'other'],
    [null, 'other'],
  ] as const)('counts MCP client %s as %s', (name, client) => {
    expect(connectorClientOf(name)).toBe(client);
  });
});
