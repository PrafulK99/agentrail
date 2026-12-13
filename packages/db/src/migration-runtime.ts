import { createDatabase, type DatabaseRuntime } from './database.js';

export function createMigrationDatabase(
  connectionString: string,
  onIdleClientError: (error: Error) => void,
): DatabaseRuntime {
  return createDatabase(
    {
      connectionString,
      maxConnections: 1,
      connectionTimeoutMs: 5_000,
      idleTimeoutMs: 30_000,
    },
    onIdleClientError,
  );
}
