import type { DatabaseExecutor } from '@agentrail/db';

/**
 * The one read in this feature with no tenant (agentrail/packages/db/AGENTS.md): a
 * project by its slug, which is unique across every tenant. It runs for the
 * public routes, where no credential names a tenant. It returns the facts the
 * service decides on: whether the project, its workspace and its
 * organization are still live. Every write that follows takes `org_id` and
 * `workspace_id` from this row, never from the request.
 */
export function findFeedbackProjectBySlug(
  executor: DatabaseExecutor,
  slug: string,
) {
  return executor
    .selectFrom('feedback_projects')
    .innerJoin('workspaces', (join) =>
      join
        .onRef('workspaces.id', '=', 'feedback_projects.workspace_id')
        .onRef('workspaces.org_id', '=', 'feedback_projects.org_id'),
    )
    .innerJoin('organizations', 'organizations.id', 'feedback_projects.org_id')
    .select([
      'feedback_projects.id as projectId',
      'feedback_projects.org_id as orgId',
      'feedback_projects.workspace_id as workspaceId',
      'feedback_projects.slug as slug',
      'feedback_projects.name as name',
      'feedback_projects.invitation as invitation',
      'feedback_projects.status as status',
      'feedback_projects.signed_only as signedOnly',
      'feedback_projects.suspended_at as suspendedAt',
      'feedback_projects.deleted_at as projectDeletedAt',
      'workspaces.deleted_at as workspaceDeletedAt',
      'organizations.status as organizationStatus',
    ])
    .where('feedback_projects.slug', '=', slug)
    .executeTakeFirst();
}

export type FeedbackProjectBySlug = NonNullable<
  Awaited<ReturnType<typeof findFeedbackProjectBySlug>>
>;
