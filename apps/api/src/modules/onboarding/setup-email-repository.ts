import type { DatabaseExecutor } from '@agentrail/db';

/** The workspace's name, while it is undeleted in an active organization. */
export function findLiveWorkspaceName(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
): Promise<{ name: string } | undefined> {
  return executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select('workspaces.name')
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
}
