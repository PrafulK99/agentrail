import type { DatabaseRuntime } from '@agentrail/db';
import { publicErrorResponseSchema } from '@agentrail/contracts';
import type { ZodTypeProvider } from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildApp } from '../src/app.js';
import { NotFoundError } from '../src/errors/index.js';
import type { ApiConfig } from '../src/plugins/config.js';

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://argus:argus@localhost:5432/argus',
    maxConnections: 5,
    connectionTimeoutMs: 5000,
    idleTimeoutMs: 30000,
  },
};

function createLifecycleRuntime(): {
  runtime: DatabaseRuntime;
  isClosed: () => boolean;
} {
  let closeCount = 0;

  return {
    runtime: {
      db: {} as DatabaseRuntime['db'],
      poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
      close: () => {
        closeCount += 1;
        if (closeCount > 1) {
          return Promise.reject(
            new Error('database runtime closed more than once'),
          );
        }
        return Promise.resolve();
      },
    },
    isClosed: () => closeCount === 1,
  };
}

describe('buildApp', () => {
  it.each(['PATCH', 'DELETE'])(
    'allows browser %s preflight with API headers',
    async (method) => {
      const database = createLifecycleRuntime();
      const app = await buildApp({ config, database: database.runtime });
      try {
        const response = await app.inject({
          method: 'OPTIONS',
          url: '/v1/organizations/test-organization',
          headers: {
            origin: 'http://localhost:3000',
            'access-control-request-method': method,
            'access-control-request-headers':
              'authorization,content-type,idempotency-key',
          },
        });
        expect(response.statusCode).toBe(204);
        expect(response.headers['access-control-allow-origin']).toBe(
          'http://localhost:3000',
        );
        expect(
          String(response.headers['access-control-allow-methods'])
            .split(',')
            .map((value) => value.trim()),
        ).toContain(method);
        expect(response.headers['access-control-allow-headers']).toBe(
          'authorization,content-type,idempotency-key',
        );
      } finally {
        await app.close();
      }
    },
  );

  it('does not return a CORS origin for an unlisted origin', async () => {
    const database = createLifecycleRuntime();
    const app = await buildApp({ config, database: database.runtime });

    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://unlisted.example.com' },
    });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    await app.close();
  });

  it('closes its single database runtime when the app closes', async () => {
    const database = createLifecycleRuntime();
    const app = await buildApp({ config, database: database.runtime });

    expect(database.isClosed()).toBe(false);
    await app.close();
    expect(database.isClosed()).toBe(true);
  });

  it('allowlists known and unknown errors without leaking internal fields', async () => {
    const database = createLifecycleRuntime();
    const app = await buildApp({ config, database: database.runtime });
    app.get('/test/known-error', () => {
      throw new NotFoundError('tenant 9 credentials leaked', {
        cause: new Error('password=unsafe'),
      });
    });
    app.get('/test/unknown-error', () => {
      throw Object.assign(new Error('token=unsafe'), { extra: 'unsafe' });
    });

    for (const [url, statusCode, code] of [
      ['/test/known-error', 404, 'NOT_FOUND'],
      ['/test/unknown-error', 500, 'INTERNAL_ERROR'],
    ] as const) {
      const response = await app.inject({ method: 'GET', url });
      const body = publicErrorResponseSchema.parse(response.json());
      expect(response.statusCode).toBe(statusCode);
      expect(body.code).toBe(code);
      expect(body.requestId).toBe(response.headers['x-request-id']);
      expect(body).toEqual({
        code,
        message: body.message,
        requestId: body.requestId,
      });
      expect(response.body).not.toContain('unsafe');
    }

    const healthy = await app.inject({ method: 'GET', url: '/health' });
    expect(healthy.statusCode).toBe(200);
    await app.close();
  });

  it('turns invalid handler output into a safe internal error instead of stripping it', async () => {
    const database = createLifecycleRuntime();
    const app = await buildApp({ config, database: database.runtime });
    app.withTypeProvider<ZodTypeProvider>().get(
      '/test/invalid-output',
      {
        schema: {
          response: { 200: z.object({ status: z.literal('ok') }).strict() },
        },
      },
      () => ({ status: 'ok' as const, privateDetail: 'unsafe' }),
    );

    const response = await app.inject({
      method: 'GET',
      url: '/test/invalid-output',
    });
    expect(response.statusCode).toBe(500);
    const body = publicErrorResponseSchema.parse(response.json());
    expect(body).toEqual({
      code: 'INTERNAL_ERROR',
      message: body.message,
      requestId: response.headers['x-request-id'],
    });
    expect(response.body).not.toContain('privateDetail');
    await app.close();
  });
});
