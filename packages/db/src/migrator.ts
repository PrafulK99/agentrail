import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Kysely } from 'kysely';
import { FileMigrationProvider, Migrator } from 'kysely/migration';

import type { Database } from './database.js';

// Resolved from this module, so the compiled migration image discovers
// `migration-dist/migrations` the same way the source tree discovers
// `agentrail/packages/db/migrations`.
const defaultMigrationFolder = fileURLToPath(
  new URL('../migrations', import.meta.url),
);

export function createMigrator(
  db: Kysely<Database>,
  // Only tests pass this: runner behavior that must not be proven by adding
  // files to the immutable `migrations/` directory uses a temporary folder.
  migrationFolder: string = defaultMigrationFolder,
): Migrator {
  return new Migrator({
    db,
    provider: new FileMigrationProvider({
      fs,
      path,
      migrationFolder,
    }),
  });
}
