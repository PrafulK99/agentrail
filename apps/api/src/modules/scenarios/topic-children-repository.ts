import type { DatabaseExecutor } from '@agentrail/db';

/**
 * What this module offers a sibling that is deleting a topic.
 *
 * The only scenario operations another module may call. Each takes the
 * caller's executor, so the work joins the caller's transaction, and this
 * file imports no other module, so `topics` calls here and nothing here
 * calls back.
 */

export function countScenariosForTopic(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; topicId: string },
): Promise<number> {
  return executor
    .selectFrom('scenarios')
    .select(({ fn }) => fn.countAll<string>().as('count'))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('topic_id', '=', input.topicId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow()
    .then((row) => Number(row.count));
}

/** Changes only the topic; the asks, tags and agents are left. */
export function reassignScenariosToTopic(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    fromTopicId: string;
    toTopicId: string;
    now: Date;
  },
): Promise<number> {
  return executor
    .updateTable('scenarios')
    .set({ topic_id: input.toTopicId, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('topic_id', '=', input.fromTopicId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
    .then((result) => Number(result.numUpdatedRows));
}

/**
 * Removes the topic's scenarios: each is soft-deleted and kept with its
 * versions, and its tag and agent-model links go, because they carry no
 * history of their own. Returns the ids it removed, so the caller can record
 * a deletion for each.
 */
export async function removeScenariosForTopic(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    topicId: string;
    /** From `buildSoftDelete`, supplied by the service. */
    fields: { deleted_at: Date; deleted_by: string; updated_at: Date };
  },
): Promise<readonly string[]> {
  const doomed = executor
    .selectFrom('scenarios')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('topic_id', '=', input.topicId)
    .where('deleted_at', 'is', null);

  await executor
    .deleteFrom('scenario_tags')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('scenario_id', 'in', doomed)
    .execute();
  await executor
    .deleteFrom('scenario_agent_models')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('scenario_id', 'in', doomed)
    .execute();

  const removed = await executor
    .updateTable('scenarios')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('topic_id', '=', input.topicId)
    .where('deleted_at', 'is', null)
    .returning('id')
    .execute();
  return removed.map((row) => row.id);
}
