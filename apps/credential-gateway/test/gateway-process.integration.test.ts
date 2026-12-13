import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

import { mintSimulationRunToken } from '@agentrail/simulation-tokens';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * The gateway as a process.
 *
 * A child process, because the property under test is that the process is
 * still there. In-process, a test runner catches an uncaught exception and
 * reports it beside a suite that still says every test passed -- which is
 * exactly how a defect that ends the service stays invisible.
 *
 * It holds the keys every run uses, so a fault that ends it ends every
 * concurrent run on every runner host at once.
 */

const secret = 'a-shared-secret-between-the-control-plane-and-the-gateway';
const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url));

/**
 * Exactly what the child needs, and nothing the developer happens to have.
 *
 * `testing.md`: "Tests build the environment they need; they never inherit
 * one." Spreading `process.env` here meant a host provider key with a
 * trailing newline -- the very shape this service now refuses, and what a
 * CRLF key file or a secret store can deliver -- turned this suite red with a
 * message about none of it.
 */
const closed = (
  environment: Record<string, string>,
): Record<string, string> => ({
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  ...environment,
});

const children: ChildProcessWithoutNullStreams[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

/**
 * A port nothing is listening on. The configured port may not be 0 -- an
 * ephemeral port is not something a deployment should ever ask for -- so a
 * test picks one the way anything else would.
 */
async function freePort(): Promise<number> {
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

/** The child lost its port to another process before it could bind it. */
class PortTakenError extends Error {}

/**
 * Starts the real entry point and waits until it says what it bound to.
 *
 * `freePort` has to close its probe before the child can bind, and on a CI
 * host running every package's suites at once another process can take the
 * port in that gap. Measured on main: the gateway exited with EADDRINUSE.
 * Only that collision is tried again, on a fresh port; anything else the
 * child dies of fails the test as it is.
 */
async function start(environment: Record<string, string>): Promise<{
  child: ChildProcessWithoutNullStreams;
  port: number;
}> {
  const attempts = 3;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await launch(await freePort(), environment);
    } catch (error) {
      if (!(error instanceof PortTakenError) || attempt === attempts) {
        throw error;
      }
    }
  }
}

async function launch(
  port: number,
  environment: Record<string, string>,
): Promise<{ child: ChildProcessWithoutNullStreams; port: number }> {
  const child = spawn(process.execPath, ['--import', 'tsx/esm', entry], {
    env: closed({
      AGENTRAIL_GATEWAY_PORT: String(port),
      AGENTRAIL_GATEWAY_HOST: '127.0.0.1',
      AGENTRAIL_CONTROL_URL: 'http://127.0.0.1:3001',
      ...environment,
    }),
    stdio: 'pipe',
  });
  children.push(child);

  return new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output.includes('holding the provider keys')) {
        resolve({ child, port });
      }
    });
    // A child that dies, or one that binds nothing, says so at once. Waiting
    // for the socket instead turns every such failure into a 30-second test
    // timeout whose message names none of it. `close`, not `exit`: `exit` can
    // fire while the pipes still hold the line that says why.
    child.on('close', (code) => {
      const message = `the gateway exited ${String(code)}: ${output}`;
      reject(
        output.includes('EADDRINUSE')
          ? new PortTakenError(message)
          : new Error(message),
      );
    });
  });
}

function say(port: number, request: string): Promise<string> {
  return new Promise((resolve) => {
    let answer = '';
    const socket: Socket = connect(port, '127.0.0.1', () => {
      socket.write(request);
    });
    socket.on('data', (chunk: Buffer) => {
      answer += chunk.toString('utf8');
    });
    socket.on('close', () => {
      resolve(answer);
    });
    socket.on('error', () => {
      resolve(answer);
    });
  });
}

const upgrade = (target: string) =>
  `GET ${target} HTTP/1.1\r\nhost: g\r\nupgrade: websocket\r\n` +
  'connection: Upgrade\r\nsec-websocket-version: 13\r\n' +
  'sec-websocket-key: t/3mP1HWgUlm4ksdEWwLzw==\r\n\r\n';

describe('the gateway as a process', () => {
  it('outlives a container that resets a connection it was just refused', async () => {
    // Node detaches its own socket error handler before emitting `upgrade`,
    // so from that moment the socket is unowned and an error on it is an
    // uncaught exception. Measured before the fix: the first reset ended the
    // process. The same reset against the ordinary HTTP path never did.
    const { child, port } = await start({
      AGENTRAIL_RUN_TOKEN_SECRET: secret,
      ANTHROPIC_API_KEY: 'a-key-that-is-never-used-here',
    });
    const expired = mintSimulationRunToken({
      secret,
      executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
      provider: 'anthropic',
      expiresAt: new Date(Date.now() - 1_000),
    });

    for (const target of [`/r/${expired}/v1/messages`, '/not-our-mount']) {
      await new Promise<void>((resolve) => {
        const socket: Socket = connect(port, '127.0.0.1', () => {
          socket.write(upgrade(target));
          setTimeout(() => {
            socket.resetAndDestroy();
            setTimeout(resolve, 100);
          }, 40);
        });
        socket.on('error', () => undefined);
      });
    }

    expect(child.exitCode).toBeNull();
    expect(
      await say(port, 'GET /health HTTP/1.1\r\nhost: g\r\n\r\n'),
    ).toContain('200');
  }, 30_000);
});
