import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
export async function recordRunsLaunched(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly runIds: readonly string[] },
): Promise<void> {
  return databaseHooks(executor)?.recordRunsLaunched(executor, input);
}
export async function reconcileRunLedger(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly runIds: readonly string[] },
): Promise<void> {
  return databaseHooks(executor)?.reconcileRunLedger(executor, input);
}
