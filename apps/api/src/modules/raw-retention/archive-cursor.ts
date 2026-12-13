import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
import type { WorkspaceScope } from '../../ports/raw-event-store.js';
/**
 * Where a keyset over calls stands: the last call's `received_at` as
 * PostgreSQL wrote it, to the microsecond, and its id. A JavaScript `Date`
 * holds milliseconds, so a position held as one would read the call it
 * stands on a second time.
 */
export interface CallPosition {
  readonly receivedAt: string;
  readonly callId: string;
}

/** How far the export has read this workspace's calls; null before its first day. */
export async function findExportCursor(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<CallPosition | null> {
  return databaseHooks(executor)?.findExportCursor(executor, scope) ?? null;
}
