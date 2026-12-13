import {
  tagSlug,
  type PaginationQuery,
  type Tag,
  type TagCreateRequest,
  type TagDeletionResponse,
  type TagListItem,
  type TagListResponse,
  type TagPage,
  type TagPageQuery,
  type TagParams,
  type TagUpdateRequest,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
  OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import {
  decodeTextIdCursor,
  encodeTextIdCursor,
} from '../../domain/keyset-cursor.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { readNumberedPage } from '../../domain/page-number.js';
import { ValidationError, recordNotFound } from '../../errors/index.js';
import { removeTagFromScenarios } from '../scenarios/tag-assignments-repository.js';
import {
  countWorkspaceTags,
  findLiveTagNames,
  insertWorkspaceTag,
  listWorkspaceTagsByPage,
  listWorkspaceTagsPage,
  softDeleteTag,
  updateUndeletedTag,
  type TagRow,
  type TagUsageRow,
} from './repository.js';

const CURSOR_NAMESPACE = 'tags';

function tag(row: TagRow): Tag {
  return { id: row.id, slug: row.slug, name: row.name };
}

function listedTag(row: TagUsageRow): TagListItem {
  return {
    ...tag(row),
    asks: row.asks,
    runs: row.runs,
    lastRunAt: row.last_run_at?.toISOString() ?? null,
  };
}

/**
 * The route schema already refuses a name that cannot make a slug, so this
 * guard is unreachable over HTTP. It stops a caller that skips the schema
 * from storing one.
 */
function slugFor(name: string): string {
  const slug = tagSlug(name);
  if (!slug) {
    throw new ValidationError('Start the name with a letter from A to Z.');
  }
  return slug;
}

export interface TagService {
  list(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<TagListResponse>;
  /** One numbered page of the Tags table and the filter's total. */
  page(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: TagPageQuery,
  ): Promise<TagPage>;
  /** The workspace's names for those of these ids that are live tags. */
  names(
    context: OrganizationAccessContext,
    workspaceId: string,
    ids: readonly string[],
  ): Promise<Record<string, string>>;
  create(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: TagCreateRequest,
  ): Promise<Tag>;
  update(
    context: OrganizationAdminContext,
    params: TagParams,
    request: TagUpdateRequest,
  ): Promise<Tag>;
  delete(
    context: OrganizationAdminContext,
    params: TagParams,
  ): Promise<TagDeletionResponse>;
}

export function createTagService(input: {
  database: DatabaseRuntime['db'];
  accessContext?: AccessContextService;
  audits?: BulkAuditWriter;
  now?: () => Date;
}): TagService {
  const {
    database,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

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
    const freshAdmin = accessContext.requireAdmin(freshOrganization);
    const workspace = await accessContext.shareLiveWorkspace(tx, {
      orgId: freshAdmin.orgId,
      workspaceId,
    });
    if (!workspace) {
      throw recordNotFound('workspace');
    }
    return {
      admin: freshAdmin,
      orgId: freshAdmin.orgId,
      workspaceId: workspace.id,
    };
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTextIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listWorkspaceTagsPage(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(listedTag),
        nextCursor:
          hasMore && last
            ? encodeTextIdCursor(CURSOR_NAMESPACE, {
                key: last.slug,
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
        ...(query.group === undefined ? {} : { group: query.group }),
      };
      const page = await readNumberedPage(database, query, {
        rows: (executor, window) =>
          listWorkspaceTagsByPage(executor, {
            ...scope,
            ...window,
            sort: query.sort,
          }),
        total: (executor) => countWorkspaceTags(executor, scope),
      });
      return {
        items: page.rows.map(listedTag),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async names(context, workspaceId, ids) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      if (ids.length === 0) return {};
      const rows = await findLiveTagNames(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ids,
      });
      return Object.fromEntries(rows.map(({ id, name }) => [id, name]));
    },

    async create(context, workspaceId, request) {
      const slug = slugFor(request.name);
      const created = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, workspaceId);
        const row = await insertWorkspaceTag(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          slug,
          name: request.name,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: 'tag.created',
          resourceType: 'tag',
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return row;
      });
      return tag(created);
    },

    // Any tag can be renamed, seeded or added. The slug follows the new name,
    // so a rename onto another live tag's slug is the same 409 a create gets.
    async update(context, params, request) {
      const slug = slugFor(request.name);
      const changedAt = now();
      const updated = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const row = await updateUndeletedTag(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          tagId: params.tagId,
          slug,
          name: request.name,
          now: changedAt,
        });
        if (!row) {
          throw recordNotFound('tag');
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: 'tag.updated',
          resourceType: 'tag',
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return row;
      });
      return tag(updated);
    },

    // The tag is soft-deleted and leaves every scenario that carried it. Its
    // assignments go entirely: they carry no history of their own.
    async delete(context, params) {
      const changedAt = now();
      const deleted = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const row = await softDeleteTag(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          tagId: params.tagId,
          fields: buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        if (!row) {
          throw recordNotFound('tag');
        }
        await removeTagFromScenarios(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          tagId: row.id,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: 'tag.deleted',
          resourceType: 'tag',
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return row;
      });
      return { deletedTagId: deleted.id };
    },
  };
}
