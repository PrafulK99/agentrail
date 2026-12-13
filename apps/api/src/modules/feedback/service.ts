import {
  FEEDBACK_REPORT_LIMITS,
  feedbackProjectSchema,
  feedbackReportSchema,
  RESERVED_FEEDBACK_SLUGS,
  type FeedbackPlacement,
  type FeedbackPlacementCreateRequest,
  type FeedbackPlacementParams,
  type FeedbackProject,
  type FeedbackProjectCreateRequest,
  type FeedbackProjectDeletionResponse,
  type FeedbackProjectListResponse,
  type FeedbackProjectPage,
  type FeedbackProjectPageQuery,
  type FeedbackProjectParams,
  type FeedbackProjectStatusRequest,
  type FeedbackProjectUpdateRequest,
  type FeedbackReport,
  type FeedbackReportListResponse,
  type FeedbackSigningSecret,
  type FeedbackSigningSecretCreated,
  type FeedbackSigningSecretParams,
  type PaginationQuery,
  type FeedbackProjectCursorQuery,
} from '@agentrail/contracts';
import { randomBytes } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { readNumberedPage } from '../../domain/page-number.js';
import {
  buildSoftDelete,
  buildStatusChange,
} from '../../domain/lifecycle-fields.js';
import { ApplicationError, recordNotFound } from '../../errors/index.js';
import { feedbackAddresses } from './addresses.js';
import {
  changeFeedbackProjectStatus,
  countFeedbackProjects,
  feedbackProjectHasReports,
  findLiveFeedbackProject,
  insertFeedbackProject,
  insertFeedbackSlug,
  isSetupDone,
  listFeedbackProjectsByPage,
  listFeedbackProjectsPage,
  lockLiveFeedbackProject,
  softDeleteFeedbackProject,
  updateLiveFeedbackProject,
  type FeedbackProjectRow,
  type FeedbackProjectWriteFields,
} from './repository.js';
import { listFeedbackReportsPage } from './report-repository.js';
import {
  insertSigningSecret,
  listLiveSigningSecrets,
  revokeSigningSecret,
} from './secret-repository.js';
import {
  countLivePlacements,
  insertPlacement,
  listLivePlacements,
  softDeletePlacement,
} from './placement-repository.js';

const PROJECT_RESOURCE = 'feedback_project';
const PROJECT_CREATED = 'feedback_project.created';
const PROJECT_UPDATED = 'feedback_project.updated';
const PROJECT_PAUSED = 'feedback_project.paused';
const PROJECT_RESUMED = 'feedback_project.resumed';
const PROJECT_DELETED = 'feedback_project.deleted';
const SECRET_CREATED = 'feedback_project.signing_secret_created';
const SECRET_REVOKED = 'feedback_project.signing_secret_revoked';
const PLACEMENT_ADDED = 'feedback_project.placement_added';
const PLACEMENT_REMOVED = 'feedback_project.placement_removed';
/** More than any project needs, and few enough to read whole. */
const LIVE_PLACEMENTS_PER_PROJECT = 50;
/** A placement with nothing after this long is likely in the wrong place. */
const QUIET_AFTER_MS = 7 * 24 * 3_600_000;
/** Two at a time, so a secret can be replaced without a gap. */
const LIVE_SECRETS_PER_PROJECT = 2;
const HOUR_MS = 3_600_000;
/** How far back a project's refused reports are counted for its page. */
const REFUSALS_WINDOW_MS = 7 * 24 * HOUR_MS;
const SECRET_PREFIX = 'fbsec_';
const CURSOR_NAMESPACE = 'feedback_projects';
const REPORT_CURSOR_NAMESPACE = 'feedback_reports';
const RESERVED: ReadonlySet<string> = new Set(RESERVED_FEEDBACK_SLUGS);

/** A project's addresses are public, so it waits for Setup. */
class FeedbackSetupNotDoneError extends ApplicationError {
  readonly code = 'FEEDBACK_SETUP_NOT_DONE';
  readonly statusCode = 409;

  constructor() {
    super(
      'This workspace has not finished Setup. Finish it, then create a feedback project.',
    );
  }
}

/** Only an Agentrail operator can give a reserved slug. */
class FeedbackSlugReservedError extends ApplicationError {
  readonly code = 'FEEDBACK_SLUG_RESERVED';
  readonly statusCode = 409;

  constructor() {
    super('This address is reserved. Choose a different slug.');
  }
}

/** Agents already hold the addresses of a project with reports. */
class FeedbackSlugFixedError extends ApplicationError {
  readonly code = 'FEEDBACK_SLUG_FIXED';
  readonly statusCode = 409;

  constructor() {
    super(
      'This project has received reports, so its address can no longer change: agents already have it.',
    );
  }
}

class FeedbackPlacementLimitError extends ApplicationError {
  readonly code = 'FEEDBACK_PLACEMENT_LIMIT';
  readonly statusCode = 409;

  constructor() {
    super(
      'This project already has 50 placements. Remove one before naming another.',
    );
  }
}

class FeedbackPlacementExistsError extends ApplicationError {
  readonly code = 'FEEDBACK_PLACEMENT_EXISTS';
  readonly statusCode = 409;

  constructor() {
    super(
      'This project already has a placement with that label. Use it, or choose another label.',
    );
  }
}

class FeedbackSigningSecretLimitError extends ApplicationError {
  readonly code = 'FEEDBACK_SIGNING_SECRET_LIMIT';
  readonly statusCode = 409;

  constructor() {
    super(
      'This project already has two signing secrets. Revoke one before creating another.',
    );
  }
}

/** The last characters of a secret, which is all a listing ever shows. */
function hintOf(secret: string): string {
  return `…${secret.slice(-4)}`;
}

function refuseReserved(slug: string): void {
  if (RESERVED.has(slug)) throw new FeedbackSlugReservedError();
}

/**
 * A key absent leaves the stored value alone; `invitation: null` returns the
 * project to the default invitation. Built key by key so an explicit
 * `undefined` never reaches a column.
 */
function writeFields(
  input: FeedbackProjectCreateRequest | FeedbackProjectUpdateRequest,
): FeedbackProjectWriteFields {
  return {
    ...(input.slug === undefined ? {} : { slug: input.slug }),
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.invitation === undefined ? {} : { invitation: input.invitation }),
    ...(input.surfaces === undefined
      ? {}
      : { surfaces: [...new Set(input.surfaces)] }),
    ...('signedOnly' in input && input.signedOnly !== undefined
      ? { signedOnly: input.signedOnly }
      : {}),
  };
}

export interface FeedbackProjectService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: FeedbackProjectCursorQuery,
  ): Promise<FeedbackProjectListResponse>;
  /** One numbered page of the Feedback table and the filters' total. */
  page(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: FeedbackProjectPageQuery,
  ): Promise<FeedbackProjectPage>;
  get(
    context: OrganizationAccessContext,
    params: FeedbackProjectParams,
  ): Promise<FeedbackProject>;
  create(
    context: OrganizationAdminContext,
    workspaceId: string,
    input: FeedbackProjectCreateRequest,
  ): Promise<FeedbackProject>;
  update(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
    input: FeedbackProjectUpdateRequest,
  ): Promise<FeedbackProject>;
  setStatus(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
    input: FeedbackProjectStatusRequest,
  ): Promise<FeedbackProject>;
  delete(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
  ): Promise<FeedbackProjectDeletionResponse>;
  listSecrets(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
  ): Promise<{ items: FeedbackSigningSecret[] }>;
  /** A new signing secret, the one time it is shown. */
  createSecret(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
  ): Promise<FeedbackSigningSecretCreated>;
  revokeSecret(
    context: OrganizationAdminContext,
    params: FeedbackSigningSecretParams,
  ): Promise<{ revokedSecretId: string }>;
  /** A project's placements and what each brought. */
  listPlacements(
    context: OrganizationAccessContext,
    params: FeedbackProjectParams,
  ): Promise<{ items: FeedbackPlacement[] }>;
  createPlacement(
    context: OrganizationAdminContext,
    params: FeedbackProjectParams,
    input: FeedbackPlacementCreateRequest,
  ): Promise<FeedbackPlacement>;
  removePlacement(
    context: OrganizationAdminContext,
    params: FeedbackPlacementParams,
  ): Promise<{ removedPlacementId: string }>;
  /** A project's reports, newest first, read-only. */
  listReports(
    context: OrganizationAccessContext,
    params: FeedbackProjectParams,
    query: PaginationQuery,
  ): Promise<FeedbackReportListResponse>;
}

function report(
  row: Awaited<ReturnType<typeof listFeedbackReportsPage>>[number],
): FeedbackReport {
  return feedbackReportSchema.parse({
    id: row.id,
    receivedAt: row.created_at.toISOString(),
    observation: row.observation,
    goal: row.goal,
    outcome: row.outcome,
    category: row.category,
    reference: row.reference,
    surface: row.surface,
    productVersion: row.product_version,
    requestReference: row.request_reference,
    agent: row.agent,
    invite: row.invite,
    route: row.route,
    provenance: row.provenance,
    redactions: row.redactions,
    repeatCount: row.repeat_count,
    metadata: row.metadata,
    test: row.is_test,
  });
}

export function createFeedbackProjectService(input: {
  database: DatabaseRuntime['db'];
  /** The feedback hostname's origin, which every project address is under. */
  publicUrl: string;
  accessContext?: AccessContextService;
  audits?: AuditWriter;
  now?: () => Date;
}): FeedbackProjectService {
  const {
    database,
    publicUrl,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  /**
   * Where a project's recent refusals start counting: the start of
   * the hour 7 days ago, since refusals are counted by the hour they fell in.
   */
  function refusedSince(): Date {
    const since = now().getTime() - REFUSALS_WINDOW_MS;
    return new Date(since - (since % HOUR_MS));
  }

  function project(row: FeedbackProjectRow): FeedbackProject {
    const addresses = feedbackAddresses(publicUrl, row.slug);
    return feedbackProjectSchema.parse({
      id: row.id,
      slug: row.slug,
      name: row.name,
      invitation: row.invitation,
      surfaces: row.surfaces,
      status: row.status,
      slugFixed: row.has_reports,
      signedOnly: row.signed_only,
      suspended: row.suspended_at !== null,
      limits: {
        perHour: row.reports_per_hour ?? FEEDBACK_REPORT_LIMITS.perHour,
        perDay: row.reports_per_day ?? FEEDBACK_REPORT_LIMITS.perDay,
      },
      refusals: {
        last7Days: Number(row.refused_recently ?? 0),
        latestHour: row.latest_refusal_hour?.toISOString() ?? null,
      },
      pageUrl: addresses.pageUrl,
      cardUrl: addresses.cardUrl,
      collectionUrl: addresses.collectionUrl,
      createdAt: row.created_at.toISOString(),
    });
  }

  // Access is re-resolved inside the transaction: a membership revoked after
  // the route guard ran must not still carry write authority.
  async function lockedScope(
    tx: DatabaseRuntime['db'],
    context: OrganizationAdminContext,
    workspaceId: string,
  ) {
    const freshOrganization =
      await accessContext.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      );
    const admin = accessContext.requireAdmin(freshOrganization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: admin.orgId,
      workspaceId,
    });
    if (!workspace) throw recordNotFound('workspace');
    return { admin, orgId: admin.orgId, workspaceId: workspace.id };
  }

  async function reread(
    tx: DatabaseRuntime['db'],
    scope: { orgId: string; workspaceId: string; projectId: string },
  ): Promise<FeedbackProjectRow> {
    const row = await findLiveFeedbackProject(tx, {
      ...scope,
      refusedSince: refusedSince(),
    });
    if (!row) throw recordNotFound('feedback project');
    return row;
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listFeedbackProjectsPage(database, {
        filters: {
          ...(query.q === undefined ? {} : { q: query.q }),
          ...(query.surface === undefined ? {} : { surface: query.surface }),
        },
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
        refusedSince: refusedSince(),
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(project),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async page(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        filters: {
          ...(query.q === undefined ? {} : { q: query.q }),
          ...(query.status === undefined ? {} : { status: query.status }),
          ...(query.surface === undefined ? {} : { surface: query.surface }),
        },
      };
      const since = refusedSince();
      const page = await readNumberedPage(database, query, {
        rows: (executor, window) =>
          listFeedbackProjectsByPage(executor, {
            ...scope,
            ...window,
            refusedSince: since,
          }),
        total: (executor) => countFeedbackProjects(executor, scope),
      });
      return {
        items: page.rows.map(project),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async get(context, params) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const row = await findLiveFeedbackProject(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        projectId: params.projectId,
        refusedSince: refusedSince(),
      });
      if (!row) throw recordNotFound('feedback project');
      return project(row);
    },

    async create(context, workspaceId, request) {
      refuseReserved(request.slug);
      const changedAt = now();
      const created = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        if (!(await isSetupDone(tx, scope))) {
          throw new FeedbackSetupNotDoneError();
        }
        // A slug any project has held, deleted or renamed from, fails a
        // unique constraint and answers FEEDBACK_SLUG_TAKEN.
        const { id } = await insertFeedbackProject(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          fields: {
            ...writeFields(request),
            slug: request.slug,
            name: request.name,
          },
          createdBy: scope.admin.userId,
          now: changedAt,
        });
        await insertFeedbackSlug(tx, {
          ...scope,
          projectId: id,
          slug: request.slug,
          now: changedAt,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PROJECT_CREATED,
          resourceType: PROJECT_RESOURCE,
          resourceId: id,
          metadata: { workspaceId: scope.workspaceId, slug: request.slug },
          correlationId: null,
        });
        return reread(tx, { ...scope, projectId: id });
      });
      return project(created);
    },

    async update(context, params, request) {
      if (request.slug !== undefined) refuseReserved(request.slug);
      const changedAt = now();
      const updated = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const projectScope = { ...scope, projectId: params.projectId };
        const locked = await lockLiveFeedbackProject(tx, projectScope);
        if (!locked) throw recordNotFound('feedback project');
        if (request.slug !== undefined && request.slug !== locked.slug) {
          if (await feedbackProjectHasReports(tx, projectScope)) {
            throw new FeedbackSlugFixedError();
          }
          // The slug it leaves stays recorded, so no one else can take an
          // address that may already be published.
          await insertFeedbackSlug(tx, {
            ...projectScope,
            slug: request.slug,
            now: changedAt,
          });
        }
        await updateLiveFeedbackProject(tx, {
          ...projectScope,
          fields: writeFields(request),
          now: changedAt,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PROJECT_UPDATED,
          resourceType: PROJECT_RESOURCE,
          resourceId: params.projectId,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return reread(tx, projectScope);
      });
      return project(updated);
    },

    async setStatus(context, params, request) {
      const changedAt = now();
      const current = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const projectScope = { ...scope, projectId: params.projectId };
        const changed = await changeFeedbackProjectStatus(tx, {
          ...projectScope,
          from: request.status === 'paused' ? 'accepting' : 'paused',
          fields: buildStatusChange({
            status: request.status,
            changedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        // Nothing changed when the project is already in that status: it is
        // read back as it is, and no fact is recorded.
        if (changed) {
          await audits.append(tx, {
            orgId: scope.orgId,
            attribution: scope.admin.attribution,
            action:
              request.status === 'paused' ? PROJECT_PAUSED : PROJECT_RESUMED,
            resourceType: PROJECT_RESOURCE,
            resourceId: params.projectId,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          });
        }
        return reread(tx, projectScope);
      });
      return project(current);
    },

    async delete(context, params) {
      const changedAt = now();
      const deleted = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        // The row is kept and its slug stays taken.
        const row = await softDeleteFeedbackProject(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          projectId: params.projectId,
          fields: buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        if (!row) throw recordNotFound('feedback project');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PROJECT_DELETED,
          resourceType: PROJECT_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId, slug: row.slug },
          correlationId: null,
        });
        return row;
      });
      return { deletedProjectId: deleted.id };
    },

    async listReports(context, params, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        projectId: params.projectId,
      };
      // A deleted project is hidden with its reports.
      if (
        !(await findLiveFeedbackProject(database, {
          ...scope,
          refusedSince: refusedSince(),
        }))
      ) {
        throw recordNotFound('feedback project');
      }
      const cursor = decodeTimestampIdCursor(
        REPORT_CURSOR_NAMESPACE,
        query.cursor,
      );
      const rows = await listFeedbackReportsPage(database, {
        ...scope,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(report),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(REPORT_CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async listSecrets(context, params) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        projectId: params.projectId,
      };
      if (
        !(await findLiveFeedbackProject(database, {
          ...scope,
          refusedSince: refusedSince(),
        }))
      ) {
        throw recordNotFound('feedback project');
      }
      const rows = await listLiveSigningSecrets(database, scope);
      return {
        items: rows.map((row) => ({
          id: row.id,
          hint: hintOf(row.secret),
          createdAt: row.created_at.toISOString(),
        })),
      };
    },

    async createSecret(context, params) {
      const changedAt = now();
      const secret = `${SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
      const created = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const projectScope = { ...scope, projectId: params.projectId };
        // Locked, so two requests at once cannot both pass the count.
        if (!(await lockLiveFeedbackProject(tx, projectScope))) {
          throw recordNotFound('feedback project');
        }
        const live = await listLiveSigningSecrets(tx, projectScope);
        if (live.length >= LIVE_SECRETS_PER_PROJECT) {
          throw new FeedbackSigningSecretLimitError();
        }
        const row = await insertSigningSecret(tx, {
          ...projectScope,
          secret,
          createdBy: scope.admin.userId,
          now: changedAt,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SECRET_CREATED,
          resourceType: PROJECT_RESOURCE,
          resourceId: params.projectId,
          metadata: { workspaceId: scope.workspaceId, secretId: row.id },
          correlationId: null,
        });
        return row;
      });
      return {
        id: created.id,
        hint: hintOf(created.secret),
        createdAt: created.created_at.toISOString(),
        secret: created.secret,
      };
    },

    async listPlacements(context, params) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        params.workspaceId,
      );
      const scope = {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        projectId: params.projectId,
      };
      if (
        !(await findLiveFeedbackProject(database, {
          ...scope,
          refusedSince: refusedSince(),
        }))
      ) {
        throw recordNotFound('feedback project');
      }
      const quietBefore = now().getTime() - QUIET_AFTER_MS;
      const rows = await listLivePlacements(database, scope);
      return {
        items: rows.map((row) => {
          const pageViews = Number(row.page_views ?? 0);
          return {
            id: row.id,
            label: row.label,
            pageViews,
            firstReportAt: row.first_report_at?.toISOString() ?? null,
            quiet:
              row.created_at.getTime() <= quietBefore &&
              pageViews === 0 &&
              row.first_report_at === null,
          };
        }),
      };
    },

    async createPlacement(context, params, input) {
      const changedAt = now();
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const projectScope = { ...scope, projectId: params.projectId };
        // Locked, so two requests at once cannot both pass the count.
        if (!(await lockLiveFeedbackProject(tx, projectScope))) {
          throw recordNotFound('feedback project');
        }
        if (
          (await countLivePlacements(tx, projectScope)) >=
          LIVE_PLACEMENTS_PER_PROJECT
        ) {
          throw new FeedbackPlacementLimitError();
        }
        const row = await insertPlacement(tx, {
          ...projectScope,
          label: input.label,
          createdBy: scope.admin.userId,
          now: changedAt,
        });
        if (!row) throw new FeedbackPlacementExistsError();
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PLACEMENT_ADDED,
          resourceType: PROJECT_RESOURCE,
          resourceId: params.projectId,
          metadata: {
            workspaceId: scope.workspaceId,
            placementId: row.id,
            label: row.label,
          },
          correlationId: null,
        });
        return {
          id: row.id,
          label: row.label,
          pageViews: 0,
          firstReportAt: null,
          quiet: false,
        };
      });
    },

    async removePlacement(context, params) {
      const changedAt = now();
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const removed = await softDeletePlacement(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          projectId: params.projectId,
          placementId: params.placementId,
          fields: buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        if (!removed) throw recordNotFound('placement');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: PLACEMENT_REMOVED,
          resourceType: PROJECT_RESOURCE,
          resourceId: params.projectId,
          metadata: {
            workspaceId: scope.workspaceId,
            placementId: removed.id,
            label: removed.label,
          },
          correlationId: null,
        });
        return { removedPlacementId: removed.id };
      });
    },

    async revokeSecret(context, params) {
      const changedAt = now();
      return database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        // The lock every report takes: a report waiting on it sees this
        // revocation, and one holding it is received before it.
        if (
          !(await lockLiveFeedbackProject(tx, {
            ...scope,
            projectId: params.projectId,
          }))
        ) {
          throw recordNotFound('feedback project');
        }
        const revoked = await revokeSigningSecret(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          projectId: params.projectId,
          secretId: params.secretId,
          revokedBy: scope.admin.userId,
          now: changedAt,
        });
        if (!revoked) throw recordNotFound('signing secret');
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: SECRET_REVOKED,
          resourceType: PROJECT_RESOURCE,
          resourceId: params.projectId,
          metadata: { workspaceId: scope.workspaceId, secretId: revoked.id },
          correlationId: null,
        });
        return { revokedSecretId: revoked.id };
      });
    },
  };
}
