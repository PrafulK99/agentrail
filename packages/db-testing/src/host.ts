import { PostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';

/**
 * The migrated database every leased database is cloned from. Migrations run
 * against it exactly once per host, so a lease costs a file copy rather than a
 * replay of the whole migration history.
 */
export const TEMPLATE_DATABASE = 'argus_fixture_template';

export interface FixtureHostOptions {
  /** Postgres image, so the caller stays the single source of the pinned tag. */
  image: string;
  /**
   * Applies the full migration history to the template. The caller owns this
   * because the mechanism must not depend on `@agentrail/db` -- that import would
   * make `@agentrail/db` -> `@agentrail/db-testing` -> `@agentrail/db` a project cycle.
   *
   * It must close every connection it opens: PostgreSQL refuses to clone a
   * template that still has sessions attached. Lingering backends are
   * terminated defensively here, but a caller that leaks a pool will still
   * leak it for the rest of the run.
   */
  migrate: (connectionString: string) => Promise<void>;
}

export interface FixtureHost {
  /** Connects to the default database with rights to create and drop others. */
  adminConnectionString: string;
  stop: () => Promise<void>;
}

/** Points an existing connection string at a different database on the same server. */
export function databaseUrl(connectionString: string, database: string) {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

export async function terminateBackends(client: pg.Client, database: string) {
  await client.query(
    `select pg_terminate_backend(pid) from pg_stat_activity
      where datname = $1 and pid <> pg_backend_pid()`,
    [database],
  );
}

/**
 * Starts one Postgres container and migrates the template inside it. Intended
 * to run once per Vitest project from `globalSetup`: Vitest isolates the module
 * registry per test file, so a module-scoped singleton would start one
 * container per file rather than one per run.
 */
export async function startFixtureHost({
  image,
  migrate,
}: FixtureHostOptions): Promise<FixtureHost> {
  const container = await new PostgreSqlContainer(image).start();
  const adminConnectionString = container.getConnectionUri();
  const admin = new pg.Client({ connectionString: adminConnectionString });
  await admin.connect();
  try {
    await admin.query(`create database "${TEMPLATE_DATABASE}"`);
    await migrate(databaseUrl(adminConnectionString, TEMPLATE_DATABASE));
    await terminateBackends(admin, TEMPLATE_DATABASE);
    await admin.end();
  } catch (error) {
    // Close the client before the server it is attached to, so a failed setup
    // surfaces the original error rather than a teardown socket error.
    // eslint-disable-next-line argus/no-swallowed-errors, argus/no-unexamined-catch -- best-effort: closing the admin client while setup is already failing; the setup error is rethrown below and must not be replaced
    await admin.end().catch(() => undefined);
    await container.stop();
    throw error;
  }
  return {
    adminConnectionString,
    stop: async () => {
      await container.stop();
    },
  };
}

/**
 * Leases a whole Postgres server for the duration of `callback` -- the
 * pre-template behaviour, one container per call.
 *
 * Reserved for tests that touch cluster-level state. Roles, for instance, are
 * owned by the server rather than by a database and use fixed names, so two
 * such tests sharing a server would collide however well their databases are
 * isolated. Everything else should lease a database instead.
 */
export async function withDedicatedCluster<T>(
  { image, migrate }: FixtureHostOptions,
  callback: (connectionString: string) => Promise<T> | T,
  options: { migrated?: boolean } = {},
): Promise<T> {
  const container = await new PostgreSqlContainer(image).start();
  try {
    const connectionString = container.getConnectionUri();
    if (options.migrated !== false) await migrate(connectionString);
    return await callback(connectionString);
  } finally {
    await container.stop();
  }
}
