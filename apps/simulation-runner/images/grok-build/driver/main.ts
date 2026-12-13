import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import { field, isObject } from '../../base/driver/json.ts';
import { note } from '../../base/driver/notes.ts';
import { GrokBuildAdapter } from './adapter.ts';

/** Where the entrypoint's `prepare_mcp_servers` writes the run's servers. */
const RUN_MCP_SERVERS = '/tmp/argus-run-mcp.json';

/** `{ "<name>": "<value>" }` as ACP's `[{ name, value }]`. */
function pairs(map: unknown): { name: string; value: unknown }[] {
  return isObject(map)
    ? Object.entries(map).map(([name, value]) => ({ name, value }))
    : [];
}

/**
 * The run's MCP servers (`{ mcpServers: { <name>: <server> } }`, the base's
 * shapes) in ACP's `session/new` shape: a stdio server as `{ name, command,
 * args, env }`, an `http` or `sse` one as `{ type, name, url, headers }`.
 * None when the run has none, which is when the entrypoint wrote no file.
 */
function runMcpServers(): unknown[] {
  let text: string;
  try {
    text = readFileSync(RUN_MCP_SERVERS, 'utf8');
  } catch (error: unknown) {
    if (field(error, 'code') === 'ENOENT') return [];
    throw error;
  }
  const servers = field(JSON.parse(text) as unknown, 'mcpServers');
  if (!isObject(servers)) return [];
  return Object.entries(servers).map(([name, server]) =>
    field(server, 'type') === 'stdio'
      ? {
          name,
          command: field(server, 'command'),
          args: field(server, 'args') ?? [],
          env: pairs(field(server, 'env')),
        }
      : {
          type: field(server, 'type'),
          name,
          url: field(server, 'url'),
          headers: pairs(field(server, 'headers')),
        },
  );
}

// The provider is the one whose address the run was handed, as the
// entrypoint chose it; the persona is asked at that same address.
const personaBase = requiredEnvironment(
  [
    'XAI_BASE_URL',
    'ANTHROPIC_BASE_URL',
    'OPENAI_BASE_URL',
    'DEEPSEEK_BASE_URL',
    'META_BASE_URL',
  ].find((name) => (process.env[name] ?? '') !== '') ?? 'XAI_BASE_URL',
);

// argv: Grok's `agent stdio` command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2));
runDriver({
  agent,
  adapter: new GrokBuildAdapter(agent, note, runMcpServers()),
  personaBase,
});
