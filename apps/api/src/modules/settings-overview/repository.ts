import { sql, type DatabaseExecutor } from '@agentrail/db';

export function readSettingsCounts(
  executor: DatabaseExecutor,
  { orgId, workspaceId }: { orgId: string; workspaceId: string },
) {
  return executor
    .selectFrom('journey_sources')
    .where('org_id', '=', orgId)
    .where('workspace_id', '=', workspaceId)
    .where('revoked_at', 'is', null)
    .select((expression) => [
      expression.fn
        .countAll<string>()
        .filterWhere('last_seen_at', 'is not', null)
        .as('receiving'),
      expression.fn
        .countAll<string>()
        .filterWhere('last_seen_at', 'is', null)
        .as('awaitingFirstEvent'),
      expression
        .selectFrom('organization_memberships')
        .where('org_id', '=', orgId)
        .where('status', '=', 'active')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .as('activeMembers'),
      expression
        .selectFrom('organization_invitations')
        .where('org_id', '=', orgId)
        .where('status', '=', 'pending')
        .where('expires_at', '>', sql<Date>`now()`)
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .as('pendingInvitations'),
      expression
        .selectFrom('connected_app_authorizations')
        .where('org_id', '=', orgId)
        .where('deleted_at', 'is', null)
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .as('connectedAgents'),
      expression
        .selectFrom('plugins')
        .where('org_id', '=', orgId)
        .where('workspace_id', '=', workspaceId)
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .as('plugins'),
      expression
        .selectFrom('feedback_projects')
        .where('org_id', '=', orgId)
        .where('workspace_id', '=', workspaceId)
        .where('deleted_at', 'is', null)
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .as('feedbackProjects'),
    ])
    .executeTakeFirstOrThrow();
}
