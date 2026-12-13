import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';

import { createMigrationDatabase } from '../src/migration-runtime.js';
import { withDatabaseTestFixture } from './support/database.js';

function withTimeoutParameters(connectionString: string): string {
  const url = new URL(connectionString);
  url.searchParams.set('application_name', 'argus-migration-test');
  url.searchParams.set('idle_in_transaction_session_timeout', '1');
  url.searchParams.set('lock_timeout', '1');
  url.searchParams.set('query_timeout', '1');
  url.searchParams.set('statement_timeout', '1');
  return url.toString();
}

describe('migration database runtime timeouts', () => {
  it('does not inherit timeout values from a database URL', async () => {
    await withDatabaseTestFixture(
      async ({ connectionString }) => {
        const runtime = createMigrationDatabase(
          withTimeoutParameters(connectionString),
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
              applicationName: 'argus-migration-test',
              idleInTransactionSessionTimeout: '0',
              lockTimeout: '0',
              statementTimeout: '0',
            },
          ]);
          await expect(
            sql`select pg_sleep(0.02)`.execute(runtime.db),
          ).resolves.toMatchObject({ rows: [{ pg_sleep: '' }] });
        } finally {
          await runtime.close();
        }
      },
      { migrate: false },
    );
  }, 120_000);
});
