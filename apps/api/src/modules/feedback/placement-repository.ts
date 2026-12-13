import { sql, type DatabaseExecutor } from '@agentrail/db';

interface ProjectScope {
  orgId: string;
  workspaceId: string;
  projectId: string;
}

/**
 * A project's live placements, oldest first, each with the hosted-page views
 * its label brought and the first live report that named it, both since it
 * was named. A project has at most a few dozen, so all are read.
 */
export function listLivePlacements(
  executor: DatabaseExecutor,
  scope: ProjectScope,
) {
  return executor
    .selectFrom('feedback_placements')
    .select((expression) => [
      'feedback_placements.id',
      'feedback_placements.label',
      'feedback_placements.created_at',
      expression
        .selectFrom('feedback_page_views')
        .select(sql<string | null>`sum(views)`.as('views'))
        .whereRef(
          'feedback_page_views.org_id',
          '=',
          'feedback_placements.org_id',
        )
        .whereRef(
          'feedback_page_views.workspace_id',
          '=',
          'feedback_placements.workspace_id',
        )
        .whereRef(
          'feedback_page_views.project_id',
          '=',
          'feedback_placements.project_id',
        )
        .whereRef(
          'feedback_page_views.placement_id',
          '=',
          'feedback_placements.id',
        )
        .as('page_views'),
      expression
        .selectFrom('feedback_reports')
        .select(sql<Date | null>`min(feedback_reports.created_at)`.as('first'))
        .whereRef('feedback_reports.org_id', '=', 'feedback_placements.org_id')
        .whereRef(
          'feedback_reports.workspace_id',
          '=',
          'feedback_placements.workspace_id',
        )
        .whereRef(
          'feedback_reports.project_id',
          '=',
          'feedback_placements.project_id',
        )
        .whereRef('feedback_reports.invite', '=', 'feedback_placements.label')
        .where('feedback_reports.deleted_at', 'is', null)
        // A test proves the address, not that an invitation brought an
        // agent.
        .where('feedback_reports.is_test', '=', false)
        .whereRef(
          'feedback_reports.created_at',
          '>=',
          'feedback_placements.created_at',
        )
        .as('first_report_at'),
    ])
    .where('feedback_placements.org_id', '=', scope.orgId)
    .where('feedback_placements.workspace_id', '=', scope.workspaceId)
    .where('feedback_placements.project_id', '=', scope.projectId)
    .where('feedback_placements.deleted_at', 'is', null)
    .orderBy('feedback_placements.created_at', 'asc')
    .orderBy('feedback_placements.id', 'asc')
    .execute();
}

/**
 * Names a placement, unless a live one already has the label. Run under the
 * project's lock, so the count it is checked against cannot move.
 */
export function insertPlacement(
  executor: DatabaseExecutor,
  input: ProjectScope & { label: string; createdBy: string; now: Date },
) {
  return executor
    .insertInto('feedback_placements')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      label: input.label,
      created_by: input.createdBy,
      created_at: input.now,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'project_id', 'label'])
        .where('deleted_at', 'is', null)
        .doNothing(),
    )
    .returning(['id', 'label', 'created_at'])
    .executeTakeFirst();
}

export async function countLivePlacements(
  executor: DatabaseExecutor,
  scope: ProjectScope,
): Promise<number> {
  const row = await executor
    .selectFrom('feedback_placements')
    .select(sql<string>`count(*)`.as('count'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('project_id', '=', scope.projectId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

export function softDeletePlacement(
  executor: DatabaseExecutor,
  input: ProjectScope & {
    placementId: string;
    fields: { deleted_at: Date; deleted_by: string; updated_at: Date };
  },
) {
  return executor
    .updateTable('feedback_placements')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('id', '=', input.placementId)
    .where('deleted_at', 'is', null)
    .returning(['id', 'label'])
    .executeTakeFirst();
}

/**
 * Counts one hosted-page view for the live placement its label names, kept
 * against that placement; a label nobody named is not counted, so a
 * stranger's links add no rows.
 */
export async function recordPlacementView(
  executor: DatabaseExecutor,
  input: ProjectScope & { label: string; day: string },
): Promise<void> {
  await sql`
    insert into feedback_page_views
      (org_id, workspace_id, project_id, placement_id, day, views)
    select org_id, workspace_id, project_id, id, ${input.day}::date, 1
    from feedback_placements
    where org_id = ${input.orgId}
      and workspace_id = ${input.workspaceId}
      and project_id = ${input.projectId}
      and label = ${input.label}
      and deleted_at is null
    on conflict (org_id, workspace_id, project_id, placement_id, day)
      do update set views = feedback_page_views.views + 1
  `.execute(executor);
}
