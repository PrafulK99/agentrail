import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Inngest } from 'inngest';

import { buildApp } from '../../src/app.js';
import { createNoopTelemetry } from '../../src/observability/reporter.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  createTestFunction,
  testEvent,
} from '../fixtures/inngest/test-function.js';
import { withInngestDevServer } from '../support/inngest-dev-server.js';

const testConfig: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: ['http://localhost:3000'],
  inngest: { isDev: false },
  database: {
    connectionString: 'postgresql://argus:argus@localhost:5432/argus',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

const inheritedInngestEnvironment = new Map(
  Object.entries(process.env).filter(([key]) => key.startsWith('INNGEST_')),
);

beforeAll(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('INNGEST_')) delete process.env[key];
  }
});

afterAll(() => {
  for (const [key, value] of inheritedInngestEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Inngest runtime registration', () => {
  it('drains a real in-flight Inngest invocation during Fastify shutdown', async () => {
    await withInngestDevServer(
      async (hostPort) => {
        const client = new Inngest({
          id: 'argus-api',
          isDev: true,
          baseUrl: `http://127.0.0.1:${hostPort}`,
        });
        const release = deferred();
        const calls = { entered: false, invocations: 0, completed: 0 };
        const app = await buildApp({
          config: testConfig,
          database: database(),
          logger: pino({ enabled: false }),
          telemetry: createNoopTelemetry(),
          ordinaryRouteDeadlineMs: 1,
          inngestClient: client,
          inngestFunctions: [
            createTestFunction(client, async () => {
              calls.invocations += 1;
              calls.entered = true;
              await release.promise;
              calls.completed += 1;
            }),
          ],
        });
        await app.listen({ host: '127.0.0.1', port: 0 });
        return {
          appPort: listeningPort(app),
          app,
          calls,
          release,
          // The body closes the app itself to observe draining. Releasing
          // first keeps a failed assertion from hanging teardown on the
          // in-flight invocation; a second close resolves immediately.
          close: async () => {
            release.resolve();
            await app.close();
          },
        };
      },
      async ({ app, calls, release }, devServer) => {
        const event = testEvent.create({ runId: crypto.randomUUID() });
        await expect(event.validate()).resolves.toBeUndefined();
        const response = await fetch(`${devServer.url}/e/test-key`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
        expect(response.ok).toBe(true);
        await waitFor(() => calls.entered);
        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(calls.invocations).toBe(1);
        let closed = false;
        const closing = app.close().then(() => {
          closed = true;
        });

        await new Promise((resolve) => setTimeout(resolve, 25));
        expect(closed).toBe(false);
        release.resolve();
        await closing;
        expect(closed).toBe(true);
        expect(calls.completed).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(calls.invocations).toBe(1);
      },
    );
  }, 120_000);

  it("runs a step longer than a proxy's idle timeout as one attempt", async () => {
    await withInngestDevServer(
      async (hostPort) => {
        const client = new Inngest({
          id: 'argus-api',
          isDev: true,
          baseUrl: `http://127.0.0.1:${hostPort}`,
        });
        const calls = { invocations: 0 };
        const app = await buildApp({
          config: testConfig,
          database: database(),
          logger: pino({ enabled: false }),
          telemetry: createNoopTelemetry(),
          inngestClient: client,
          inngestFunctions: [
            createTestFunction(client, async () => {
              calls.invocations += 1;
              await new Promise((resolve) => setTimeout(resolve, STEP_MS));
            }),
          ],
        });
        await app.listen({ host: '127.0.0.1', port: 0 });
        // The Dev Server reaches the app only through the proxy, as Inngest
        // reaches the deployed API only through the load balancer.
        const proxy = await idleCuttingProxy(listeningPort(app), IDLE_MS);
        return {
          appPort: proxy.port,
          calls,
          close: async () => {
            await proxy.close();
            await app.close();
          },
        };
      },
      async ({ calls }, devServer) => {
        const event = testEvent.create({ runId: crypto.randomUUID() });
        const sent = await fetch(`${devServer.url}/e/test-key`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(event),
        });
        const { ids } = (await sent.json()) as { ids: string[] };

        await expect
          .poll(() => runStatuses(devServer.url, ids[0] ?? ''), {
            timeout: 30_000,
            interval: 250,
          })
          .toEqual(['Completed']);
        expect(calls.invocations).toBe(1);
      },
    );
  }, 120_000);
});

/** Longer than the proxy lets a connection sit idle, and than one heartbeat. */
const IDLE_MS = 5_000;
const STEP_MS = 7_000;

/**
 * A TCP proxy that closes a connection nothing has crossed, either way, for
 * `idleMs`: what the load balancer does at 120 s.
 */
async function idleCuttingProxy(
  targetPort: number,
  idleMs: number,
): Promise<{ port: number; close(): Promise<void> }> {
  const open = new Set<Socket>();
  const server = createServer((downstream) => {
    const upstream = connect({ host: '127.0.0.1', port: targetPort });
    for (const socket of [downstream, upstream]) {
      open.add(socket);
      socket.once('close', () => open.delete(socket));
      // One side's failure ends the other: the connection is gone either way.
      socket.once('error', () => {
        downstream.destroy();
        upstream.destroy();
      });
    }
    downstream.setTimeout(idleMs, () => {
      downstream.destroy();
      upstream.destroy();
    });
    downstream.pipe(upstream).pipe(downstream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

/** The statuses of the runs an event started, as the Dev Server reports them. */
async function runStatuses(devServerUrl: string, eventId: string) {
  const response = await fetch(`${devServerUrl}/v1/events/${eventId}/runs`);
  const { data } = (await response.json()) as {
    data: { status: string }[] | null;
  };
  return (data ?? []).map((run) => run.status);
}

function database(): DatabaseRuntime {
  return {
    db: {} as DatabaseRuntime['db'],
    poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
    close: () => Promise.resolve(),
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(
        'Timed out waiting for the test function terminal effect',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve: (() => void) | undefined;
  return {
    promise: new Promise<void>((done) => {
      resolve = done;
    }),
    resolve: () => resolve?.(),
  };
}

function listeningPort(app: { listeningOrigin: string }): number {
  return Number(new URL(app.listeningOrigin).port);
}
