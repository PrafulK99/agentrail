import { randomBytes } from 'node:crypto';

import { databaseHooks } from '../../ports/database-hooks.js';

import type {
  PaginationQuery,
  WorkspaceCreateRequest,
  WorkspaceDeletionResponse,
  WorkspaceListResponse,
  WorkspaceRenameRequest,
  WorkspaceResponse,
  WorkspaceSummary,
} from '@agentrail/contracts';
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
import type { IntegrationEventPublisher } from '../integrations/integration-events.js';
import { insertWorkspaceTagVocabulary } from '../tags/workspace-seeding-repository.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { normalizeWebsite } from '../../domain/normalize-website.js';
import { ApplicationError, recordNotFound } from '../../errors/index.js';
import {
  countUndeletedWorkspaces,
  findUndeletedWorkspace,
  findWorkspaceFallback,
  insertWorkspace,
  listWorkspacesPage,
  lockActiveOrganizationForWorkspaceMutation,
  lockUndeletedWorkspace,
  renameUndeletedWorkspace,
  softDeleteWorkspace,
} from './repository.js';
import {
  newWorkspaceStorage,
  type NewWorkspaceStorageSettings,
} from './storage-defaults.js';

const WORKSPACE_CREATED = 'workspace.created';
const WORKSPACE_RENAMED = 'workspace.renamed';
const WORKSPACE_DELETED = 'workspace.deleted';
const WORKSPACE_RESOURCE = 'workspace';

type WorkspaceRow = NonNullable<
  Awaited<ReturnType<typeof findUndeletedWorkspace>>
>;

class FinalWorkspaceRequiredError extends ApplicationError {
  readonly code = 'FINAL_WORKSPACE_REQUIRED';
  readonly statusCode = 409;

  constructor() {
    super(
      'An organization needs at least one workspace. Create another workspace before you delete this one.',
    );
  }
}

function summary(
  row: Awaited<ReturnType<typeof listWorkspacesPage>>[number],
): WorkspaceSummary {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    websiteUrl: row.website_url,
    normalizedDomain: row.normalized_domain,
  };
}

function response(row: WorkspaceRow): WorkspaceResponse {
  return { ...summary(row), ingestionKey: row.ingestion_key };
}

export interface WorkspaceService {
  list(
    context: OrganizationAccessContext,
    orgId: string,
    query: PaginationQuery,
  ): Promise<WorkspaceListResponse>;
  create(
    context: OrganizationAdminContext,
    orgId: string,
    input: WorkspaceCreateRequest,
  ): Promise<WorkspaceResponse>;
  get(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<WorkspaceResponse>;
  rename(
    context: OrganizationAdminContext,
    workspaceId: string,
    input: WorkspaceRenameRequest,
  ): Promise<WorkspaceResponse>;
  delete(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<WorkspaceDeletionResponse>;
}

export function createWorkspaceService(input: {
  database: DatabaseRuntime['db'];
  /** Where a workspace created here keeps its raw events and journeys (`newWorkspaceStorage`). */
  rawPipeline: NewWorkspaceStorageSettings;
  /**
   * Where integrations are configured: told after a workspace's deletion
   * commits, so its connections end.
   */
  integrations?: {
    publisher: Pick<IntegrationEventPublisher, 'workspaceDeleted'>;
    /** Reports a failure kept as a value: a deletion integrations were not told of. */
    reportFailure: (error: Error) => void;
  };
  /**
   * Told of a workspace once its deletion has committed, in this process, so
   * per-workspace in-memory state can be dropped immediately.
   */
  onDeleted?: (scope: {
    readonly orgId: string;
    readonly workspaceId: string;
  }) => void;
  audits?: AuditWriter;
  accessContext?: AccessContextService;
  now?: () => Date;
  ingestionKey?: () => string;
}): WorkspaceService {
  const {
    database,
    rawPipeline,
    integrations,
    onDeleted,
    audits = auditWriter,
    accessContext = accessContextService,
    now = () => new Date(),
    ingestionKey = () => randomBytes(32).toString('base64url'),
  } = input;
  return {
    async list(context, orgId, query) {
      if (context.orgId !== orgId) {
        throw recordNotFound('organization');
      }
      const cursor = decodeTimestampIdCursor('workspaces', query.cursor);
      const rows = await listWorkspacesPage(database, {
        orgId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(summary),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor('workspaces', {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async create(context, orgId, request) {
      if (context.orgId !== orgId) {
        throw recordNotFound('organization');
      }
      const website = normalizeWebsite(request.websiteUrl);
      const changedAt = now();
      const workspace = await database.transaction().execute(async (tx) => {
        const organization = await lockActiveOrganizationForWorkspaceMutation(
          tx,
          orgId,
        );
        if (!organization) {
          throw recordNotFound('organization');
        }
        const created = await insertWorkspace(tx, {
          orgId,
          name: request.name,
          websiteUrl: website.websiteUrl,
          normalizedDomain: website.normalizedDomain,
          ingestionKey: ingestionKey(),
          createdBy: context.userId,
          now: changedAt,
          storage: newWorkspaceStorage(tx, rawPipeline, changedAt),
        });
        await insertWorkspaceTagVocabulary(tx, {
          orgId,
          workspaceId: created.id,
          now: changedAt,
        });
        await audits.append(tx, {
          orgId,
          attribution: context.attribution,
          action: WORKSPACE_CREATED,
          resourceType: WORKSPACE_RESOURCE,
          resourceId: created.id,
          metadata: {},
          correlationId: null,
        });
        return created;
      });
      return response(workspace);
    },

    async get(context, workspaceId) {
      const workspaceContext = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const workspace = await findUndeletedWorkspace(database, {
        orgId: workspaceContext.orgId,
        workspaceId: workspaceContext.workspaceId,
      });
      if (!workspace) {
        throw recordNotFound('workspace');
      }
      return response(workspace);
    },

    async rename(context, workspaceId, request) {
      const workspaceContext = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const changedAt = now();
      const workspace = await database.transaction().execute(async (tx) => {
        const organization = await lockActiveOrganizationForWorkspaceMutation(
          tx,
          workspaceContext.orgId,
        );
        if (!organization) {
          throw recordNotFound('workspace');
        }
        const renamed = await renameUndeletedWorkspace(tx, {
          orgId: workspaceContext.orgId,
          workspaceId: workspaceContext.workspaceId,
          name: request.name,
          now: changedAt,
        });
        if (!renamed) {
          throw recordNotFound('workspace');
        }
        await audits.append(tx, {
          orgId: workspaceContext.orgId,
          attribution: context.attribution,
          action: WORKSPACE_RENAMED,
          resourceType: WORKSPACE_RESOURCE,
          resourceId: renamed.id,
          metadata: {},
          correlationId: null,
        });
        return renamed;
      });
      return response(workspace);
    },

    async delete(context, workspaceId) {
      const workspaceContext = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const changedAt = now();
      const deleted = await database.transaction().execute(async (tx) => {
        const organization = await lockActiveOrganizationForWorkspaceMutation(
          tx,
          workspaceContext.orgId,
        );
        if (!organization) {
          throw recordNotFound('workspace');
        }
        const workspace = await lockUndeletedWorkspace(tx, {
          orgId: workspaceContext.orgId,
          workspaceId: workspaceContext.workspaceId,
        });
        if (!workspace) {
          throw recordNotFound('workspace');
        }
        const { count } = await countUndeletedWorkspaces(
          tx,
          workspaceContext.orgId,
        );
        if (Number(count) <= 1) throw new FinalWorkspaceRequiredError();
        const fallback = await findWorkspaceFallback(tx, {
          orgId: workspaceContext.orgId,
          excludedWorkspaceId: workspaceContext.workspaceId,
        });
        if (!fallback) throw new FinalWorkspaceRequiredError();
        const retained = await softDeleteWorkspace(tx, {
          orgId: workspaceContext.orgId,
          workspaceId: workspaceContext.workspaceId,
          fields: buildSoftDelete({
            deletedBy: context.userId,
            now: changedAt,
          }),
        });
        if (!retained) {
          throw recordNotFound('workspace');
        }
        await databaseHooks(tx)?.beforeWorkspaceDeletion(tx, {
          orgId: workspaceContext.orgId,
          workspaceId: workspaceContext.workspaceId,
          attribution: context.attribution,
          changedBy: context.userId,
          now: changedAt,
        });
        await audits.append(tx, {
          orgId: workspaceContext.orgId,
          attribution: context.attribution,
          action: WORKSPACE_DELETED,
          resourceType: WORKSPACE_RESOURCE,
          resourceId: workspaceContext.workspaceId,
          metadata: {},
          correlationId: null,
        });
        return { retained, fallback };
      });
      onDeleted?.({
        orgId: workspaceContext.orgId,
        workspaceId: deleted.retained.id,
      });
      // After the commit, never inside it: a network call must not hold the
      // deletion's transaction or outlive a deletion that rolled back. A send
      // that fails is reported and the deletion stands; its connections stay
      // connected, the window notifications accept.
      if (integrations) {
        const deletedScope = {
          orgId: workspaceContext.orgId,
          workspaceId: deleted.retained.id,
        };
        try {
          await integrations.publisher.workspaceDeleted(deletedScope);
        } catch (error: unknown) {
          integrations.reportFailure(
            new WorkspaceDeletionNotAnnouncedError(deletedScope, {
              cause: error,
            }),
          );
        }
      }
      return {
        deletedWorkspaceId: deleted.retained.id,
        fallbackWorkspace: summary(deleted.fallback),
      };
    },
  };
}

/** A deleted workspace whose integrations were not told to end. */
export class WorkspaceDeletionNotAnnouncedError extends Error {
  override readonly name = 'WorkspaceDeletionNotAnnouncedError';

  constructor(
    readonly scope: { orgId: string; workspaceId: string },
    options: { cause: unknown },
  ) {
    super(
      "Announcing a workspace's deletion to integrations failed: its connections stay connected",
      options,
    );
  }
}
