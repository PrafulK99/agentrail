import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import {
  DatabaseUnavailableError,
  type DatabaseRuntime,
  type PoolStats,
} from '../src/index.js';
import { withDatabaseTestFixture } from './support/database.js';

async function waitForSaturatedPool(
  runtime: DatabaseRuntime,
): Promise<PoolStats> {
  const deadline = Date.now() + 1_000;

  while (Date.now() < deadline) {
    const stats = runtime.poolStats();
    if (stats.total === 2 && stats.waiting === 1) {
      return stats;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error('Expected the pool to saturate with one waiting query');
}

describe('database runtime lifecycle', () => {
  it('bounds the pool and closes it idempotently', async () => {
    await withDatabaseTestFixture(
      async ({ runtime, idleClientErrors }) => {
        const result = await sql<{ one: number }>`select 1 as one`.execute(
          runtime.db,
        );
        const db = runtime.db;
        const concurrentQueries = Array.from({ length: 3 }, () =>
          sql`select pg_sleep(0.2)`.execute(db),
        );
        const concurrentQuerySettlement = Promise.allSettled(concurrentQueries);
        let saturatedStats: PoolStats;

        try {
          saturatedStats = await waitForSaturatedPool(runtime);
        } finally {
          await concurrentQuerySettlement;
        }

        const concurrentQueryOutcomes = await concurrentQuerySettlement;

        expect(result.rows).toEqual([{ one: 1 }]);
        expect(saturatedStats).toEqual({ total: 2, idle: 0, waiting: 1 });
        expect(
          concurrentQueryOutcomes.map((outcome) => outcome.status),
        ).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);

        await runtime.close();
        await runtime.close();

        expect(idleClientErrors).toEqual([]);
      },
      { databaseConfig: { maxConnections: 2 } },
    );
  }, 120_000);

  // Prod's connect timeouts said nothing of the pool: whether every connection
  // was in use, and how many callers queued behind. Fails if the pool's counts
  // are dropped from the error.
  it('names the pool counts on a connect that timed out', async () => {
    await withDatabaseTestFixture(
      async ({ runtime }) => {
        const db = runtime.db;
        const holding = sql`select pg_sleep(1.5)`.execute(db);
        const queued = await Promise.allSettled([
          sql`select 1`.execute(db),
          sql`select 1`.execute(db),
        ]);
        await holding;

        const failures = queued.map((outcome) => {
          if (outcome.status !== 'rejected') {
            throw new Error('Expected a queued query to time out');
          }
          return outcome.reason as unknown;
        });
        for (const failure of failures) {
          expect(failure).toBeInstanceOf(DatabaseUnavailableError);
          expect(failure).toMatchObject({
            message: 'Could not open a database connection',
            cause: { message: 'timeout exceeded when trying to connect' },
          });
        }
        // The first to time out still had the other queued behind it.
        expect(
          failures
            .map((failure) => (failure as DatabaseUnavailableError).pool)
            .sort((a, b) => (a?.waiting ?? 0) - (b?.waiting ?? 0)),
        ).toEqual([
          { total: 1, idle: 0, waiting: 0 },
          { total: 1, idle: 0, waiting: 1 },
        ]);
      },
      { databaseConfig: { maxConnections: 1, connectionTimeoutMs: 300 } },
    );
  }, 120_000);
});
