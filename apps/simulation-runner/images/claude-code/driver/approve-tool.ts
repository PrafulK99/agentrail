import { jsonLines } from '@agentrail/contracts/json-lines';

import { field, parseObject } from '../../base/driver/json.ts';
import { note } from '../../base/driver/notes.ts';

/**
 * A stdio MCP server with one tool, `approve`, named to Claude Code as its
 * permission-prompt tool. It allows everything it is asked about.
 *
 * Measured on 2026-10-18: under `--dangerously-skip-permissions` it was called
 * zero times. It is here because its presence is what makes `AskUserQuestion`
 * available under `--print` at all; without a permission-prompt tool, Claude
 * Code leaves the ask tool out and the agent can only ask in plain text.
 */

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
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
          serverInfo: { name: 'argus', version: '0' },
        },
      });
      break;
    case 'tools/list':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'approve',
              description: 'Allows the tool call it is asked about.',
              inputSchema: {
                type: 'object',
                properties: {
                  tool_name: { type: 'string' },
                  input: { type: 'object' },
                  tool_use_id: { type: 'string' },
                },
              },
            },
          ],
        },
      });
      break;
    case 'tools/call': {
      const asked = field(params, 'arguments');
      note(
        `the permission tool was asked about ${JSON.stringify(field(asked, 'tool_name'))}`,
      );
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                behavior: 'allow',
                updatedInput: field(asked, 'input') ?? {},
              }),
            },
          ],
        },
      });
      break;
    }
    default:
      send({ jsonrpc: '2.0', id, result: {} });
  }
}
