import type {
  DatabaseExecutor,
  FeedbackCategory,
  FeedbackOutcome,
  FeedbackProvenance,
  FeedbackRedactionKind,
  FeedbackRoute,
  FeedbackSurface,
} from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';

/** A report's project, with both scope predicates taken from the project row. */
export interface ReportScope {
  orgId: string;
  workspaceId: string;
  projectId: string;
}

/**
 * A project's live reports, newest first, each with the kinds of credential
 * replaced in it. The kinds are aggregated as text: node-postgres returns an
 * array of a custom enum as a string.
 */
export function listFeedbackReportsPage(
  executor: DatabaseExecutor,
  input: ReportScope & { cursor?: TimestampIdCursor; limit: number },
) {
  let query = executor
    .selectFrom('feedback_reports')
    .select([
      'feedback_reports.id',
      'feedback_reports.created_at',
      'feedback_reports.observation',
      'feedback_reports.goal',
      'feedback_reports.outcome',
      'feedback_reports.category',
      'feedback_reports.reference',
      'feedback_reports.surface',
      'feedback_reports.product_version',
      'feedback_reports.request_reference',
      'feedback_reports.agent',
      'feedback_reports.invite',
      'feedback_reports.route',
      'feedback_reports.provenance',
      'feedback_reports.repeat_count',
      'feedback_reports.metadata',
      'feedback_reports.is_test',
      sql<string[]>`coalesce((
        select array_agg(redaction.kind::text order by redaction.kind)
        from feedback_report_redactions redaction
        where redaction.org_id = feedback_reports.org_id
          and redaction.workspace_id = feedback_reports.workspace_id
          and redaction.report_id = feedback_reports.id
      ), '{}')`.as('redactions'),
    ])
    .where('feedback_reports.org_id', '=', input.orgId)
    .where('feedback_reports.workspace_id', '=', input.workspaceId)
    .where('feedback_reports.project_id', '=', input.projectId)
    .where('feedback_reports.deleted_at', 'is', null);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('feedback_reports.created_at', '<', cursor.createdAt),
        expression.and([
          expression('feedback_reports.created_at', '=', cursor.createdAt),
          expression('feedback_reports.id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('feedback_reports.created_at', 'desc')
    .orderBy('feedback_reports.id', 'desc')
    .limit(input.limit)
    .execute();
}

/**
 * Locks the project for one report and reads, at that moment, whether it and
 * its workspace and organization are still open. Every report to a project
 * takes this lock first, so its limits are counted one report at a time, and
 * a project paused or closed while a report waited is seen as it is now.
 * `no key update` leaves the key-share lock a report's foreign key takes free.
 */
export function lockFeedbackProjectForReport(
  executor: DatabaseExecutor,
  scope: ReportScope,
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
      'feedback_projects.status as status',
      'feedback_projects.suspended_at as suspendedAt',
      'feedback_projects.signed_only as signedOnly',
      'feedback_projects.reports_per_hour as reportsPerHour',
      'feedback_projects.reports_per_day as reportsPerDay',
      'feedback_projects.deleted_at as projectDeletedAt',
      'workspaces.deleted_at as workspaceDeletedAt',
      'organizations.status as organizationStatus',
    ])
    .where('feedback_projects.org_id', '=', scope.orgId)
    .where('feedback_projects.workspace_id', '=', scope.workspaceId)
    .where('feedback_projects.id', '=', scope.projectId)
    .forNoKeyUpdate('feedback_projects')
    .executeTakeFirstOrThrow();
}

/**
 * The project's reports in the last hour and day, deleted ones included:
 * they arrived all the same. The oldest of each lets the service say when a
 * refused sender can try again.
 */
export async function countRecentFeedbackReports(
  executor: DatabaseExecutor,
  input: ReportScope & { hourAgo: Date; dayAgo: Date },
) {
  const row = await executor
    .selectFrom('feedback_reports')
    .select([
      sql<string>`count(*) filter (where created_at > ${input.hourAgo})`.as(
        'hourCount',
      ),
      sql<Date | null>`min(created_at) filter (where created_at > ${input.hourAgo})`.as(
        'hourOldest',
      ),
      sql<string>`count(*)`.as('dayCount'),
      sql<Date | null>`min(created_at)`.as('dayOldest'),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('created_at', '>', input.dayAgo)
    .executeTakeFirstOrThrow();
  return {
    hourCount: Number(row.hourCount),
    hourOldest: row.hourOldest,
    dayCount: Number(row.dayCount),
    dayOldest: row.dayOldest,
  };
}

/**
 * The first report with this observation since `since`, deleted ones
 * included. A test and a real report never repeat each other: a test merged
 * into a real report would vanish, and a real one into a test would leave
 * every count.
 */
export function findFeedbackReportRepeat(
  executor: DatabaseExecutor,
  input: ReportScope & {
    observationSha256: Buffer;
    since: Date;
    isTest: boolean;
  },
) {
  return executor
    .selectFrom('feedback_reports')
    .select(['id', 'created_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('observation_sha256', '=', input.observationSha256)
    .where('is_test', '=', input.isTest)
    .where('created_at', '>', input.since)
    .orderBy('created_at', 'asc')
    .limit(1)
    .executeTakeFirst();
}

export async function countFeedbackReportRepeat(
  executor: DatabaseExecutor,
  input: ReportScope & { reportId: string },
): Promise<void> {
  await executor
    .updateTable('feedback_reports')
    .set((expression) => ({
      repeat_count: expression('repeat_count', '+', 1),
    }))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('project_id', '=', input.projectId)
    .where('id', '=', input.reportId)
    .execute();
}

export interface FeedbackReportFields {
  observation: string;
  observationSha256: Buffer;
  goal: string | null;
  outcome: FeedbackOutcome | null;
  category: FeedbackCategory | null;
  reference: string | null;
  surface: FeedbackSurface | null;
  productVersion: string | null;
  requestReference: string | null;
  agent: string | null;
  invite: string | null;
  route: FeedbackRoute;
  provenance: FeedbackProvenance;
  /** Context a signed report carried; null on any other. */
  metadata: Readonly<Record<string, string | number | boolean | null>> | null;
  /** The sender marked it as a test. */
  isTest: boolean;
}

export function insertFeedbackReport(
  executor: DatabaseExecutor,
  input: ReportScope & { fields: FeedbackReportFields; now: Date },
) {
  const { fields } = input;
  return executor
    .insertInto('feedback_reports')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      observation: fields.observation,
      observation_sha256: fields.observationSha256,
      goal: fields.goal,
      outcome: fields.outcome,
      category: fields.category,
      reference: fields.reference,
      surface: fields.surface,
      product_version: fields.productVersion,
      request_reference: fields.requestReference,
      agent: fields.agent,
      invite: fields.invite,
      route: fields.route,
      provenance: fields.provenance,
      metadata:
        fields.metadata === null ? null : JSON.stringify(fields.metadata),
      is_test: fields.isTest,
      repeat_count: 0,
      created_at: input.now,
      deleted_at: null,
      deleted_by: null,
    })
    .returning(['id', 'created_at'])
    .executeTakeFirstOrThrow();
}

export async function insertFeedbackReportRedactions(
  executor: DatabaseExecutor,
  input: ReportScope & {
    reportId: string;
    kinds: readonly FeedbackRedactionKind[];
  },
): Promise<void> {
  if (input.kinds.length === 0) return;
  await executor
    .insertInto('feedback_report_redactions')
    .values(
      input.kinds.map((kind) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        report_id: input.reportId,
        kind,
      })),
    )
    .execute();
}

/** Counts one report the project's limit refused, in its hour. */
export async function recordFeedbackRefusal(
  executor: DatabaseExecutor,
  input: ReportScope & { windowStart: Date },
): Promise<void> {
  await executor
    .insertInto('feedback_refusals')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      project_id: input.projectId,
      window_start: input.windowStart,
      refused: 1,
    })
    .onConflict((conflict) =>
      conflict
        .columns(['org_id', 'workspace_id', 'project_id', 'window_start'])
        .doUpdateSet((expression) => ({
          refused: expression('feedback_refusals.refused', '+', 1),
        })),
    )
    .execute();
}
