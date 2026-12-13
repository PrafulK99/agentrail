import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';
import { agentLines, spawnAgent } from '../images/base/driver/agent-process.ts';

const label = 'a\u2028b\u2029c';

it('delivers an agent event containing Unicode separators as one stdout line', async () => {
  const record = JSON.stringify({ text: label });
  const agent = spawnAgent([
    process.execPath,
    '-e',
    'console.log(process.argv[1])',
    record,
  ]);
  const lines: string[] = [];
  for await (const line of agent.lines) lines.push(line);
  expect(lines).toEqual([record]);
  expect(await agent.exited).toBe(0);
});

it.each(['claude-code/driver/approve-tool.ts', 'discovery/attempt-tools.ts'])(
  'replies to a complete MCP record containing Unicode separators in %s',
  async (server) => {
    const dir = await mkdtemp(join(tmpdir(), 'jsonl-tool-'));
    try {
      const path = join(dir, 'tools.json');
      await writeFile(path, '[]');
      const result = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('../images/' + server, import.meta.url))],
        {
          input:
            JSON.stringify({
              jsonrpc: '2.0',
              id: label,
              method: 'initialize',
            }) + '\n',
          encoding: 'utf8',
          env: {
            ...process.env,
            AGENTRAIL_TOOLS_FILE: path,
            AGENTRAIL_TOOLS_SOCKET: join(dir, 'socket'),
          },
        },
      );
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ id: label });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it('reads every byte after the consumer pauses past the post-exit quiet window', async () => {
  const size = 196 * 1024;
  const child = spawn(process.execPath, [
    '-e',
    "console.log('x'.repeat(Number(process.argv[1])))",
    String(size),
  ]);
  const exited = once(child, 'exit');
  // Let the child finish writing even on hosts with a small OS pipe. The
  // driver still backpressures this source at its normal high-water mark.
  const stdout = child.stdout.pipe(
    new PassThrough({ highWaterMark: size + 1 }),
  );
  const output = agentLines(stdout, exited);
  expect(await exited).toEqual([0, null]);
  await delay(1200);
  const lines: string[] = [];
  for await (const line of output) lines.push(line);
  expect(lines.map((line) => line.length)).toEqual([size]);
  expect(lines[0]).toBe('x'.repeat(size));
});

it('rejects the stdout iterator with the original source error', async () => {
  const stdout = new PassThrough();
  const lines = agentLines(stdout, Promise.resolve(0));
  const error = new Error('agent stdout read failed');
  const result = lines.next();
  stdout.emit('error', error);
  await expect(result).rejects.toBe(error);
});
