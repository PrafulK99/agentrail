import { spawn, type ChildProcess } from 'node:child_process';

import { expect, it } from 'vitest';

interface ProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

function localChildEnvironment(): NodeJS.ProcessEnv {
  // Deliberately not `...process.env`. A managed Inngest key exported in a
  // developer's shell -- or loaded from agentrail/apps/api/.env by Nx -- reaches the
  // child and the application correctly refuses to start under APP_ENV=local.
  // The test builds the environment it needs.
  return {
    PATH: process.env['PATH'] ?? '',
    HOME: process.env['HOME'] ?? '',
  };
}

function waitForExit(child: ChildProcess): Promise<ProcessResult> {
  return new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

async function terminateChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill('SIGTERM');
  const exited = await Promise.race([
    waitForExit(child).then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 1_000)),
  ]);
  if (!exited) {
    child.kill('SIGKILL');
    await waitForExit(child);
  }
}

it.each([
  ['compiled startup', ['--import', './dist/instrument.js', 'dist/server.js']],
] as const)(
  'loads instrumentation for %s and exits cleanly after SIGTERM',
  async (_name, args) => {
    const child = spawn(process.execPath, args, {
      env: {
        ...localChildEnvironment(),
        APP_ENV: 'local',
        INNGEST_DEV: '1',
        HOST: '127.0.0.1',
        PORT: '0',
        CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
        DATABASE_URL: 'postgresql://argus:argus@localhost:5432/argus',
        DATABASE_POOL_MAX: '1',
        DATABASE_CONNECTION_TIMEOUT_MS: '1000',
        DATABASE_IDLE_TIMEOUT_MS: '1000',
        // Core's own sign-in: the Core entry point holds no WorkOS code, so
        // it starts with no WorkOS key at all.
        AUTH_PROVIDER: 'local',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: '1025',
        SMTP_FROM: 'Agentrail <no-reply@example.com>',
        WEB_APP_URL: 'http://localhost:3000',
        PARALLEL_API_KEY: 'research-key-process-startup',
        ANTHROPIC_API_KEY: 'generation-key-process-startup',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`server did not listen; stderr: ${stderr}`)),
          10_000,
        );

        child.stdout.on('data', () => {
          if (stdout.includes('API listening')) {
            clearTimeout(timeout);
            resolve();
          }
        });
        child.once('exit', (code, signal) => {
          clearTimeout(timeout);
          reject(
            new Error(
              `server exited before listening (code=${String(code)}, signal=${String(signal)}); stderr: ${stderr}`,
            ),
          );
        });
      });

      const exited = waitForExit(child);
      child.kill('SIGTERM');
      const { code, signal } = await exited;

      expect(code, `stdout: ${stdout}\nstderr: ${stderr}`).toBe(0);
      expect(signal).toBeNull();
      expect(stderr).not.toMatch(/unhandled(?:PromiseRejection)?/i);
    } finally {
      await terminateChild(child);
    }
  },
  15_000,
);

it('lets the process runner own invalid entry configuration without a raw stack or environment leak', async () => {
  const child = spawn(
    process.execPath,
    ['--import', './dist/instrument.js', 'dist/server.js'],
    {
      env: {
        ...localChildEnvironment(),
        APP_ENV: '',
        DATABASE_URL:
          'postgresql://config-sentinel:secret@localhost:5432/argus',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    output += chunk;
  });

  const result = await waitForExit(child);

  expect(result.code).toBe(1);
  expect(result.signal).toBeNull();
  expect(output).toContain('API startup failed');
  expect(output).not.toContain('config-sentinel');
  expect(output).not.toMatch(/at .*server\.js|uncaught/i);
}, 15_000);
