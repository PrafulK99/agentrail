import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
export async function enqueueSubscriptionClose(
  executor: DatabaseExecutor,
  orgId: string,
  now: Date,
): Promise<void> {
  return databaseHooks(executor)?.enqueueSubscriptionClose(
    executor,
    orgId,
    now,
  );
}
