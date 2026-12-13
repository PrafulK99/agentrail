/**
 * The tools a brand discovery attempt's agent is given: a stdio MCP server
 * the recorder lists in the agent's MCP configuration. It holds nothing
 * itself. The tools and their input schemas are the file the recorder wrote
 * for this attempt, and every call is handed to the recorder over its local
 * socket, because two of the three tools must pass through it: a saved
 * secret joins the list of values replaced in the record, and a report's
 * cited events are checked against the record on disk.
 *
 * Written as the image's permission tool is (claude-code/driver/
 * approve-tool.ts): Node runs it directly with the JSONL reader shipped in the image.
 */

import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { jsonLines } from '@agentrail/contracts/json-lines';

import { field, parseObject } from '../base/driver/json.ts';

/** The recorder started this server without a setting it always passes. */
class ToolsSettingMissingError extends Error {
  override readonly name = 'ToolsSettingMissingError';
}

function required(name: string, legacyName: string): string {
  const value = process.env[name] ?? process.env[legacyName];
  if (value === undefined || value === '')
    throw new ToolsSettingMissingError(
      `the tools server was started without ${name}`,
    );
  return value;
}

const tools: unknown = JSON.parse(
  readFileSync(required('AGENTRAIL_TOOLS_FILE', 'ARGUS_TOOLS_FILE'), 'utf8'),
);
const socketPath = required('AGENTRAIL_TOOLS_SOCKET', 'ARGUS_TOOLS_SOCKET');

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** One call, one connection: the question as a line, the answer as a line. */
function askRecorder(call: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let answer = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(`${JSON.stringify(call)}\n`));
    socket.on('data', (chunk: string) => {
      answer += chunk;
    });
    socket.on('end', () => resolve(JSON.parse(answer)));
    socket.on('error', reject);
  });
}

for await (const line of jsonLines(process.stdin)) {
  const message = parseObject(line);
  if (message === undefined || !('id' in message)) continue;
  const { id } = message;
  const params = field(message, 'params');
  switch (field(message, 'method')) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: field(params, 'protocolVersion') ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'agentrail', version: '0' },
        },
      });
      break;
    case 'tools/list':
      send({ jsonrpc: '2.0', id, result: { tools } });
      break;
    case 'tools/call':
      send({
        jsonrpc: '2.0',
        id,
        result: await askRecorder({
          name: field(params, 'name'),
          arguments: field(params, 'arguments'),
        }),
      });
      break;
    default:
      send({ jsonrpc: '2.0', id, result: {} });
  }
}
