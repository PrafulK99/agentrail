import { Writable } from 'node:stream';

import { DatabaseUnavailableError, type DatabaseRuntime } from '@agentrail/db';
import Fastify, { LogController } from 'fastify';
import type { FastifyPluginCallback } from 'fastify';
import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import {
  ConfigurationError,
  ConflictError,
  DatabaseQueryError,
  InternalError,
  NotFoundError,
  RequestTimeoutError,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
} from '../../src/errors/index.js';
import { createLogger } from '../../src/observability/logger.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { observabilityPlugin } from '../../src/plugins/observability.js';
import {
  correlationOf,
  createRequestId,
  requestContextPlugin,
} from '../../src/plugins/request-context.js';

const config: ApiConfig = {
  appEnv: 'local',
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

function inMemoryLogger(): { logger: pino.Logger; records: string[] } {
  const records: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      records.push((chunk as Buffer).toString());
      callback();
    },
  });
  return {
    logger: pino({ level: 'debug', base: null }, destination),
    records,
  };
}

function inMemoryTelemetry(): {
  telemetry: Telemetry;
  captured: Array<{ error: unknown; context: unknown }>;
} {
  const captured: Array<{ error: unknown; context: unknown }> = [];
  return {
    telemetry: {
      captureException(error, context) {
        captured.push({ error, context });
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
    captured,
  };
}

async function createLoggingApp(
  logger: pino.Logger,
  feature: FastifyPluginCallback,
) {
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: createRequestId,
  });
  await app.register(requestContextPlugin);
  await app.register(observabilityPlugin, config);
  await app.register(feature);
  return app;
}

async function waitForLogFlush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('API request observability', () => {
  it('emits one allowlisted completion record without request secrets', async () => {
    const logs = inMemoryLogger();
    const app = await createLoggingApp(
      logs.logger,
      (feature, _options, done) => {
        feature.post('/test/logging/:workspaceId', () => ({
          status: 'ok',
        }));
        done();
      },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/test/logging/acme?token=query-secret',
      headers: {
        authorization: 'Bearer header-secret',
        cookie: 'session=cookie-secret',
      },
      payload: { password: 'body-secret' },
    });
    await waitForLogFlush();

    expect(response.statusCode).toBe(200);
    const completion = logs.records.filter((record) =>
      record.includes('request completed'),
    );
    expect(completion).toHaveLength(1);
    expect(completion[0]).toContain('"route":"/test/logging/:workspaceId"');
    const requestId = response.headers['x-request-id'];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(completion[0]).toContain(`"requestId":"${String(requestId)}"`);
    for (const secret of [
      'query-secret',
      'header-secret',
      'cookie-secret',
      'body-secret',
      'acme',
      'postgresql://',
      'DATABASE_URL',
    ]) {
      expect(completion[0]).not.toContain(secret);
    }
    await app.close();
  });

  it('correlates an API-owned request id in the error response, log, and telemetry', async () => {
    const logs = inMemoryLogger();
    const telemetry = inMemoryTelemetry();
    const app = await buildApp({
      config,
      database: database(),
      logger: logs.logger,
      telemetry: telemetry.telemetry,
    });
    app.get('/test/telemetry', () => {
      throw new Error('provider token=internal-secret');
    });

    const response = await app.inject({
      method: 'GET',
      url: '/test/telemetry?apiKey=query-secret',
      headers: { 'x-request-id': 'hostile-request-id' },
    });
    await waitForLogFlush();
    const requestId = response.headers['x-request-id'];

    expect(response.statusCode).toBe(500);
    expect(requestId).not.toBe('hostile-request-id');
    expect(telemetry.captured).toHaveLength(1);
    expect(telemetry.captured[0]?.context).toMatchObject({ requestId });
    // The line holding the stack names the request id the way every other
    // line does, so one search finds both.
    const failure = logs.records.find((record) =>
      record.includes('request failed'),
    );
    expect(failure).toContain(`"requestId":"${String(requestId)}"`);
    await app.close();
  });

  it("carries the request's ids on every line made while serving it", async () => {
    const records: string[] = [];
    const logger = createLogger(
      { appEnv: 'dev' },
      new Writable({
        write(chunk, _encoding, callback) {
          records.push((chunk as Buffer).toString());
          callback();
        },
      }),
    );
    const app = await buildApp({
      config,
      database: database(),
      logger,
      telemetry: inMemoryTelemetry().telemetry,
    });
    const orgId = '0199f2c1-0000-7000-8000-00000000000a';
    const userId = '0199f2c1-0000-7000-8000-00000000000b';
    const workspaceId = '0199f2c1-0000-7000-8000-00000000000c';
    app.post('/test/correlated/:workspaceId', (request) => {
      // What authentication records once it knows who made the request.
      const correlation = correlationOf(request);
      correlation.orgId = orgId;
      correlation.userId = userId;
      app.log.info('inside the handler');
      throw new ConflictError(
        'This person is already a member of the organization.',
      );
    });

    const response = await app.inject({
      method: 'POST',
      url: `/test/correlated/${workspaceId}`,
      payload: { name: 'read before the handler runs' },
    });
    await waitForLogFlush();
    const requestId = String(response.headers['x-request-id']);

    const inside = records.find((record) =>
      record.includes('inside the handler'),
    );
    expect(JSON.parse(String(inside))).toMatchObject({
      requestId,
      orgId,
      userId,
      // The workspace its route names, from the route's own parameter.
      workspaceId,
      route: '/test/correlated/:workspaceId',
    });
    const completion = records.find((record) =>
      record.includes('request completed'),
    );
    expect(JSON.parse(String(completion))).toMatchObject({
      requestId,
      orgId,
      userId,
      status: 409,
      errorCode: 'CONFLICT',
      errorName: 'ConflictError',
      // Why it was refused, in deployed logs where the debug line is not.
      errorMessage: 'This person is already a member of the organization.',
    });
    await app.close();
  });

  it('reports unknown and every initial typed 5xx failure once but not expected 4xx outcomes', async () => {
    const logs = inMemoryLogger();
    const telemetry = inMemoryTelemetry();
    const app = await buildApp({
      config,
      database: database(),
      logger: logs.logger,
      telemetry: telemetry.telemetry,
    });
    app.get('/test/not-found', () => {
      throw new NotFoundError(
        'This tag does not exist or you do not have access to it.',
      );
    });
    const errors = [
      ['unknown', new Error('unexpected failure'), 500],
      // A matching message or reset code is still a server failure when
      // the incoming body was not aborted. Fails if the body guard is removed.
      ['abort-message', new Error('aborted'), 500],
      [
        'reset-error',
        Object.assign(new Error('aborted'), {
          code: 'ECONNRESET',
          statusCode: 400,
        }),
        500,
      ],
      ['request-timeout', new RequestTimeoutError(), 503],
      [
        'upstream-unavailable',
        new RetryableThirdPartyError(
          'Sign-in is not available right now. Try again in a moment.',
        ),
        503,
      ],
      [
        'upstream-rejected',
        new TerminalThirdPartyError(
          'This invitation could not be sent. Try again, or contact support if it keeps happening.',
        ),
        502,
      ],
      [
        'database-unavailable',
        new DatabaseUnavailableError('Could not open a database connection'),
        500,
      ],
      ['configuration', new ConfigurationError('SETTING is required'), 500],
      ['database-query', new DatabaseQueryError({ code: '22021' }), 500],
      ['internal', new InternalError(), 500],
    ] as const;
    for (const [name, error] of errors) {
      app.get(`/test/${name}`, () => {
        throw error;
      });
    }

    expect((await app.inject('/test/not-found')).statusCode).toBe(404);
    expect(telemetry.captured).toHaveLength(0);
    for (const [index, [name, error, expectedStatusCode]] of errors.entries()) {
      const response = await app.inject(`/test/${name}`);
      expect(response.statusCode).toBe(expectedStatusCode);
      expect(telemetry.captured).toHaveLength(index + 1);
      expect(telemetry.captured[index]?.error).toBe(error);
    }
    await waitForLogFlush();

    const completions = logs.records.filter((record) =>
      record.includes('request completed'),
    );
    expect(completions).toHaveLength(errors.length + 1);
    expect(completions[0]).toContain('"status":404');
    expect(completions[0]).toContain('"level":30');
    for (const completion of completions.slice(1)) {
      expect(completion).toContain('"level":50');
    }
    expect(telemetry.captured).toHaveLength(errors.length);
    await app.close();
  });

  it('keeps the original error response when telemetry reporting throws', async () => {
    const app = await buildApp({
      config,
      database: database(),
      logger: inMemoryLogger().logger,
      telemetry: {
        captureException: () => {
          throw new Error('telemetry unavailable');
        },
        startCheckIn: () => 'check-in',
        checkIn: () => undefined,
        flush: () => Promise.resolve(false),
      },
    });
    app.get('/test/reporter-failure', () => {
      throw new InternalError();
    });

    const response = await app.inject('/test/reporter-failure');

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
    await app.close();
  });

  it('does not emit ordinary completion records for liveness or readiness probes', async () => {
    const logs = inMemoryLogger();
    const telemetry = inMemoryTelemetry();
    const app = await buildApp({
      config,
      database: database(),
      logger: logs.logger,
      telemetry: telemetry.telemetry,
    });

    expect(
      (await app.inject({ method: 'GET', url: '/health' })).statusCode,
    ).toBe(200);
    const readiness = await app.inject({ method: 'GET', url: '/ready' });
    expect(readiness.statusCode).toBe(503);
    expect(readiness.json()).toEqual({ status: 'unavailable' });
    await waitForLogFlush();
    expect(
      logs.records.filter((record) => record.includes('request completed')),
    ).toHaveLength(0);
    expect(telemetry.captured).toHaveLength(0);
    await app.close();
  });
});
