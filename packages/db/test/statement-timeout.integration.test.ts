import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import { createDatabase } from '../src/index.js';
import { withDatabaseTestFixture } from './support/database.js';

function withQueryParameters(
  connectionString: string,
  parameters: Record<string, string>,
): string {
  const url = new URL(connectionString);
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

describe('database statement timeout', () => {
  it('does not let timeout URL parameters override runtime configuration', async () => {
    await withDatabaseTestFixture(async ({ connectionString }) => {
      const runtime = createDatabase(
        {
          connectionString: withQueryParameters(connectionString, {
            application_name: 'argus-timeout-test',
            idle_in_transaction_session_timeout: '1',
            lock_timeout: '1',
            query_timeout: '1',
            statement_timeout: '1',
          }),
          maxConnections: 1,
          connectionTimeoutMs: 1_000,
          idleTimeoutMs: 1_000,
          statementTimeoutMs: 50,
        },
        () => undefined,
      );

      try {
        const settings = await sql<{
          applicationName: string;
          idleInTransactionSessionTimeout: string;
          lockTimeout: string;
          statementTimeout: string;
        }>`
          select
            current_setting('application_name') as "applicationName",
            current_setting('idle_in_transaction_session_timeout') as "idleInTransactionSessionTimeout",
            current_setting('lock_timeout') as "lockTimeout",
            current_setting('statement_timeout') as "statementTimeout"
          `.execute(runtime.db);

        expect(settings.rows).toEqual([
          {
            applicationName: 'argus-timeout-test',
            idleInTransactionSessionTimeout: '0',
            lockTimeout: '0',
            statementTimeout: '50ms',
          },
        ]);
        await expect(
          sql`select pg_sleep(0.02)`.execute(runtime.db),
        ).resolves.toMatchObject({ rows: [{ pg_sleep: '' }] });
      } finally {
        await runtime.close();
      }
    });
  }, 120_000);
});
