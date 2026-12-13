import { sql, type Kysely } from 'kysely';

import type { Database } from './database.js';
import { createMigrator } from './migrator.js';

/**
 * The session advisory lock key the pinned Kysely 0.29.4 PostgreSQL adapter
 * uses (`LOCK_ID` in `dialect/postgres/postgres-adapter.js`). The runner takes
 * the same key so Kysely's own acquisition inside each step is reentrant on
 * this connection while every other migration invocation stays excluded.
 * A Kysely upgrade must re-check this value.
 */
export const MIGRATION_ADVISORY_LOCK_ID = 3853314791062309107n;

/**
 * Files with this suffix run outside a transaction. Every other file runs
 * inside one. The suffix survives the provider's extension stripping, so the
 * migration name carries it.
 */
export const NONTRANSACTIONAL_SUFFIX = '.nontransactional';

// `<12-digit timestamp>_<lower snake case description>` with at most the one
// recognized mode suffix. Anything else fails the run before a statement
// executes: a near-miss suffix would otherwise decide transaction mode by
// accident.
const MIGRATION_NAME = /^\d{12}_[a-z0-9_]+(\.nontransactional)?$/;

/**
 * The lock wait a `.nontransactional` file runs under. Those files build
 * indexes `concurrently`, which waits for every transaction already open on
 * the table without blocking writes; under prod traffic one such wait ran past
 * the role's five-second default and failed `202611231570` (2026-11-25). Two
 * minutes is four times the API's 30-second statement timeout. A file that
 * takes a lock that blocks writers sets its own shorter `lock_timeout`, as the
 * foreign-key drops do.
 */
export const NONTRANSACTIONAL_LOCK_TIMEOUT = '2min';

export class MalformedMigrationNameError extends Error {
  constructor(name: string) {
    super(
      `Migration name is not <timestamp>_<description>[${NONTRANSACTIONAL_SUFFIX}]: ${name}`,
    );
    this.name = 'MalformedMigrationNameError';
  }
}

export class MigrationFailedError extends Error {
  constructor(migrationName: string, cause: unknown) {
    // The driver's own message is the diagnosis, so it stays in this message
    // rather than only in the cause chain.
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Migration failed: ${migrationName}: ${reason}`, { cause });
    this.name = 'MigrationFailedError';
  }
}

export interface MigratePendingOptions {
  /** Defaults to this package's `migrations/` directory. */
  migrationFolder?: string;
}

/**
 * Apply pending migrations one file at a time, so every file has an explicit
 * commit boundary and its own transaction mode.
 *
 * `migrateToLatest()` wraps the whole pending batch in one transaction, which
 * makes an enum value unusable by the file after the one that added it and
 * makes per-file transaction mode inexpressible. This holds one connection and
 * the migration advisory lock for the entire selection and execution loop, so
 * the stepping cannot race another invocation between steps.
 *
 * The outer acquisition waits under whatever `lock_timeout` the session has —
 * five seconds from the deployed role default — before Kysely's inner
 * acquisition raises it to an hour for its own statement.
 *
 * Returns the migration names applied, in order. An empty result is success.
 */
export async function migratePending(
  db: Kysely<Database>,
  options: MigratePendingOptions = {},
): Promise<readonly string[]> {
  return db.connection().execute(async (connection) => {
    await sql`select pg_advisory_lock(${sql.lit(
      MIGRATION_ADVISORY_LOCK_ID.toString(),
    )}::bigint)`.execute(connection);
    try {
      const migrator = createMigrator(connection, options.migrationFolder);
      const applied: string[] = [];

      for (;;) {
        const migrations = await migrator.getMigrations();
        for (const { name } of migrations) {
          if (!MIGRATION_NAME.test(name)) {
            throw new MalformedMigrationNameError(name);
          }
        }

        const next = migrations.find(({ executedAt }) => !executedAt);
        if (!next) return applied;

        const nontransactional = next.name.endsWith(NONTRANSACTIONAL_SUFFIX);
        if (nontransactional)
          await sql`set lock_timeout = ${sql.lit(NONTRANSACTIONAL_LOCK_TIMEOUT)}`.execute(
            connection,
          );
        let error: unknown;
        try {
          ({ error } = await migrator.migrateUp({
            disableTransactions: nontransactional,
          }));
        } finally {
          if (nontransactional)
            await sql`reset lock_timeout`.execute(connection);
        }
        if (error) {
          throw new MigrationFailedError(next.name, error);
        }
        applied.push(next.name);
      }
    } finally {
      await sql`select pg_advisory_unlock(${sql.lit(
        MIGRATION_ADVISORY_LOCK_ID.toString(),
      )}::bigint)`.execute(connection);
    }
  });
}
