import { createDatabase, migratePending, POSTGRES_IMAGE } from '@agentrail/db';
import { startFixtureHost } from '@agentrail/db-testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    /** Admin connection string of the shared fixture server. */
    fixtureHostUrl: string;
  }
}

// Vitest gives each worker its own module registry -- each file, where
// isolated -- so a module-scoped container would start one server per worker
// or per file. This runs once for the whole project instead: migrations are
// applied a single time, into the template every leased database is then
// cloned from.
export default async function setup(project: TestProject) {
  // The fast tier excludes every integration test, so the shared server would
  // be started and migrated for a run that never leases a database -- and
  // would make `test:unit` require Docker, which it is specifically meant not
  // to. `test:unit` sets this; nothing else does.
  if (
    (process.env.AGENTRAIL_FIXTURE_HOST ?? process.env.ARGUS_FIXTURE_HOST) ===
    'off'
  )
    return;
  const host = await startFixtureHost({
    image: POSTGRES_IMAGE,
    migrate: async (connectionString) => {
      const runtime = createDatabase(
        {
          connectionString,
          maxConnections: 1,
          connectionTimeoutMs: 1_000,
          idleTimeoutMs: 1_000,
        },
        () => undefined,
      );
      try {
        // The same sequential runner the deployment runs.
        await migratePending(runtime.db);
      } finally {
        await runtime.close();
      }
    },
  });
  project.provide('fixtureHostUrl', host.adminConnectionString);
  return async () => {
    await host.stop();
  };
}
