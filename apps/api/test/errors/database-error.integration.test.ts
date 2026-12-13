import { DatabaseUnavailableError, sql } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import {
  ApplicationError,
  DatabaseQueryError,
  NamedConstraintConflictError,
  translateDatabaseError,
} from '../../src/errors/index.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

async function failureOf(query: Promise<unknown>): Promise<unknown> {
  try {
    await query;
  } catch (error) {
    return translateDatabaseError(error);
  }
  throw new Error('Expected the query to fail');
}

// What PostgreSQL refuses is named for what it is, and none of it is an
// answer a client is meant to get: the error handler answers both as an
// internal error and reports them under their own names.
describe('a PostgreSQL failure', () => {
  it('is a rejected query when the code sent what the database refuses', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const failure = await failureOf(
        sql`select ${'secret\u0000value'}::text`.execute(runtime.db),
      );

      expect(failure).toBeInstanceOf(DatabaseQueryError);
      expect(failure).not.toBeInstanceOf(ApplicationError);
      expect(failure).toMatchObject({ sqlState: '22021' });
      expect(String((failure as Error).message)).not.toContain('secret');
    });
  }, 120_000);

  it('keeps where the query ran and the column it refused, never the value', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      await sql`create temporary table probe (label text not null, note text)`.execute(
        runtime.db,
      );
      async function insertProbeRow(): Promise<unknown> {
        return await sql`insert into probe (label, note) values (null, ${'secret note'})`.execute(
          runtime.db,
        );
      }

      const failure = await failureOf(insertProbeRow());

      expect(failure).toMatchObject({
        sqlState: '23502',
        table: 'probe',
        column: 'label',
      });
      // The query's own frames, down to the code that sent it.
      expect((failure as Error).stack).toContain('insertProbeRow');
      expect(JSON.stringify(failure)).not.toContain('secret');
    });
  }, 120_000);

  it('is the database unavailable when PostgreSQL stops serving the connection', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const failure = await failureOf(
        sql`select pg_terminate_backend(pg_backend_pid())`.execute(runtime.db),
      );

      expect(failure).toBeInstanceOf(DatabaseUnavailableError);
    });
  }, 120_000);

  // Fails if translateDatabaseError lets PostgreSQL 55P03 (lock_not_available)
  // surface as an unhandled 500 DatabaseQueryError instead of a 409 conflict
  //.
  it('translates a lock timeout (55P03) into a 409 conflict', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const failure = await failureOf(
        sql`do $$ begin raise exception using errcode = '55P03'; end $$`.execute(
          runtime.db,
        ),
      );

      expect(failure).toBeInstanceOf(NamedConstraintConflictError);
      expect(failure).toMatchObject({
        statusCode: 409,
        code: 'RESOURCE_OPERATION_IN_PROGRESS',
      });
    });
  }, 120_000);
});
