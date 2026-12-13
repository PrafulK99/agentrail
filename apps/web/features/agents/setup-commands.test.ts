import { describe, expect, it } from 'vitest';
import type { AgentSetup } from '@agentrail/contracts';
import { cliCommands, mcpCommands } from './setup-commands';

const dev: AgentSetup = {
  mcpUrl: 'https://mcp.dev.example.com/mcp',
  readOnlyMcpUrl: 'https://mcp.dev.example.com/mcp/readonly',
  cliEnvironment: 'dev',
};

describe('agent setup commands', () => {
  // Fails if someone builds a command from a fixed URL or environment rather
  // than the deployment's own, or the read-only switch keeps the full server.
  it("names the deployment's own server, and its read-only one when asked", () => {
    expect(mcpCommands(dev, false)?.claudeCode).toBe(
      'claude mcp add --transport http agentrail-dev https://mcp.dev.example.com/mcp',
    );
    expect(mcpCommands(dev, true)?.codex).toBe(
      'codex mcp add agentrail-dev-readonly --url https://mcp.dev.example.com/mcp/readonly',
    );
    expect(cliCommands(dev, true)).toMatchObject({
      signIn: 'agentrail login --env dev',
      setUp: 'agentrail agent setup --env dev --read-only',
    });
    expect(
      cliCommands({ ...dev, cliEnvironment: 'prod' }, false),
    ).toMatchObject({
      signIn: 'agentrail login',
      setUp: 'agentrail agent setup',
    });
  });
});
