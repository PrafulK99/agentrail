import { createDatabase, type DatabaseRuntime } from '@agentrail/db';
import { withLeasedDatabase } from '@agentrail/db-testing';
import { inject } from 'vitest';

export interface ApiDatabaseTestFixture {
  connectionString: string;
  runtime: DatabaseRuntime;
}

export interface ApiDatabaseTestFixtureOptions {
  migrate?: boolean;
  maxConnections?: number;
}

// Leases a private database on the server started once per project by
// `global-setup.ts`, cloned from a template the migrations already ran against.
// Every callback still sees a schema nothing else can observe; what it no
// longer pays for is a container start and a migration replay of its own.
export async function withApiDatabaseTestFixture<T>(
  callback: (fixture: ApiDatabaseTestFixture) => Promise<T>,
  options: ApiDatabaseTestFixtureOptions = {},
): Promise<T> {
  return withLeasedDatabase(
    inject('fixtureHostUrl'),
    async (connectionString) => {
      const runtime = createDatabase(
        {
          connectionString,
          maxConnections: options.maxConnections ?? 1,
          connectionTimeoutMs: 1_000,
          idleTimeoutMs: 1_000,
        },
        () => undefined,
      );
      try {
        return await callback({ connectionString, runtime });
      } finally {
        await runtime.close();
      }
    },
    { migrated: options.migrate !== false },
  );
}
