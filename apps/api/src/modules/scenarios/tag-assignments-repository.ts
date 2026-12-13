import type { DatabaseExecutor } from '@agentrail/db';

/**
 * What this module offers a sibling that is deleting a tag.
 *
 * The only way another module changes `scenario_tags`. It takes the caller's
 * executor, so the removal joins the caller's transaction, and it imports no
 * other module, so `tags` calls here and nothing here calls back.
 *
 * The scenarios themselves are left alone. An assignment carries no history
 * of its own, so removing it is the whole change.
 */
export async function removeTagFromScenarios(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; tagId: string },
): Promise<void> {
  await executor
    .deleteFrom('scenario_tags')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('tag_id', '=', input.tagId)
    .execute();
}
