import { migratePending } from '../migrate-pending.js';
import { createMigrationDatabase } from '../migration-runtime.js';

async function migrate(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  const runtime = createMigrationDatabase(connectionString, (error) =>
    console.error('PostgreSQL idle client error', error),
  );

  try {
    const applied = await migratePending(runtime.db);

    for (const migrationName of applied) {
      console.log(`Applied: ${migrationName}`);
    }

    console.log(
      applied.length === 0
        ? 'Database migrations are up to date'
        : `Applied ${applied.length} pending migration(s)`,
    );
  } finally {
    await runtime.close();
  }
}

migrate().catch((error: unknown) => {
  console.error('Database migration failed', error);
  process.exitCode = 1;
});
