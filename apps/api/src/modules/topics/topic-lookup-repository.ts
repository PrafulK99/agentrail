import type { DatabaseExecutor } from '@agentrail/db';

/**
 * Whether a topic is a live topic of the workspace: the topic a deleted
 * topic's scenarios move to must be one.
 */
export function findLiveTopic(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; topicId: string },
) {
  return executor
    .selectFrom('topics')
    .select(['id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.topicId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}
