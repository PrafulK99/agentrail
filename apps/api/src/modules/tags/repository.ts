import {
  sql,
  type DatabaseExecutor,
  type Selectable,
  type Tags,
} from '@agentrail/db';
import type { TagSort } from '@agentrail/contracts';

import type { TextIdCursor } from '../../domain/keyset-cursor.js';
import type { PageWindow } from '../../domain/page-number.js';

export type TagRow = Selectable<Tags>;

/** A listed tag and how much it is used. */
export type TagUsageRow = TagRow & {
  asks: number;
  runs: number;
  last_run_at: Date | null;
};

interface TagScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

interface TagTableScope extends TagScope {
  /** Only the tags of this group, in any case. */
  readonly group?: string;
}

// A name `Group: Label` belongs to its group when both sides of the first
// `: ` have text: the same rule as the Tags page's `splitTagName`.
const groupPart = sql<string>`btrim(left(tags.name, strpos(tags.name, ': ') - 1))`;
const labelPart = sql<string>`btrim(substr(tags.name, strpos(tags.name, ': ') + 2))`;
const grouped = sql<boolean>`(strpos(tags.name, ': ') > 1
  and ${groupPart} <> '' and ${labelPart} <> '')`;
/** What the Tags table shows as the name: the label, without its group. */
const shownName = sql<string>`lower(case when ${grouped} then ${labelPart} else tags.name end)`;

/**
 * The workspace's live tags, with the table's group filter when it has one.
 * A numbered page reads its rows and its count from here, so the two always
 * apply the same filters.
 */
function liveTags(executor: DatabaseExecutor, input: TagTableScope) {
  let query = executor
    .selectFrom('tags')
    .where('tags.org_id', '=', input.orgId)
    .where('tags.workspace_id', '=', input.workspaceId)
    .where('tags.deleted_at', 'is', null);
  const group = input.group;
  if (group !== undefined) {
    query = query.where(
      sql<boolean>`${grouped} and lower(${groupPart}) = lower(${group})`,
    );
  }
  return query;
}

// Usage is counted per listed tag, within the tag's own scope: live asks that
// carry it, and the runs the run list shows (no gate runs) that were launched
// from an ask carrying it.
function tagsWithUsage(executor: DatabaseExecutor, input: TagTableScope) {
  return liveTags(executor, input)
    .selectAll('tags')
    .select([
      sql<number>`(select count(*)::int from scenario_tags st
        join scenarios s on s.org_id = st.org_id
          and s.workspace_id = st.workspace_id and s.id = st.scenario_id
        where st.org_id = tags.org_id and st.workspace_id = tags.workspace_id
          and st.tag_id = tags.id and s.deleted_at is null)`.as('asks'),
      sql<number>`(select count(*)::int from simulation_run_tags rt
        join simulation_runs r on r.org_id = rt.org_id
          and r.workspace_id = rt.workspace_id and r.id = rt.run_id
        where rt.org_id = tags.org_id and rt.workspace_id = tags.workspace_id
          and rt.tag_id = tags.id and r.run_kind <> 'gate')`.as('runs'),
      sql<Date | null>`(select max(r.created_at) from simulation_run_tags rt
        join simulation_runs r on r.org_id = rt.org_id
          and r.workspace_id = rt.workspace_id and r.id = rt.run_id
        where rt.org_id = tags.org_id and rt.workspace_id = tags.workspace_id
          and rt.tag_id = tags.id and r.run_kind <> 'gate')`.as('last_run_at'),
    ]);
}

/**
 * One numbered page of the Tags table in the order it asked for, each order
 * breaking a tie by the shown name and then the id, so pages never overlap.
 * Usage is a figure counted per tag, so no index holds these orders: a
 * workspace keeps a handful of tags, read through the live-slug index and
 * sorted.
 */
export function listWorkspaceTagsByPage(
  executor: DatabaseExecutor,
  input: TagTableScope & PageWindow & { readonly sort: TagSort },
): Promise<TagUsageRow[]> {
  let query = tagsWithUsage(executor, input);
  switch (input.sort) {
    case 'used':
      query = query.orderBy('last_run_at', (order) => order.desc().nullsLast());
      break;
    case 'asks':
      query = query.orderBy('asks', 'desc');
      break;
    case 'runs':
      query = query.orderBy('runs', 'desc');
      break;
    case 'name':
      break;
  }
  return query
    .orderBy(shownName)
    .orderBy('tags.id', 'asc')
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/** How many live tags the table's filter matches, across every page. */
export async function countWorkspaceTags(
  executor: DatabaseExecutor,
  input: TagTableScope,
) {
  const { total } = await liveTags(executor, input)
    .select((expression) => expression.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

/**
 * The workspace's live tags, one keyset page, ordered by slug rather than by
 * creation, because seeding writes all five in one statement and their
 * generated ids carry no meaningful order. Slug order also groups the intent
 * labels ahead of the stage labels. The live-slug unique index serves both
 * the scope filter and the keyset. What agents read through `tags_list`.
 */
export function listWorkspaceTagsPage(
  executor: DatabaseExecutor,
  input: TagScope & {
    cursor?: TextIdCursor;
    limit: number;
  },
): Promise<TagUsageRow[]> {
  let query = tagsWithUsage(executor, input);
  const cursor = input.cursor;
  if (cursor) {
    query = query.where((expression) =>
      expression.or([
        expression('tags.slug', '>', cursor.key),
        expression.and([
          expression('tags.slug', '=', cursor.key),
          expression('tags.id', '>', cursor.id),
        ]),
      ]),
    );
  }
  return query
    .orderBy('tags.slug', 'asc')
    .orderBy('tags.id', 'asc')
    .limit(input.limit)
    .execute();
}

/** The workspace's live tags among these ids, read by id. */
export function findLiveTagNames(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; ids: readonly string[] },
): Promise<Pick<TagRow, 'id' | 'name'>[]> {
  return executor
    .selectFrom('tags')
    .select(['id', 'name'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', input.ids)
    .execute();
}

export function insertWorkspaceTag(
  executor: DatabaseExecutor,
  input: { orgId: string; workspaceId: string; slug: string; name: string },
): Promise<TagRow> {
  return executor
    .insertInto('tags')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      slug: input.slug,
      name: input.name,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A rename writes the name and the slug derived from it together. */
export function updateUndeletedTag(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    tagId: string;
    slug: string;
    name: string;
    now: Date;
  },
): Promise<TagRow | undefined> {
  return executor
    .updateTable('tags')
    .set({ slug: input.slug, name: input.name, updated_at: input.now })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.tagId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}

export function softDeleteTag(
  executor: DatabaseExecutor,
  input: {
    orgId: string;
    workspaceId: string;
    tagId: string;
    fields: { deleted_at: Date; deleted_by: string; updated_at: Date };
  },
): Promise<TagRow | undefined> {
  return executor
    .updateTable('tags')
    .set(input.fields)
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.tagId)
    .where('deleted_at', 'is', null)
    .returningAll()
    .executeTakeFirst();
}
