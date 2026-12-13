import type { DatabaseExecutor } from '@agentrail/db';

/**
 * An operator pausing a workspace's prompt schedule names the workspace by
 * its own id, through the admin stamp only; the write takes both predicates
 * from the locked row.
 */

/**
 * The live workspace and its pause, locked until the transaction ends, its
 * organization first. The schedule and every person's write lock the
 * organization and then the workspace; the pause's audit fact needs a lock on
 * the organization too, for its foreign key. Taken the other way round, a
 * pause holding the workspace and a write holding the organization could wait
 * on each other until PostgreSQL cancelled one. The organization's key-share
 * lock is the one that foreign key takes anyway, so it waits only for a
 * person's exclusive organization lock.
 *
 * The workspace row is held for an update of its pause, which is not a key:
 * that lock still makes a schedule tick (which shares the row) wait for the
 * pause, and never holds up an insert naming the workspace, as `for update`
 * did.
 */
export async function lockLiveWorkspaceSchedule(
  executor: DatabaseExecutor,
  workspaceId: string,
) {
  const owner = await executor
    .selectFrom('workspaces')
    .select('org_id')
    .where('id', '=', workspaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!owner) return undefined;
  await executor
    .selectFrom('organizations')
    .select('id')
    .where('id', '=', owner.org_id)
    .forKeyShare()
    .execute();
  // Read again under the lock: it may have been deleted meanwhile.
  return executor
    .selectFrom('workspaces')
    .select(['id', 'org_id', 'simulation_schedule_paused_at'])
    .where('org_id', '=', owner.org_id)
    .where('id', '=', workspaceId)
    .where('deleted_at', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirst();
}

export async function setWorkspaceSchedulePause(
  executor: DatabaseExecutor,
  input: {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly pausedAt: Date | null;
  },
): Promise<void> {
  await executor
    .updateTable('workspaces')
    .set({ simulation_schedule_paused_at: input.pausedAt })
    .where('org_id', '=', input.orgId)
    .where('id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .execute();
}
