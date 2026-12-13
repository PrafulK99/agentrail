import type { DatabaseExecutor, Selectable, Topics } from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import type { PageWindow } from '../../domain/page-number.js';

export type TopicRow = Selectable<Topics>;

export interface TopicWriteFields {
  name?: string;
  description?: string;
}

function columnValues(fields: TopicWriteFields) {
  const { name, description } = fields;
  return {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
  };
}

interface TopicScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * The workspace's live topics. A numbered page reads its rows and its count
 * from here, so the two always apply the same filters.
 */
function liveTopics(executor: DatabaseExecutor, input: TopicScope) {
  return executor
    .selectFrom('topics')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('deleted_at', 'is', null);
}

/**
 * One numbered page of the Topics table, by name; the id breaks a tie, so
 * pages never overlap. A workspace keeps a handful of topics, read through
 * the live scope index and sorted.
 */
export function listTopicsByPage(
  executor: DatabaseExecutor,
  input: TopicScope & PageWindow,
): Promise<TopicRow[]> {
  return liveTopics(executor, input)
    .selectAll()
    .orderBy('name', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many live topics the workspace has. */
export async function countTopics(
  executor: DatabaseExecutor,
  input: TopicScope,
) {
  const { total } = await liveTopics(executor, input)
    .select((expression) => expression.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * The workspace's live topics, oldest first, one keyset page: what agents
 * read through `topics_list`.
 */
export function listTopicsPage(
  executor: DatabaseExecutor,
  input: TopicScope & {
    cursor?: TimestampIdCursor;
    limit: number;
  },
): Promise<TopicRow[]> {
  let query = liveTopics(executor, input).selectAll();
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('created_at', '>', cursor.createdAt),
        expression.and([
          expression('created_at', '=', cursor.createdAt),
          expression('id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(input.limit)
    .execute();
}

export function insertTopic(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    fields: TopicWriteFields & { name: string };
    /** Null when a Customer API key creates it: a key is no person. */
    createdBy: string | null;
    now: Date;
  },
): Promise<TopicRow> {
  return executor
    .insertInto('topics')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      ...columnValues(input.fields),
      // Required on insert; columnValues types every field as optional
      // because the same builder serves partial edits.
      name: input.fields.name,
      created_by: input.createdBy,
      created_at: input.now,
      updated_at: input.now,
      deleted_at: null,
      deleted_by: null,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Makes one workspace's topic creation by name go one after another until
 * the transaction ends: research's product topics and generation's topics
 * both create a topic only when no live topic has its name in any case, and
 * nothing in the table refuses a second one, so two of them reading at once
 * would both create it. A person's write needs no part in it: it holds the
 * organization's row exclusively, which both of those wait for.
 */
export async function lockTopicNames(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`topic-names:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    executor,
  );
}

/** The lower-cased names of this workspace's live topics among these lower-cased names. */
export async function findLiveTopicNames(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    loweredNames: readonly string[];
  },
): Promise<Set<string>> {
  if (input.loweredNames.length === 0) return new Set();
  const rows = await executor
    .selectFrom('topics')
    .select(sql<string>`lower(name)`.as('lowered'))
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .where(sql<string>`lower(name)`, 'in', input.loweredNames)
    .execute();
  return new Set(rows.map(({ lowered }) => lowered));
}

/** The workspace's live topics among these ids, read by id. */
export function findLiveTopicNamesById(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; ids: readonly string[] },
): Promise<Pick<TopicRow, 'id' | 'name'>[]> {
  return executor
    .selectFrom('topics')
    .select(['id', 'name'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', input.ids)
    .execute();
}

/** Topics no person made, as generation's are: no creator. One statement. */
export function insertTopicsWithoutCreator(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    names: readonly string[];
    now: Date;
  },
): Promise<TopicRow[]> {
  if (input.names.length === 0) return Promise.resolve([]);
  return executor
    .insertInto('topics')
    .values(
      input.names.map((name) => ({
        org_id: input.orgId,
        workspace_id: input.workspaceId,
        name,
        created_by: null,
        created_at: input.now,
        updated_at: input.now,
        deleted_at: null,
        deleted_by: null,
      })),
    )
    .returningAll()
    .execute();
}

export function updateUndeletedTopic(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    topicId: string;
    fields: TopicWriteFields;
    now: Date;
  },
): Promise<TopicRow | undefined> {
  return executor
    .updateTable('topics')
    .set({ ...columnValues(input.fields), updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.topicId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

export function softDeleteTopic(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    topicId: string;
    fields: { deleted_at: Date; deleted_by: string; updated_at: Date };
  },
): Promise<TopicRow | undefined> {
  return executor
    .updateTable('topics')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.topicId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}
