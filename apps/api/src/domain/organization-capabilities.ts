import type { DatabaseExecutor } from '@agentrail/db';
import { databaseHooks } from '../ports/database-hooks.js';

export async function organizationCapabilities(
  db: DatabaseExecutor,
  orgId: string,
): Promise<string[]> {
  return databaseHooks(db)?.capabilities(db, orgId) ?? [];
}
