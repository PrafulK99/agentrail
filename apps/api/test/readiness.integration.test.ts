import { describe, expect, it } from 'vitest';
import pino from 'pino';

import { buildApp } from '../src/app.js';
import { createNoopTelemetry } from '../src/observability/reporter.js';
import type { ApiConfig } from '../src/plugins/config.js';
import { withApiDatabaseTestFixture } from './support/database.js';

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

describe('readiness route', () => {
  it('reports a real migrated PostgreSQL database as ready', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const app = await buildApp({
        config,
        database: runtime,
        logger: pino({ enabled: false }),
        telemetry: createNoopTelemetry(),
      });

      const response = await app.inject({ method: 'GET', url: '/ready' });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ready' });
      await app.close();
    });
  }, 120_000);

  it('reports a closed real PostgreSQL runtime as unavailable while liveness remains healthy', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const app = await buildApp({
        config,
        database: runtime,
        logger: pino({ enabled: false }),
        telemetry: createNoopTelemetry(),
      });
      await runtime.close();

      const readiness = await app.inject({ method: 'GET', url: '/ready' });
      const liveness = await app.inject({ method: 'GET', url: '/health' });

      expect(readiness.statusCode).toBe(503);
      expect(readiness.json()).toEqual({ status: 'unavailable' });
      expect(liveness.statusCode).toBe(200);
      expect(liveness.json()).toEqual({ status: 'ok' });
      await app.close();
    });
  }, 120_000);
});
