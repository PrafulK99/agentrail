import {
  withDedicatedCluster,
  withLeasedDatabase,
} from '@agentrail/db-testing';
import { inject } from 'vitest';

import {
  createDatabase,
  migratePending,
  POSTGRES_IMAGE,
  type DatabaseConfig,
  type DatabaseRuntime,
} from '../../src/index.js';
import { createMigrationDatabase } from '../../src/migration-runtime.js';

export interface DatabaseTestFixture {
  connectionString: string;
  runtime: DatabaseRuntime;
  idleClientErrors: readonly Error[];
}

export interface DatabaseTestFixtureOptions {
  migrate?: boolean;
  databaseConfig?: Partial<Omit<DatabaseConfig, 'connectionString'>>;
  /**
   * `'database'` (default) leases a private database on the shared fixture
   * server. `'cluster'` starts a whole server for this callback alone, which
   * only tests mutating cluster-level state -- roles, for instance, which are
   * not owned by a database and use fixed names -- have any reason to ask for.
   */
  isolation?: 'database' | 'cluster';
}

// Applied once per project into the shared template, and again here only for a
// dedicated cluster, which has no template to inherit from.
async function migrateSchema(connectionString: string) {
  const migrationRuntime = createMigrationDatabase(
    connectionString,
    () => undefined,
  );
  try {
    // The same sequential runner the deployment runs, so a fixture never
    // proves a schema the migration task cannot produce.
    await migratePending(migrationRuntime.db);
  } finally {
    await migrationRuntime.close();
  }
}

export async function withDatabaseTestFixture<T>(
  callback: (fixture: DatabaseTestFixture) => Promise<T>,
  options: DatabaseTestFixtureOptions = {},
): Promise<T> {
  const migrated = options.migrate !== false;

  const run = async (connectionString: string) => {
    const idleClientErrors: Error[] = [];
    const runtime = createDatabase(
      {
        connectionString,
        maxConnections: 1,
        connectionTimeoutMs: 1_000,
        idleTimeoutMs: 1_000,
        ...options.databaseConfig,
      },
      (error) => idleClientErrors.push(error),
    );
    try {
      return await callback({ connectionString, runtime, idleClientErrors });
    } finally {
      await runtime.close();
    }
  };

  if (options.isolation === 'cluster') {
    return withDedicatedCluster(
      { image: POSTGRES_IMAGE, migrate: migrateSchema },
      run,
      { migrated },
    );
  }
  return withLeasedDatabase(inject('fixtureHostUrl'), run, { migrated });
}
