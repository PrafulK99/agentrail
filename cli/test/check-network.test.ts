import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { mockSite, type MockSite } from './support/mock-site.js';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(cli, 'dist', 'cli.js');
const preload = join(cli, 'test', 'support', 'record-network.cjs');

interface Logged {
  readonly type: string;
  readonly host?: string;
  readonly port?: number;
  readonly name?: string;
  readonly specifier?: string;
  readonly url?: string;
}

/** Runs the built CLI with every network attempt and module load recorded. */
async function recorded(
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<{ code: number | null; stdout: string; log: Logged[] }> {
  const log = join(await mkdtemp(join(tmpdir(), 'agentrail-net-')), 'log');
  const child = spawn(process.execPath, ['--require', preload, bin, ...args], {
    // No proxy or update-check setting of the developer's leaks in.
    env: { PATH: process.env.PATH ?? '', AGENTRAIL_NETWORK_LOG: log, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on('close', resolve);
  });
  const lines = existsSync(log)
    ? (await readFile(log, 'utf8')).split('\n')
    : [];
  return {
    code,
    stdout,
    log: lines
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Logged),
  };
}

let site: MockSite;
beforeAll(async () => {
  if (!existsSync(bin))
    throw new Error(
      'dist/cli.js is missing: run pnpm --filter agentrail-cli build',
    );
  site = await mockSite();
});
afterAll(() => site.close());

describe('the network agentrail check uses', () => {
  // Fails if someone makes the check resolve a name, open a connection or
  // send a datagram to anything but the target (Agentrail, npm, a telemetry
  // endpoint), or load the telemetry, update-check or sign-in code at all.
  it('contacts only the target and loads none of the signed-in code', async () => {
    const { code, stdout, log } = await recorded(
      ['check', site.origin, '--format', 'json'],
      { AGENTRAIL_SERVER: 'http://example.com' },
    );
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toHaveProperty('coverage');

    const network = log.filter((entry) => entry.type !== 'module');
    expect(network.length).toBeGreaterThan(0);
    for (const entry of network)
      expect(entry).toMatchObject({
        type: 'connect',
        host: '127.0.0.1',
        port: site.port,
      });

    const loaded = log
      .filter((entry) => entry.type === 'module')
      .map((entry) => entry.url ?? '');
    for (const forbidden of [
      /\/agentrail-cli-sdk\//u,
      /\/commander\//u,
      /\/@napi-rs\/keyring\//u,
      /\/@modelcontextprotocol\//u,
      // The chunks that hold the program, its telemetry and update check.
      /\/dist\/(program|runtime)-[A-Z0-9]+\.js$/u,
    ])
      expect(loaded.filter((url) => forbidden.test(url))).toEqual([]);
  });

  // Fails if a signed-in command stops being recorded by the preload: the
  // test above would then pass without proving anything.
  it('records the modules another command loads', async () => {
    const { log } = await recorded(['--help'], {
      AGENTRAIL_NO_UPDATE_CHECK: '1',
    });
    const loaded = log.map((entry) => entry.url ?? '');
    expect(loaded.some((url) => url.includes('commander'))).toBe(true);
    expect(loaded.some((url) => url.includes('agentrail-cli-sdk'))).toBe(true);
  });
});
