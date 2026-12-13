import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createLogger,
  logProcessFailure,
} from '../../src/observability/logger.js';

const databaseUrl =
  'postgresql://database-user:database-password@database.test:5432/argus';
// Secrets that must never leave the process. Error names, messages, and stack
// frames are deliberately absent from this list: they are the diagnostic
// channel and are asserted present below.
const sentinels = [
  'first-party-secret',
  databaseUrl,
  'database-password',
  'header-secret',
  'query-secret',
  'body-secret',
  'provider-secret',
  'job-secret',
  'concrete-workspace',
] as const;

function assertNoSentinels(value: unknown): void {
  const serialized = JSON.stringify(value);
  for (const sentinel of sentinels) {
    expect(serialized).not.toContain(sentinel);
  }
}

describe('API logger redaction', () => {
  it('keeps error name, message, and stack in Pino records while masking credentials', async () => {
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

    const error = new Error(`connection failed for ${databaseUrl}`, {
      cause: new Error('upstream socket closed'),
    });
    error.name = 'DatabaseAcquisitionError';
    logProcessFailure(
      logger,
      { service: 'api', appEnv: 'dev', operation: 'database-idle-client' },
      error,
    );
    logProcessFailure(
      logger,
      { service: 'api', appEnv: 'dev', operation: 'uncaught-exception' },
      error,
    );
    logger.error({ err: error }, 'request boundary failure');
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(records).toHaveLength(3);
    assertNoSentinels(records);

    // Diagnostics survive.
    expect(records[0]).toContain('database-idle-client');
    expect(records[0]).toContain('"errorType":"DatabaseAcquisitionError"');
    expect(records[0]).toContain('connection failed for');
    expect(records[0]).toContain('"stack"');
    expect(records[0]).toContain('"level":50');

    // Credentials are masked in place, host and scheme retained.
    expect(records[0]).toContain('postgresql://***@database.test:5432');

    expect(records[1]).toContain('uncaught-exception');
    expect(records[1]).toContain('"level":60');
    expect(records[2]).toContain('request boundary failure');
    expect(records[2]).toContain('"level":50');
  });

  it("nests an error's cause in the record, with the cause's own fields", async () => {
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
    class ProviderRefusal extends Error {
      override readonly name = 'ProviderRefusal';
      readonly providerRequestId = 'req_01HPROVIDER';
    }

    logger.error(
      {
        err: new Error('This invitation could not be sent.', {
          cause: new ProviderRefusal('refused'),
        }),
      },
      'request failed',
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const record = z
      .object({ err: z.object({ cause: z.record(z.string(), z.unknown()) }) })
      .parse(JSON.parse(records[0] ?? ''));
    expect(record.err.cause).toMatchObject({
      type: 'ProviderRefusal',
      providerRequestId: 'req_01HPROVIDER',
    });
  });

  it('still removes caller-controlled request payloads from Pino records', async () => {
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

    logger.error(
      {
        req: {
          headers: { authorization: 'header-secret' },
          query: { token: 'query-secret' },
          body: { password: 'body-secret' },
        },
      },
      'payload redaction check',
    );
    logger.error(
      {
        headers: { 'agentrail-first-party': 'first-party-secret' },
        'agentrail-first-party': 'first-party-secret',
      },
      'first-party redaction check',
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    assertNoSentinels(records);
  });
});
