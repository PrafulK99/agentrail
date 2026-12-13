import { sql } from 'kysely';
import { expect, it } from 'vitest';

import {
  bootstrapRoles,
  ROLE_DEFAULTS,
  type BootstrapRolesInput,
} from '../src/bootstrap-roles.js';
import {
  createDatabase,
  DatabaseUnavailableError,
  isPostgresDriverError,
  migratePending,
} from '../src/index.js';
import { withDatabaseTestFixture } from './support/database.js';

const APP = 'argus_app';
const MIGRATOR = 'argus_migrator';
const READER = 'argus_readonly';
const FIRST_PASSWORD = 'first-password-0123456789';
const SECOND_PASSWORD = 'second-password-0123456789';

function inputFor(
  connectionString: string,
  passwords: { app: string; migrator: string },
  resetPasswordRole?: string,
): BootstrapRolesInput {
  const url = new URL(connectionString);
  return {
    host: url.hostname,
    port: Number(url.port),
    database: url.pathname.slice(1),
    master: {
      username: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    },
    app: { username: APP, password: passwords.app },
    migrator: { username: MIGRATOR, password: passwords.migrator },
    reader: { username: READER, password: passwords.migrator },
    log: () => undefined,
    ...(resetPasswordRole ? { resetPasswordRole } : {}),
  };
}

function asRole(
  connectionString: string,
  username: string,
  password: string,
): ReturnType<typeof createDatabase> {
  const url = new URL(connectionString);
  url.username = encodeURIComponent(username);
  url.password = encodeURIComponent(password);
  return createDatabase(
    {
      connectionString: url.toString(),
      maxConnections: 1,
      connectionTimeoutMs: 5_000,
      idleTimeoutMs: 5_000,
    },
    () => undefined,
  );
}

async function withRole<T>(
  connectionString: string,
  username: string,
  password: string,
  callback: (db: ReturnType<typeof createDatabase>['db']) => Promise<T>,
): Promise<T> {
  const runtime = asRole(connectionString, username, password);
  try {
    return await callback(runtime.db);
  } finally {
    await runtime.close();
  }
}

async function canAuthenticate(
  connectionString: string,
  username: string,
  password: string,
): Promise<boolean> {
  try {
    await withRole(connectionString, username, password, async (db) => {
      await sql`select 1`.execute(db);
    });
    return true;
  } catch (error) {
    // A password the role does not have: PostgreSQL's invalid_password,
    // which the pool reports as the database it could not open.
    if (
      error instanceof DatabaseUnavailableError &&
      isPostgresDriverError(error.cause) &&
      error.cause.code === '28P01'
    )
      return false;
    throw error;
  }
}

async function checkInitialGrants(connectionString: string) {
  const report = await bootstrapRoles(
    inputFor(connectionString, {
      app: FIRST_PASSWORD,
      migrator: FIRST_PASSWORD,
    }),
  );

  expect([...report.created].sort()).toEqual([APP, MIGRATOR, READER]);
  expect(report.passwordsReset).toEqual([]);
  expect(report.settings[APP]).toEqual({
    statementTimeout: ROLE_DEFAULTS.app.statementTimeout,
    lockTimeout: ROLE_DEFAULTS.app.lockTimeout,
  });
  expect(report.settings[MIGRATOR]).toEqual({
    statementTimeout: ROLE_DEFAULTS.migrator.statementTimeout,
    lockTimeout: ROLE_DEFAULTS.migrator.lockTimeout,
  });

  // Read back through each role's own session rather than trusting the
  // report: this is what the deployed task actually connects as.
  await withRole(connectionString, APP, FIRST_PASSWORD, async (db) => {
    const effective = await sql<{
      statementTimeout: string;
      lockTimeout: string;
    }>`
    select
      current_setting('statement_timeout') as "statementTimeout",
      current_setting('lock_timeout') as "lockTimeout"
  `.execute(db);
    expect(effective.rows).toEqual([
      {
        statementTimeout: ROLE_DEFAULTS.app.statementTimeout,
        lockTimeout: ROLE_DEFAULTS.app.lockTimeout,
      },
    ]);
    await expect(
      sql`create table app_owned (id integer)`.execute(db),
    ).rejects.toThrow(/permission denied/i);
  });

  await withRole(connectionString, MIGRATOR, FIRST_PASSWORD, async (db) => {
    await expect(
      sql`create table migrator_owned (id integer)`.execute(db),
    ).resolves.toBeDefined();
  });

  // The default privileges are declared under the migrator, so a table
  // it creates is readable and writable by the application.
  await withRole(connectionString, APP, FIRST_PASSWORD, async (db) => {
    await expect(
      sql`insert into migrator_owned (id) values (1)`.execute(db),
    ).resolves.toBeDefined();
  });

  // The reader sees what the application wrote, through the same
  // default privileges, and can change nothing.
  await withRole(connectionString, READER, FIRST_PASSWORD, async (db) => {
    const rows = await sql<{
      id: number;
    }>`select id from migrator_owned`.execute(db);
    expect(rows.rows).toEqual([{ id: 1 }]);
    for (const statement of [
      sql`insert into migrator_owned (id) values (2)`,
      sql`update migrator_owned set id = 3`,
      sql`delete from migrator_owned`,
      sql`create table reader_owned (id integer)`,
    ]) {
      await expect(statement.execute(db)).rejects.toThrow(/permission denied/i);
    }

    // Every role's statements in pg_stat_statements, not only its own.
    const stats = await sql<{
      installed: boolean;
      readsAllStats: boolean;
    }>`
      select
        exists (
          select 1 from pg_extension where extname = 'pg_stat_statements'
        ) as installed,
        pg_has_role(current_user, 'pg_read_all_stats', 'member')
          as "readsAllStats"
    `.execute(db);
    expect(stats.rows).toEqual([{ installed: true, readsAllStats: true }]);
  });
}

async function checkMigratedGrants(connectionString: string) {
  const passwords = { app: FIRST_PASSWORD, migrator: FIRST_PASSWORD };

  // Migrations run as the migrator, so it owns the schema and Kysely's
  // bookkeeping, exactly as the deployed migration task does.
  await withRole(connectionString, MIGRATOR, FIRST_PASSWORD, async (db) => {
    await expect(migratePending(db)).resolves.not.toHaveLength(0);
  });

  // Re-running is what re-applies grants to the new objects and takes
  // the bookkeeping tables back off the application.
  await bootstrapRoles(inputFor(connectionString, passwords));

  await withRole(connectionString, APP, FIRST_PASSWORD, async (db) => {
    await expect(
      sql`select count(*) from kysely_migration`.execute(db),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      sql`update kysely_migration_lock set is_locked = 1`.execute(db),
    ).rejects.toThrow(/permission denied/i);
    // Application tables stay reachable.
    await expect(
      sql`select count(*) from organizations`.execute(db),
    ).resolves.toBeDefined();
  });

  await withRole(connectionString, MIGRATOR, FIRST_PASSWORD, async (db) => {
    await expect(
      sql`select count(*) from kysely_migration`.execute(db),
    ).resolves.toBeDefined();
  });

  // Fails if someone lets the reader read Core sign-in's password, token
  // or session hashes: anyone with read-only access could then check
  // guesses offline. The application still reads and writes them.
  await withRole(connectionString, READER, FIRST_PASSWORD, async (db) => {
    for (const table of [
      'user_credentials',
      'user_sessions',
      'user_session_retired_tokens',
    ]) {
      await expect(
        sql`select count(*) from ${sql.table(table)}`.execute(db),
      ).rejects.toThrow(/permission denied/i);
    }
    await expect(
      sql`select count(*) from users`.execute(db),
    ).resolves.toBeDefined();
  });
  await withRole(connectionString, APP, FIRST_PASSWORD, async (db) => {
    await expect(
      sql`select count(*) from user_sessions`.execute(db),
    ).resolves.toBeDefined();
  });
}

async function checkPasswordRotation(connectionString: string) {
  // An unchanged re-run is the ordinary way to re-apply grants and
  // defaults, and it touches no password.
  const rerun = await bootstrapRoles(
    inputFor(connectionString, {
      app: FIRST_PASSWORD,
      migrator: FIRST_PASSWORD,
    }),
  );
  expect(rerun.created).toEqual([]);
  expect(rerun.passwordsReset).toEqual([]);

  const reset = await bootstrapRoles(
    inputFor(
      connectionString,
      { app: SECOND_PASSWORD, migrator: FIRST_PASSWORD },
      APP,
    ),
  );

  // Exactly one role changed, and the other still answers to its own.
  expect(reset.passwordsReset).toEqual([APP]);
  await expect(
    canAuthenticate(connectionString, APP, SECOND_PASSWORD),
  ).resolves.toBe(true);
  await expect(
    canAuthenticate(connectionString, APP, FIRST_PASSWORD),
  ).resolves.toBe(false);
  await expect(
    canAuthenticate(connectionString, MIGRATOR, FIRST_PASSWORD),
  ).resolves.toBe(true);
  await expect(
    canAuthenticate(connectionString, MIGRATOR, SECOND_PASSWORD),
  ).resolves.toBe(false);

  // A secret that has drifted from the live password without the reset
  // flag stops the run with an instruction, not a bare driver error.
  await expect(
    bootstrapRoles(
      inputFor(connectionString, {
        app: SECOND_PASSWORD,
        migrator: SECOND_PASSWORD,
      }),
    ),
  ).rejects.toThrow(
    /argus_migrator could not connect with the password in its secret/,
  );
}

it('bootstraps role privileges, reapplies them after migration and rotates only the named password', async () => {
  await withDatabaseTestFixture(
    async ({ connectionString }) => {
      await checkInitialGrants(connectionString);
      await checkMigratedGrants(connectionString);
      await checkPasswordRotation(connectionString);
    },
    { migrate: false, isolation: 'cluster' },
  );
}, 180_000);
