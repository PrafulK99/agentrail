import type { FeedbackProjectSurface } from '@agentrail/contracts';
import {
  sql,
  type Database,
  type DatabaseExecutor,
  type ExpressionBuilder,
  type FeedbackProjectStatus,
  type FeedbackProjects,
  type Selectable,
} from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import { containsPattern } from '../../domain/like-pattern.js';
import type { PageWindow } from '../../domain/page-number.js';

export type FeedbackProjectRow = Selectable<FeedbackProjects> & {
  /** Whether the project has any report, deleted ones included. */
  has_reports: boolean;
  /** Reports refused at its limits since `refusedSince`; PostgreSQL sums as text. */
  refused_recently: string | null;
  /** The start of the latest hour a report was refused in, ever. */
  latest_refusal_hour: Date | null;
};

interface ProjectScope {
  orgId: string;
  workspaceId: string;
  projectId: string;
}

export interface FeedbackProjectWriteFields {
  slug?: string;
  name?: string;
  invitation?: string | null;
  signedOnly?: boolean;
  surfaces?: FeedbackProjectSurface[];
}

function columnValues(fields: FeedbackProjectWriteFields) {
  const { slug, name, invitation, signedOnly, surfaces } = fields;
  return {
    ...(slug === undefined ? {} : { slug }),
    ...(name === undefined ? {} : { name }),
    ...(invitation === undefined ? {} : { invitation }),
    ...(signedOnly === undefined ? {} : { signed_only: signedOnly }),
    ...(surfaces === undefined ? {} : { surfaces }),
  };
}

/** The project's hourly refusal counts. */
function refusalsOf(
  expression: ExpressionBuilder<Database, 'feedback_projects'>,
) {
  return expression
    .selectFrom('feedback_refusals')
    .whereRef('feedback_refusals.org_id', '=', 'feedback_projects.org_id')
    .whereRef(
      'feedback_refusals.workspace_id',
      '=',
      'feedback_projects.workspace_id',
    )
    .whereRef('feedback_refusals.project_id', '=', 'feedback_projects.id');
}

function selectProjects(executor: DatabaseExecutor, refusedSince: Date) {
  return executor
    .selectFrom('feedback_projects')
    .selectAll('feedback_projects')
    .select(
      sql<FeedbackProjectSurface[]>`feedback_projects.surfaces::text[]`.as(
        'surfaces',
      ),
    )
    .select((expression) => [
      refusalsOf(expression)
        .select(sql<string | null>`sum(refused)`.as('refused'))
        .where('feedback_refusals.window_start', '>=', refusedSince)
        .as('refused_recently'),
      refusalsOf(expression)
        .select(sql<Date | null>`max(window_start)`.as('latest'))
        .as('latest_refusal_hour'),
    ])
    .select((expression) =>
      expression
        .exists(
          expression
            .selectFrom('feedback_reports')
            .select('feedback_reports.id')
            .whereRef(
              'feedback_reports.org_id',
              '=',
              'feedback_projects.org_id',
            )
            .whereRef(
              'feedback_reports.workspace_id',
              '=',
              'feedback_projects.workspace_id',
            )
            .whereRef(
              'feedback_reports.project_id',
              '=',
              'feedback_projects.id',
            ),
        )
        // PostgreSQL answers `exists` with a boolean.
        .$castTo<boolean>()
        .as('has_reports'),
    );
}

/** What the Feedback table narrows its projects to. */
export interface FeedbackProjectFilters {
  /** Text the project's name contains, in any case. */
  readonly q?: string;
  readonly surface?: FeedbackProjectSurface;
  /** Suspended by Agentrail, or not suspended and in this status. */
  readonly status?: 'accepting' | 'paused' | 'suspended';
}

interface ProjectListScope {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly filters: FeedbackProjectFilters;
}

/**
 * The workspace's live projects the filters match. A numbered page reads its
 * rows and its count from here, so the two always apply the same filters.
 */
function matchingProjects(input: ProjectListScope) {
  return (expression: ExpressionBuilder<Database, 'feedback_projects'>) => {
    const conditions = [
      expression('feedback_projects.org_id', '=', input.orgId),
      expression('feedback_projects.workspace_id', '=', input.workspaceId),
      expression('feedback_projects.deleted_at', 'is', null),
    ];
    const { q, status, surface } = input.filters;
    if (q !== undefined) {
      conditions.push(
        expression('feedback_projects.name', 'ilike', containsPattern(q)),
      );
    }
    if (surface !== undefined) {
      conditions.push(
        expression(
          'feedback_projects.surfaces',
          '@>',
          sql<FeedbackProjectSurface[]>`array[${surface}::feedback_surface]`,
        ),
      );
    }
    if (status === 'suspended') {
      conditions.push(
        expression('feedback_projects.suspended_at', 'is not', null),
      );
    } else if (status !== undefined) {
      conditions.push(
        expression('feedback_projects.suspended_at', 'is', null),
        expression('feedback_projects.status', '=', status),
      );
    }
    return expression.and(conditions);
  };
}

/** One numbered page of the Feedback table, oldest project first. */
export function listFeedbackProjectsByPage(
  executor: DatabaseExecutor,
  input: ProjectListScope & PageWindow & { refusedSince: Date },
): Promise<FeedbackProjectRow[]> {
  return selectProjects(executor, input.refusedSince)
    .where(matchingProjects(input))
    .orderBy('feedback_projects.created_at', 'asc')
    .orderBy('feedback_projects.id', 'asc')
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many live projects the filters match, across every page. */
export async function countFeedbackProjects(
  executor: DatabaseExecutor,
  input: ProjectListScope,
) {
  const { total } = await executor
    .selectFrom('feedback_projects')
    .where(matchingProjects(input))
    .select((expression) => expression.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * The workspace's live projects, oldest first, one keyset page: what agents
 * read through `feedback_list_projects`.
 */
export function listFeedbackProjectsPage(
  executor: DatabaseExecutor,
  input: ProjectListScope & {
    cursor?: TimestampIdCursor;
    limit: number;
    refusedSince: Date;
  },
): Promise<FeedbackProjectRow[]> {
  let query = selectProjects(executor, input.refusedSince).where(
    matchingProjects(input),
  );
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('feedback_projects.created_at', '>', cursor.createdAt),
        expression.and([
          expression('feedback_projects.created_at', '=', cursor.createdAt),
          expression('feedback_projects.id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('feedback_projects.created_at', 'asc')
    .orderBy('feedback_projects.id', 'asc')
    .limit(input.limit)
    .execute();
}

export function findLiveFeedbackProject(
  executor: DatabaseExecutor,
  scope: ProjectScope & { refusedSince: Date },
): Promise<FeedbackProjectRow | undefined> {
  return selectProjects(executor, scope.refusedSince)
    .where('feedback_projects.org_id', '=', scope.orgId)
    .where('feedback_projects.workspace_id', '=', scope.workspaceId)
    .where('feedback_projects.id', '=', scope.projectId)
    .where('feedback_projects.deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * Locks the project for a change to its slug, so a report cannot arrive
 * between the check that it has none and the change.
 */
export function lockLiveFeedbackProject(
  executor: DatabaseExecutor,
  scope: ProjectScope,
) {
  return executor
    .selectFrom('feedback_projects')
    .select(['id', 'slug'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', scope.projectId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
}

export async function feedbackProjectHasReports(
  executor: DatabaseExecutor,
  scope: ProjectScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('feedback_reports')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('project_id', '=', scope.projectId)
    .limit(1)
    .executeTakeFirst();
  return row !== undefined;
}

export function insertFeedbackProject(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    fields: FeedbackProjectWriteFields & { slug: string; name: string };
    createdBy: string;
    now: Date;
  },
) {
  return executor
    .insertInto('feedback_projects')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      ...columnValues(input.fields),
      // Required on insert; columnValues types every field as optional
      // because the same builder serves partial edits.
      slug: input.fields.slug,
      name: input.fields.name,
      status: 'accepting',
      status_changed_at: input.now,
      status_changed_by: input.createdBy,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
      deleted_at: null,
      deleted_by: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

/**
 * Records a slug the project now holds. The slug is the key, so one any
 * project has ever held fails here and stays taken.
 */
export async function insertFeedbackSlug(
  executor: DatabaseExecutor,
  input: ProjectScope & { slug: string; now: Date },
): Promise<void> {
  await executor
    .insertInto('feedback_slugs')
    .values({
      slug: input.slug,
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      created_at: input.now,
    })
    .execute();
}

export function updateLiveFeedbackProject(
  executor: DatabaseExecutor,
  input: ProjectScope & { fields: FeedbackProjectWriteFields; now: Date },
) {
  return executor
    .updateTable('feedback_projects')
    .set({ ...columnValues(input.fields), updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .where('deleted_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}

/** Moves a live project out of `from` and nothing else (pause or resume). */
export function changeFeedbackProjectStatus(
  executor: DatabaseExecutor,
  input: ProjectScope & {
    from: FeedbackProjectStatus;
    fields: {
      status: FeedbackProjectStatus;
      status_changed_at: Date;
      status_changed_by: string | null;
      updated_at: Date;
    };
  },
) {
  return executor
    .updateTable('feedback_projects')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .where('status', '=', input.from)
    .where('deleted_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
}

export function softDeleteFeedbackProject(
  executor: DatabaseExecutor,
  input: ProjectScope & {
    fields: { deleted_at: Date; deleted_by: string; updated_at: Date };
  },
) {
  return executor
    .updateTable('feedback_projects')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.projectId)
    .where('deleted_at', 'is', null)
    .returning(['id', 'slug'])
    .executeTakeFirst();
}

/**
 * Whether the workspace finished Setup: feedback is part of the product,
 * which stays closed until then.
 */
export async function isSetupDone(
  executor: DatabaseExecutor,
  scope: { orgId: string; workspaceId: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('onboarding')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('step', '=', 'done')
    .executeTakeFirst();
  return row !== undefined;
}
