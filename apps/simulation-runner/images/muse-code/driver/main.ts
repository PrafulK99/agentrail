import { readFileSync } from 'node:fs';

import { spawnAgent } from '../../base/driver/agent-process.ts';
import { requiredEnvironment, runDriver } from '../../base/driver/driver.ts';
import {
  field,
  isObject,
  parseObject,
  stringField,
} from '../../base/driver/json.ts';
import { note } from '../../base/driver/notes.ts';
import { type MuseMcpServer, MuseCodeAdapter } from './adapter.ts';

/**
 * The run's MCP servers (`run_mcp_servers`' `{ mcpServers }` file, which the
 * entrypoint names in AGENTRAIL_MCP_SERVERS when the run has any) in the shape
 * `session/start` takes them. They travel on the wire, so nothing is written
 * into Muse's own configuration on the host's disk. Muse speaks stdio and
 * streamable HTTP only (its schema's transport union is closed), so an `sse`
 * server is handed over by its URL as streamable HTTP, as the Codex image
 * hands every URL server over.
 */
function runMcpServers(): Record<string, MuseMcpServer> {
  const file =
    process.env.AGENTRAIL_MCP_SERVERS ?? process.env.ARGUS_MCP_SERVERS;
  if (file === undefined) return {};
  const servers = field(parseObject(readFileSync(file, 'utf8')), 'mcpServers');
  if (!isObject(servers)) {
    throw new TypeError(`${file} holds no mcpServers object`);
  }
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]): [string, MuseMcpServer] => {
      if (stringField(server, 'type') === 'stdio') {
        const command = stringField(server, 'command');
        if (command === undefined) {
          throw new TypeError(`MCP server ${name} is stdio with no command`);
        }
        const args = field(server, 'args');
        const env = field(server, 'env');
        return [
          name,
          {
            transport: 'stdio',
            command,
            ...(Array.isArray(args) ? { args: args.map(String) } : {}),
            ...(isObject(env) ? { env: stringRecord(env) } : {}),
          },
        ];
      }
      const url = stringField(server, 'url');
      if (url === undefined) {
        throw new TypeError(`MCP server ${name} has no url`);
      }
      const headers = field(server, 'headers');
      return [
        name,
        {
          transport: 'streamableHttp',
          url,
          ...(isObject(headers) ? { headers: stringRecord(headers) } : {}),
        },
      ];
    }),
  );
}

function stringRecord(
  value: Readonly<Record<string, unknown>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, String(entry)]),
  );
}

// argv: the `muse serve` command line, as the entrypoint builds it.
const agent = spawnAgent(process.argv.slice(2));
runDriver({
  agent,
  adapter: new MuseCodeAdapter(
    agent,
    readFileSync('/input/model', 'utf8').trim(),
    runMcpServers(),
    note,
  ),
  // The gateway takes the persona's question under the `/v1` Meta's
  // clients append, as it takes theirs.
  personaBase: requiredEnvironment('META_BASE_URL'),
});
