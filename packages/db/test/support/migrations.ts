import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

export interface TemporaryMigration {
  /** Migration name without an extension, including any suffix under test. */
  name: string;
  /** One statement per entry: the driver's extended protocol takes one. */
  up: readonly string[];
  down?: readonly string[];
}

// The generated files live outside the workspace, so `kysely` is imported by
// its resolved absolute URL rather than by bare specifier.
const kyselyUrl = import.meta.resolve('kysely');

function migrationModule(migration: TemporaryMigration): string {
  return `const { sql } = await import(${JSON.stringify(kyselyUrl)});

async function run(db, statements) {
  for (const statement of statements) {
    await sql.raw(statement).execute(db);
  }
}

export async function up(db) {
  await run(db, ${JSON.stringify(migration.up)});
}

export async function down(db) {
  await run(db, ${JSON.stringify(migration.down ?? [])});
}
`;
}

/**
 * A throwaway migration folder for runner behavior that must not be proven by
 * adding files to `agentrail/packages/db/migrations/`, which are immutable once applied.
 */
export async function withTemporaryMigrations<T>(
  migrations: readonly TemporaryMigration[],
  callback: (migrationFolder: string) => Promise<T>,
): Promise<T> {
  const migrationFolder = mkdtempSync(
    path.join(tmpdir(), 'argus-db-migrations-'),
  );
  try {
    for (const migration of migrations) {
      writeFileSync(
        path.join(migrationFolder, `${migration.name}.mjs`),
        migrationModule(migration),
      );
    }
    return await callback(migrationFolder);
  } finally {
    rmSync(migrationFolder, { recursive: true, force: true });
  }
}
