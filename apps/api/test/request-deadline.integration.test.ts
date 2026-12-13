import type { DatabaseRuntime } from '@agentrail/db';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp, ORDINARY_ROUTE_DEADLINE_MS } from '../src/app.js';
import { createNoopTelemetry } from '../src/observability/reporter.js';
import { ordinaryRouteDeadlinePlugin } from '../src/plugins/ordinary-route-deadline.js';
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('ordinary route deadline', () => {
  it('uses the approved 60 second deadline by default', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    let timeout = 0;
    app.addHook('onRequest', (request, _reply, done) => {
      if (request.routeOptions.url === '/health') {
        timeout = request.routeOptions.handlerTimeout;
      }
      done();
    });

    const response = await app.inject('/health');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(timeout).toBe(ORDINARY_ROUTE_DEADLINE_MS);
    await app.close();
  });

  it('does not abort a completed request after its former deadline and keeps serving after timeout and 500', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    let completedSignal: AbortSignal | undefined;
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, { deadlineMs: 30 });
      scope.get('/test/completed', (request) => {
        completedSignal = request.signal;
        return { status: 'ok' };
      });
      scope.get('/test/timeout', async () => delay(1_000));
      scope.get('/test/500', () => {
        throw new Error('ordinary request failure');
      });
      scope.get('/test/after', () => ({ status: 'ok' }));
    });

    expect((await app.inject('/test/completed')).statusCode).toBe(200);
    await delay(60);
    expect(completedSignal?.aborted).toBe(false);
    expect((await app.inject('/test/timeout')).statusCode).toBe(503);
    expect((await app.inject('/test/after')).statusCode).toBe(200);
    expect((await app.inject('/test/500')).statusCode).toBe(500);
    expect((await app.inject('/test/after')).statusCode).toBe(200);
    await app.close();
  });

  it('holds a route that names its own deadline to that one, not the ordinary one', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, { deadlineMs: 30 });
      scope.get(
        '/test/slow-model',
        { config: { deadlineMs: 1_000 } },
        async () => {
          await delay(100);
          return { status: 'ok' };
        },
      );
    });

    expect((await app.inject('/test/slow-model')).statusCode).toBe(200);
    await app.close();
  });
});

import { request as httpRequest } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
describe('listening HTTP request signal lifetime', () => {
  it('keeps completed-body work live until response completion', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, { deadlineMs: 1000 });
      scope.post('/test/body-live', async (request) => {
        await wait(30, undefined, { signal: request.signal });
        return { aborted: request.signal.aborted };
      });
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${origin}/test/body-live`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ aborted: false });
    } finally {
      await app.close();
    }
  });
  it('retains the ordinary deadline after a complete POST body and prevents late work', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    let late = false;
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, { deadlineMs: 30 });
      scope.post('/test/body-timeout', async (request) => {
        try {
          await wait(500, undefined, { signal: request.signal });
          late = true;
        } catch (error) {
          // The deadline aborting the wait is the point of the test.
          if (!(error instanceof Error && error.name === 'AbortError'))
            throw error;
        }
        return { late };
      });
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${origin}/test/body-timeout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'REQUEST_TIMEOUT',
        message: 'This took too long to answer. Try again in a moment.',
      });
      expect(late).toBe(false);
    } finally {
      await app.close();
    }
  });
  it('aborts on post-body client disconnect and drains awaited work', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    const entered = Promise.withResolvers<AbortSignal>(),
      drained = Promise.withResolvers<void>();
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, { deadlineMs: 1000 });
      scope.post('/test/body-disconnect', async (request) => {
        entered.resolve(request.signal);
        try {
          await wait(1000, undefined, { signal: request.signal });
        } catch (error) {
          // The disconnect aborting the wait is the point of the test.
          if (!(error instanceof Error && error.name === 'AbortError'))
            throw error;
        } finally {
          drained.resolve();
        }
        return {};
      });
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const request = httpRequest(`${origin}/test/body-disconnect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '2' },
    });
    request.on('error', () => undefined);
    // `once` would reject on the reset the destroy causes; the listener above
    // already takes the request's errors, and close follows either way.
    const closed = new Promise<void>((resolve) =>
      request.once('close', () => resolve()),
    );
    request.end('{}');
    try {
      const signal = await entered.promise;
      await wait(20);
      expect(signal.aborted).toBe(false);
      request.destroy();
      await closed;
      await drained.promise;
      expect(signal.aborted).toBe(true);
    } finally {
      request.destroy();
      await app.close();
    }
  });
});

import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';

describe('a download held to progress instead of the deadline', () => {
  // Real sockets share CI CPU with the other suites. A 200ms inactivity window
  // can expire while a progressing client waits to be scheduled.
  const DEADLINE_MS = 1_000;
  // Far more than loopback buffers hold, so the server is still writing when
  // the deadline would fire.
  const SIZE = 24 * 1024 * 1024;

  /**
   * In pieces, the way a stored file is read. One 24 MB buffer would be taken
   * into the response's own memory at once and the response would count as
   * finished long before the client had it -- hiding the very failure these
   * tests are for.
   */
  function archive(): Readable {
    return Readable.from(
      (function* () {
        for (let sent = 0; sent < SIZE; sent += 65_536) {
          yield Buffer.alloc(65_536, 0x61);
        }
      })(),
    );
  }

  // A response that fails after its headers are out throws where nothing
  // catches it, and the server treats that as fatal. Over the same socket the
  // client can still receive every byte, so only this can see it.
  const uncaught: unknown[] = [];
  const record = (error: unknown) => uncaught.push(error);
  beforeEach(() => {
    uncaught.length = 0;
    process.on('uncaughtException', record);
  });
  afterEach(() => {
    process.off('uncaughtException', record);
  });

  async function downloadApp(body: () => Readable) {
    const app = await buildApp({
      config,
      database: database(),
      logger: pino({ enabled: false }),
      telemetry: createNoopTelemetry(),
    });
    await app.register(async (scope) => {
      await scope.register(ordinaryRouteDeadlinePlugin, {
        deadlineMs: DEADLINE_MS,
      });
      scope.get(
        '/test/download',
        { config: { download: true } },
        (_request, reply) =>
          reply
            .type('application/x-tar')
            .header('content-disposition', 'attachment; filename="run.tar"')
            .header('content-length', String(SIZE))
            .send(body()),
      );
    });
    return { app, origin: await app.listen({ host: '127.0.0.1', port: 0 }) };
  }

  /** Reads the whole response, calling `pace` after every chunk. */
  function read(
    url: string,
    pace: (response: IncomingMessage, chunk: Buffer) => void,
  ) {
    return new Promise<{ status: number; received: number; complete: boolean }>(
      (resolve, reject) => {
        const request = httpRequest(url, (response) => {
          let received = 0;
          const settle = () => {
            resolve({
              status: response.statusCode ?? 0,
              received,
              complete: response.complete,
            });
          };
          response.on('data', (chunk: Buffer) => {
            received += chunk.length;
            pace(response, chunk);
          });
          response.on('end', settle);
          response.on('error', settle);
          response.on('aborted', settle);
        });
        request.on('error', reject);
        request.end();
      },
    );
  }

  it('finishes a download that keeps moving for longer than the deadline', async () => {
    const { app, origin } = await downloadApp(archive);
    try {
      const started = Date.now();
      // About 4 MB/s: 24 MB takes ~6 s, several deadlines, while the client
      // resumes every ~16ms rather than approaching the inactivity limit.
      const result = await read(
        `${origin}/test/download`,
        (response, chunk) => {
          response.pause();
          setTimeout(() => response.resume(), chunk.length / 4_096);
        },
      );

      expect(Date.now() - started).toBeGreaterThan(DEADLINE_MS * 3);
      expect(result).toEqual({ status: 200, received: SIZE, complete: true });
      expect(uncaught).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('closes a download that stops moving, and keeps serving', async () => {
    const { app, origin } = await downloadApp(archive);
    try {
      // Stops reading at the first chunk, once, for five times the limit.
      let stopped = false;
      const result = await read(`${origin}/test/download`, (response) => {
        if (stopped) return;
        stopped = true;
        response.pause();
        setTimeout(() => response.resume(), DEADLINE_MS * 5);
      });

      expect(result.status).toBe(200);
      expect(result.complete).toBe(false);
      expect(result.received).toBeLessThan(SIZE);
      expect((await fetch(`${origin}/health`)).status).toBe(200);
      expect(uncaught).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('answers a download that fails before its first byte with the ordinary error', async () => {
    const { app, origin } = await downloadApp(
      () =>
        new Readable({
          read() {
            this.destroy(new Error('the stored archive could not be opened'));
          },
        }),
    );
    try {
      const response = await fetch(`${origin}/test/download`);

      expect(response.status).toBe(500);
      expect(response.headers.get('content-type')).toContain(
        'application/json',
      );
      expect(response.headers.get('content-disposition')).toBeNull();
      expect(await response.json()).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side. Try again in a moment.',
        requestId: response.headers.get('x-request-id'),
      });
    } finally {
      await app.close();
    }
  });
});
