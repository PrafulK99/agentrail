import type { DatabaseExecutor } from '@agentrail/db';

// Operator work from the admin panel, reached only through the admin stamp
// (agentrail/packages/db/AGENTS.md). A project is named by its own server-minted id,
// and the write that follows takes both scope predicates from the locked row.

/** Locks a live project by its id, for an operator's change. */
export function lockLiveFeedbackProjectById(
  executor: DatabaseExecutor,
  projectId: string,
) {
  return executor
    .selectFrom('feedback_projects')
    .select([
      'id',
      'org_id',
      'workspace_id',
      'suspended_at',
      'reports_per_hour',
      'reports_per_day',
    ])
    .where('id', '=', projectId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

export async function setFeedbackProjectSuspension(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    projectId: string;
    suspendedAt: Date | null;
    now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('feedback_projects')
    .set({ suspended_at: input.suspendedAt, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .where('deleted_at', 'is', null)
    .execute();
}

export async function setFeedbackProjectLimits(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    projectId: string;
    perHour: number | null;
    perDay: number | null;
    now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('feedback_projects')
    .set({
      reports_per_hour: input.perHour,
      reports_per_day: input.perDay,
      updated_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .where('deleted_at', 'is', null)
    .execute();
}

/**
 * Locks the record of who holds a slug, live, deleted or renamed from, for an
 * operator's move. The slug is the key across every tenant, so one
 * row answers it.
 */
export function lockFeedbackSlugHolder(
  executor: DatabaseExecutor,
  slug: string,
) {
  return executor
    .selectFrom('feedback_slugs')
    .select(['org_id', 'workspace_id', 'project_id'])
    .where('slug', '=', slug)
    .forUpdate()
    .executeTakeFirst();
}

/** Locks a project by its id, deleted or not, for a slug move. */
export function lockFeedbackProjectForSlug(
  executor: DatabaseExecutor,
  projectId: string,
) {
  return executor
    .selectFrom('feedback_projects')
    .select(['id', 'org_id', 'workspace_id', 'slug', 'deleted_at'])
    .where('id', '=', projectId)
    .forUpdate()
    .executeTakeFirst();
}

export async function setFeedbackProjectSlug(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    projectId: string;
    slug: string;
    now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('feedback_projects')
    .set({ slug: input.slug, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .execute();
}

/** Records a held slug as another project's: the one it was moved to. */
export async function moveFeedbackSlug(
  executor: DatabaseExecutor,
  input: {
    slug: string;
    from: { orgId: string; workspaceId: string; projectId: string };
    to: { orgId: string; workspaceId: string; projectId: string };
  },
): Promise<void> {
  await executor
    .updateTable('feedback_slugs')
    .set({
      org_id: input.to.orgId,
      workspace_id: input.to.workspaceId,
      project_id: input.to.projectId,
    })
    .where('slug', '=', input.slug)
    .where('org_id', '=', input.from.orgId)
    .where('workspace_id', '=', input.from.workspaceId)
    .where('project_id', '=', input.from.projectId)
    .execute();
}
