import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

/**
 * The runner as a process.
 *
 * A child process, because what is under test is whether the process starts
 * at all and what it says on stderr as it does. Every setting falls back to a
 * default rather than blocking startup, which is only safe while a fallback is
 * named: `AGENTRAIL_LOG_LEVEL=verbose` used to end startup with a raw Pino error
 * naming no setting -- raised a second time by the very handler that exists to
 * report a startup failure.
 */

const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));

const children: ChildProcessWithoutNullStreams[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** A port nothing is listening on, so every claim is refused at once. */
async function closedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  return port;
}

/**
 * Loaded into the child, so its read of the machine's address meets a refused
 * connection whatever this host answers at that address: the closed port the
 * test already gave it as the control plane.
 */
const NO_METADATA_SERVICE = `data:text/javascript,${encodeURIComponent(`
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    realFetch(
      String(input).startsWith('http://169.254.169.254')
        ? new URL(new URL(input).pathname, process.env.AGENTRAIL_CONTROL_URL)
        : input,
      init,
    );
`)}`;

describe('the runner as a process', () => {
  it('starts with settings it cannot use, and names each one on stderr', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-runner-process-'));
    roots.push(root);

    const child = spawn(
      process.execPath,
      ['--import', 'tsx/esm', '--import', NO_METADATA_SERVICE, entry],
      {
        // Exactly what the child needs: a test never inherits an environment.
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          AGENTRAIL_WORKER_MODE: 'service',
          // The two it cannot use.
          AGENTRAIL_LOG_LEVEL: 'verbose',
          AGENTRAIL_RUNNER_SECRET: 'shorter-than-thirty-two',
          // Usable ones, which must not be named.
          AGENTRAIL_IDLE_POLL_SECONDS: '1',
          AGENTRAIL_CONTROL_URL: `http://127.0.0.1:${String(await closedPort())}`,
          AGENTRAIL_RUN_ROOT: join(root, 'runs'),
          AGENTRAIL_RECORD_ROOT: join(root, 'records'),
          AGENTRAIL_RUN_BASE_IMAGE: 'registry.test/argus/run-base:current',
          AGENTRAIL_PREPARED_IMAGE_REPOSITORY:
            'registry.test/argus/prepared-repositories',
          // A `docker` that lists nothing, so the startup sweep of orphaned
          // containers cannot reach a real one on this host.
          AGENTRAIL_DOCKER_BINARY: 'false',
        },
        stdio: 'pipe',
      },
    );
    children.push(child);

    let stdout = '';
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const exited = new Promise<number | null>((resolve) => {
      child.on('exit', resolve);
    });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.includes('asking for work')) resolve();
      });
      // A child that dies says so at once, rather than as a test timeout.
      void exited.then((code) => {
        reject(new Error(`the runner exited ${String(code)}: ${stderr}`));
      });
    });

    child.kill('SIGTERM');
    expect(await exited).toBe(0);
    expect(
      stderr.split('\n').filter((line) => line.includes('configuration')),
    ).toEqual([
      'runner configuration warning: AGENTRAIL_RUNNER_SECRET fell back to its default',
      'runner configuration warning: AGENTRAIL_LOG_LEVEL fell back to its default',
    ]);
    // Starting the real process through tsx took longer than the default
    // five seconds on a 4-vCPU CI runner with a cold transform cache.
  }, 30_000);

  /**
   * Any runner that asks for work may be handed a repository to build, so a
   * daemon that could not build one does not start, and names the settings it
   * lacks.
   */
  it('refuses to start without what it builds repositories with, naming each', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-runner-process-'));
    roots.push(root);

    const child = spawn(process.execPath, ['--import', 'tsx/esm', entry], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        AGENTRAIL_WORKER_MODE: 'service',
        AGENTRAIL_CONTROL_URL: `http://127.0.0.1:${String(await closedPort())}`,
        AGENTRAIL_RUN_ROOT: join(root, 'runs'),
        AGENTRAIL_RECORD_ROOT: join(root, 'records'),
        AGENTRAIL_DOCKER_BINARY: 'false',
      },
      stdio: 'pipe',
    });
    children.push(child);

    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on('exit', resolve);
    });

    // A startup failure is the runner's own fatal log line, as every other
    // one is.
    expect(code).not.toBe(0);
    expect(stdout).toContain(
      'AGENTRAIL_RUN_BASE_IMAGE and AGENTRAIL_PREPARED_IMAGE_REPOSITORY must be set',
    );
  }, 30_000);

  /**
   * A deployed runner that cannot report is a host that can stop working with
   * nothing saying so, so it does not start; locally it needs neither, which
   * the first case above shows.
   */
  const unreported = [
    [
      'without either',
      {},
      'AGENTRAIL_SENTRY_DSN and GIT_COMMIT_SHA must be set',
    ],
    [
      'without the release',
      { AGENTRAIL_SENTRY_DSN: 'https://public@sentry.invalid/1' },
      'GIT_COMMIT_SHA must be set',
    ],
  ] as const;

  it.each(unreported)(
    'refuses to start in a deployed environment %s, naming each key on stderr',
    async (_name, given, named) => {
      const root = await mkdtemp(join(tmpdir(), 'argus-runner-process-'));
      roots.push(root);

      const child = spawn(process.execPath, ['--import', 'tsx/esm', entry], {
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          AGENTRAIL_WORKER_MODE: 'service',
          AGENTRAIL_ENVIRONMENT: 'dev',
          ...given,
          AGENTRAIL_CONTROL_URL: `http://127.0.0.1:${String(await closedPort())}`,
          AGENTRAIL_RUN_ROOT: join(root, 'runs'),
          AGENTRAIL_RECORD_ROOT: join(root, 'records'),
          AGENTRAIL_RUN_BASE_IMAGE: 'registry.test/argus/run-base:current',
          AGENTRAIL_PREPARED_IMAGE_REPOSITORY:
            'registry.test/argus/prepared-repositories',
          AGENTRAIL_DOCKER_BINARY: 'false',
        },
        stdio: 'pipe',
      });
      children.push(child);

      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      const code = await new Promise<number | null>((resolve) => {
        child.on('exit', resolve);
      });

      expect(code).not.toBe(0);
      expect(stderr).toContain(`runner configuration error: ${named} when`);
    },
    30_000,
  );
});
