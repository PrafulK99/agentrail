import { startFixtureHost } from '@agentrail/db-testing';
import type { TestProject } from 'vitest/node';

import { migratePending, POSTGRES_IMAGE } from '../../src/index.js';
import { createMigrationDatabase } from '../../src/migration-runtime.js';

declare module 'vitest' {
  interface ProvidedContext {
    /** Admin connection string of the shared fixture server. */
    fixtureHostUrl: string;
  }
}

// Vitest isolates the module registry per test file, so a module-scoped
// container would start one server per file. This runs once for the whole
// project instead: migrations are applied a single time, into the template
// every leased database is then cloned from.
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
    // The same sequential runner the deployment runs, so a fixture never
    // proves a schema the migration task cannot produce.
    migrate: async (connectionString) => {
      const runtime = createMigrationDatabase(
        connectionString,
        () => undefined,
      );
      try {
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
