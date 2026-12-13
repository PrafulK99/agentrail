import type { DatabaseExecutor } from '@agentrail/db';
import type { WorkspaceScope } from '../../ports/raw-event-store.js';
import { databaseHooks } from '../../ports/database-hooks.js';

/** Before this instant the settled reader owns the journey. PostgreSQL owns all rows in Core. */
export async function settledReadCutoff(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<Date | null> {
  return databaseHooks(executor)?.settledReadCutoff(executor, scope) ?? null;
}
