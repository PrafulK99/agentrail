import {
  topicSchema,
  type PageNumberQuery,
  type PaginationQuery,
  type Topic,
  type TopicCreateRequest,
  type TopicDeletionResponse,
  type TopicListResponse,
  type TopicPage,
  type TopicDeleteRequest,
  type TopicUpdateRequest,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import type {
  AccessContextService,
  OrganizationAccessContext,
  OrganizationAdminContext,
  WorkspaceReader,
  WorkspaceWriter,
} from '../../access/access-context-service.js';
import { accessContextService } from '../../access/access-context-service.js';
import {
  auditWriter,
  type AuditAttribution,
  type BulkAuditWriter,
} from '../../audit/audit-writer.js';
import {
  decodeTimestampIdCursor,
  encodeTimestampIdCursor,
} from '../../domain/keyset-cursor.js';
import { buildSoftDelete } from '../../domain/lifecycle-fields.js';
import { readNumberedPage } from '../../domain/page-number.js';
import {
  ApplicationError,
  NotFoundError,
  recordNotFound,
} from '../../errors/index.js';
// The scenarios module resolves its own records. These are the only
// operations it offers a sibling, and they run on this transaction's
// executor, which keeps the topic and its scenarios committing together.
import {
  countScenariosForTopic,
  reassignScenariosToTopic,
  removeScenariosForTopic,
} from '../scenarios/topic-children-repository.js';
import { findLiveTopic } from './topic-lookup-repository.js';
import {
  countTopics,
  findLiveTopicNames,
  findLiveTopicNamesById,
  lockTopicNames,
  insertTopic,
  insertTopicsWithoutCreator,
  listTopicsByPage,
  listTopicsPage,
  softDeleteTopic,
  updateUndeletedTopic,
  type TopicRow,
  type TopicWriteFields,
} from './repository.js';

const TOPIC_CREATED = 'topic.created';
const TOPIC_UPDATED = 'topic.updated';
const TOPIC_DELETED = 'topic.deleted';
const TOPIC_RESOURCE = 'topic';
// A scenario deleted with its topic records its own deletion.
const SCENARIO_DELETED = 'scenario.deleted';
const SCENARIO_RESOURCE = 'scenario';
const CURSOR_NAMESPACE = 'topics';
/**
 * Audit facts per statement. A fact binds 13 values and PostgreSQL takes at
 * most 65,535 in one statement, so a topic with thousands of scenarios
 * writes their facts this many at a time, as model retirement does.
 */
const AUDIT_FACTS_PER_STATEMENT = 500;

/**
 * A topic cannot disappear and leave a live scenario on it. The message names
 * how many it holds, because "choose an outcome" is not actionable without
 * knowing how much is at stake.
 */
class TopicChildrenOutcomeRequiredError extends ApplicationError {
  readonly code = 'TOPIC_CHILDREN_OUTCOME_REQUIRED';
  readonly statusCode = 409;

  constructor(scenarios: number) {
    super(
      `This topic groups ${String(scenarios)} scenario(s). Choose whether to move them to another topic or delete them with it.`,
    );
  }
}

class TopicReassignmentTargetInvalidError extends ApplicationError {
  readonly code = 'TOPIC_REASSIGNMENT_TARGET_INVALID';
  readonly statusCode = 400;

  constructor() {
    super(
      'Scenarios cannot move to the topic being deleted. Choose a different topic to move them to.',
    );
  }
}

function topic(row: TopicRow): Topic {
  return topicSchema.parse({
    id: row.id,
    name: row.name,
    description: row.description,
  });
}

/**
 * A key absent leaves the stored value alone; `''` stores the customer's
 * clear. Built key by key rather than passed through, so an explicit
 * `undefined` can never reach a column.
 */
function writeFields(
  input: TopicCreateRequest | TopicUpdateRequest,
): TopicWriteFields {
  return {
    ...(input.name === undefined ? {} : { name: input.name }),
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
  };
}

/**
 * Brand Vault research files one topic per product it finds, so a workspace
 * never reaches generation with no topic to draft scenarios for. A product
 * gets a topic only when the workspace has no live topic of that name in any
 * case; an existing topic, whoever made it, is never renamed or removed. Run
 * on every publish, so a product found later also gets its topic.
 *
 * Called inside the transaction that inserts the version. It takes the
 * workspace's topic-name lock first: that is what stops two publishes, or a
 * publish and generation's own topic creation, from both creating the same
 * name.
 */
export async function ensureProductTopics(
  tx: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
  products: readonly { readonly name: string }[],
  options: {
    readonly attribution: AuditAttribution;
    readonly audits?: BulkAuditWriter;
    readonly now?: Date;
  },
): Promise<void> {
  const { attribution, audits = auditWriter, now = new Date() } = options;
  await lockTopicNames(tx, scope);
  // One topic per name in any case: the first spelling research found wins.
  const byLowered = new Map<string, string>();
  for (const { name } of products) {
    const trimmed = name.trim();
    const lowered = trimmed.toLowerCase();
    if (!byLowered.has(lowered)) byLowered.set(lowered, trimmed);
  }
  const existing = await findLiveTopicNames(tx, {
    ...scope,
    loweredNames: [...byLowered.keys()],
  });
  const rows = await insertTopicsWithoutCreator(tx, {
    ...scope,
    names: [...byLowered]
      .filter(([lowered]) => !existing.has(lowered))
      .map(([, name]) => name),
    now,
  });
  await audits.appendMany(
    tx,
    rows.map((row) => ({
      orgId: scope.orgId,
      attribution,
      action: TOPIC_CREATED,
      resourceType: TOPIC_RESOURCE,
      resourceId: row.id,
      metadata: { workspaceId: scope.workspaceId },
      correlationId: null,
    })),
  );
}

export interface TopicService {
  list(
    context: WorkspaceReader,
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<TopicListResponse>;
  /** The workspace's names for those of these ids that are live topics. */
  names(
    context: OrganizationAccessContext,
    workspaceId: string,
    ids: readonly string[],
  ): Promise<Record<string, string>>;
  /** One numbered page of the Topics table and the topic count. */
  page(
    context: OrganizationAccessContext,
    workspaceId: string,
    query: PageNumberQuery,
  ): Promise<TopicPage>;
  /** By an Admin, or by a Customer API key with `scenarios:write`. */
  create(
    context: WorkspaceWriter,
    workspaceId: string,
    input: TopicCreateRequest,
  ): Promise<Topic>;
  update(
    context: OrganizationAdminContext,
    params: { workspaceId: string; topicId: string },
    input: TopicUpdateRequest,
  ): Promise<Topic>;
  delete(
    context: OrganizationAdminContext,
    params: { workspaceId: string; topicId: string },
    // A DELETE sent with no body arrives as null, which the route schema
    // accepts and the outcome check reads as "no instruction given".
    request: TopicDeleteRequest | null | undefined,
  ): Promise<TopicDeletionResponse>;
}

export function createTopicService(input: {
  database: DatabaseRuntime['db'];
  accessContext?: AccessContextService;
  audits?: BulkAuditWriter;
  now?: () => Date;
}): TopicService {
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

  // As `lockedScope`, for a write an API key may also make.
  async function lockedWriterScope(
    tx: DatabaseRuntime['db'],
    context: WorkspaceWriter,
    workspaceId: string,
  ) {
    const writer = accessContext.requireWriter(
      await accessContext.requireOrganizationForMutation(
        tx,
        context.principal,
        context.orgId,
      ),
    );
    const workspace = await accessContext.shareWorkspaceFor(
      tx,
      writer,
      workspaceId,
    );
    if (!workspace) {
      throw recordNotFound('workspace');
    }
    return { admin: writer, orgId: writer.orgId, workspaceId: workspace.id };
  }

  return {
    async list(context, workspaceId, query) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      const cursor = decodeTimestampIdCursor(CURSOR_NAMESPACE, query.cursor);
      const rows = await listTopicsPage(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ...(cursor ? { cursor } : {}),
        limit: query.limit + 1,
      });
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(topic),
        nextCursor:
          hasMore && last
            ? encodeTimestampIdCursor(CURSOR_NAMESPACE, {
                createdAt: last.created_at,
                id: last.id,
              })
            : null,
      };
    },

    async names(context, workspaceId, ids) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      if (ids.length === 0) return {};
      const rows = await findLiveTopicNamesById(database, {
        orgId: workspace.orgId,
        workspaceId: workspace.workspaceId,
        ids,
      });
      return Object.fromEntries(rows.map(({ id, name }) => [id, name]));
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
      };
      const page = await readNumberedPage(database, query, {
        rows: (executor, window) =>
          listTopicsByPage(executor, { ...scope, ...window }),
        total: (executor) => countTopics(executor, scope),
      });
      return {
        items: page.rows.map(topic),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      };
    },

    async create(context, workspaceId, request) {
      const changedAt = now();
      const created = await database.transaction().execute(async (tx) => {
        const scope = await lockedWriterScope(tx, context, workspaceId);
        const row = await insertTopic(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          fields: { ...writeFields(request), name: request.name },
          createdBy: scope.admin.userId,
          now: changedAt,
        });
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TOPIC_CREATED,
          resourceType: TOPIC_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return row;
      });
      return topic(created);
    },

    async update(context, params, request) {
      const changedAt = now();
      const updated = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const row = await updateUndeletedTopic(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          topicId: params.topicId,
          fields: writeFields(request),
          now: changedAt,
        });
        if (!row) {
          throw recordNotFound('topic');
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TOPIC_UPDATED,
          resourceType: TOPIC_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return row;
      });
      return topic(updated);
    },

    /**
     * Deleting a topic resolves its scenarios in the same transaction: a topic
     * that still has scenarios is refused unless the request says whether
     * they move or go with it.
     */
    async delete(context, params, request) {
      const changedAt = now();
      const deleted = await database.transaction().execute(async (tx) => {
        const scope = await lockedScope(tx, context, params.workspaceId);
        const childScope = {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          topicId: params.topicId,
        };
        const scenarios = await countScenariosForTopic(tx, childScope);
        const outcome = request?.children;
        if (scenarios > 0 && !outcome) {
          throw new TopicChildrenOutcomeRequiredError(scenarios);
        }
        let moved = 0;
        let removed = 0;
        if (outcome?.action === 'reassign') {
          if (outcome.toTopicId === params.topicId) {
            throw new TopicReassignmentTargetInvalidError();
          }
          const target = await findLiveTopic(tx, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            topicId: outcome.toTopicId,
          });
          if (!target) {
            throw new NotFoundError(
              'The topic you chose to move them to does not exist or you do not have access to it. Choose another topic.',
            );
          }
          moved = await reassignScenariosToTopic(tx, {
            orgId: scope.orgId,
            workspaceId: scope.workspaceId,
            fromTopicId: params.topicId,
            toTopicId: outcome.toTopicId,
            now: changedAt,
          });
        }
        if (outcome?.action === 'delete') {
          const scenarioIds = await removeScenariosForTopic(tx, {
            ...childScope,
            fields: buildSoftDelete({
              deletedBy: scope.admin.userId,
              now: changedAt,
            }),
          });
          const facts = scenarioIds.map((resourceId) => ({
            orgId: scope.orgId,
            attribution: scope.admin.attribution,
            action: SCENARIO_DELETED,
            resourceType: SCENARIO_RESOURCE,
            resourceId,
            metadata: { workspaceId: scope.workspaceId },
            correlationId: null,
          }));
          for (
            let start = 0;
            start < facts.length;
            start += AUDIT_FACTS_PER_STATEMENT
          ) {
            // One after another on the transaction's one connection.
            // eslint-disable-next-line no-await-in-loop
            await audits.appendMany(
              tx,
              facts.slice(start, start + AUDIT_FACTS_PER_STATEMENT),
            );
          }
          removed = scenarioIds.length;
        }
        const row = await softDeleteTopic(tx, {
          orgId: scope.orgId,
          workspaceId: scope.workspaceId,
          topicId: params.topicId,
          fields: buildSoftDelete({
            deletedBy: scope.admin.userId,
            now: changedAt,
          }),
        });
        if (!row) {
          throw recordNotFound('topic');
        }
        await audits.append(tx, {
          orgId: scope.orgId,
          attribution: scope.admin.attribution,
          action: TOPIC_DELETED,
          resourceType: TOPIC_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId },
          correlationId: null,
        });
        return { row, moved, removed };
      });
      return {
        deletedTopicId: deleted.row.id,
        reassignedScenarios: deleted.moved,
        deletedScenarios: deleted.removed,
      };
    },
  };
}
