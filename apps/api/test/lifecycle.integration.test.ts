import type { DatabaseRuntime } from '@agentrail/db';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { createNoopTelemetry } from '../src/observability/reporter.js';
import { createShutdownHandler } from '../src/shutdown.js';
import type { ApiConfig } from '../src/plugins/config.js';

const config: ApiConfig = {
  appEnv: 'test',
  host: '127.0.0.1',
  port: 0,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://argus:argus@localhost:5432/argus',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
};

function database(): DatabaseRuntime {
  return {
    db: {} as DatabaseRuntime['db'],
    poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
    close: () => Promise.resolve(),
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: (() => void) | undefined;
  return {
    promise: new Promise<void>((done) => {
      resolve = done;
    }),
    resolve: () => resolve?.(),
  };
}

describe('Fastify lifecycle', () => {
  it('stops admission and waits for a real in-flight HTTP request before closing', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    const release = deferred();
    let entered = false;
    app.get('/test/in-flight', async () => {
      entered = true;
      await release.promise;
      return { status: 'done' };
    });
    const address = String(await app.listen({ host: '127.0.0.1', port: 0 }));
    const url = new URL(address);
    url.pathname = '/test/in-flight';
    const request = fetch(url, { headers: { connection: 'close' } });
    // `entered` is set by the in-flight request handler. Control-flow analysis
    // cannot see that run between two awaits, so it reads the flag as never
    // changing and calls this loop condition dead.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    while (!entered) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    const shutdown = createShutdownHandler({
      budgetMs: 5_000,
      closeApp: () => app.close(),
      flushTelemetry: () => Promise.resolve(true),
      flushLogger: () => Promise.resolve(),
    });
    let closed = false;
    const closing = shutdown().then(() => {
      closed = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(closed).toBe(false);
    release.resolve();

    const response = await request;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'done' });
    await closing;
    expect(closed).toBe(true);
  }, 15_000);
});
