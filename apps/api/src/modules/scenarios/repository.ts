import type { ScenarioKind, SimulationSurface } from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/invariant-violation-error.js';
import {
  PAGE_SIZE,
  readInPages,
  versionInUseOf,
} from '../workflows/repository.js';

/**
 * The scenarios tables, and the topics generation reads and creates. Every
 * read and write carries both scope ids.
 */

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Makes one workspace's scenario stores go one after another until the
 * transaction ends, so a store's check of which workflows and topics already
 * have a scenario still holds when it writes. Generation's per-workspace
 * concurrency already keeps two stores apart while Inngest waits on them;
 * this holds when an attempt Inngest gave up on is still running as its
 * retry starts. Only scenario stores take it.
 */
export async function lockScenarioStore(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`scenario-store:${scope.orgId}:${scope.workspaceId}`}, 0))`.execute(
    executor,
  );
}

/** The live topics with these names, compared case-insensitively, by lower-cased name. */
export async function findTopicsByNames(
  executor: DatabaseExecutor,
  scope: Scope,
  names: readonly string[],
): Promise<Map<string, string>> {
  const lowered = [...new Set(names.map((name) => name.trim().toLowerCase()))];
  if (lowered.length === 0) return new Map();
  const rows = await executor
    .selectFrom('topics')
    .select(['id', sql<string>`lower(name)`.as('lowered')])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where(sql<string>`lower(name)`, 'in', lowered)
    .execute();
  return new Map(rows.map(({ id, lowered: name }) => [name, id]));
}

/** Topics generation created: no person as their creator. Returns ids by lower-cased name. */
export async function insertGeneratedTopics(
  executor: DatabaseExecutor,
  scope: Scope,
  topics: readonly { readonly name: string; readonly description: string }[],
): Promise<Map<string, string>> {
  if (topics.length === 0) return new Map();
  const rows = await executor
    .insertInto('topics')
    .values(
      topics.map((topic) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        name: topic.name.trim(),
        description:
          topic.description.trim() === '' ? null : topic.description.trim(),
        created_by: null,
      })),
    )
    .returning(['id', 'name'])
    .execute();
  return new Map(rows.map(({ id, name }) => [name.toLowerCase(), id]));
}

/** A live scenario as the mix keys it (`slotKeyOf`). */
export interface LiveScenarioSlot {
  readonly productKey: string;
  readonly workflowId: string | null;
  readonly kind: ScenarioKind;
  readonly competitorKey: string | null;
  readonly situationKey: string | null;
  readonly heldOut: boolean;
}

/** Every live scenario, as the mix reads what already holds an ask. */
export async function listLiveScenarioSlots(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<LiveScenarioSlot[]> {
  const rows = await readInPages(
    (afterId) => {
      let query = executor
        .selectFrom('scenarios')
        .select([
          'id',
          'product_key',
          'workflow_id',
          'kind',
          'competitor_key',
          'situation_key',
          'held_out',
        ])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('deleted_at', 'is', null)
        // The first new-mix store archives these: they hold no place.
        .where(
          'id',
          'not in',
          oldGenerated(executor, scope).select('scenarios.id'),
        );
      if (afterId !== undefined) query = query.where('id', '>', afterId);
      return query.orderBy('id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
  return rows.map((row) => ({
    productKey: row.product_key,
    workflowId: row.workflow_id,
    kind: row.kind,
    competitorKey: row.competitor_key,
    situationKey: row.situation_key,
    heldOut: row.held_out,
  }));
}

/**
 * The old pipeline's generated scenarios no person touched: generation made
 * them (`created_by` null), they have no place in the mix (`rank` null, which
 * the mix always writes), they are live, and no person wrote a version of
 * them. The first new-mix store archives exactly these, and the running
 * count leaves them out, so the count starts from the new mix whichever of
 * generation and discovery reads it first.
 */
function oldGenerated(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('scenarios')
    .where('scenarios.org_id', '=', scope.orgId)
    .where('scenarios.workspace_id', '=', scope.workspaceId)
    .where('scenarios.deleted_at', 'is', null)
    .where('scenarios.created_by', 'is', null)
    .where('scenarios.rank', 'is', null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('scenario_versions as edit')
            .select('edit.id')
            .whereRef('edit.org_id', '=', 'scenarios.org_id')
            .whereRef('edit.workspace_id', '=', 'scenarios.workspace_id')
            .whereRef('edit.scenario_id', '=', 'scenarios.id')
            .where('edit.created_by', 'is not', null),
        ),
      ),
    );
}

/**
 * Archives the old pipeline's generated scenarios (`oldGenerated`) in one
 * statement, with generation as the deleter (`deleted_by` null). Their runs
 * and history stay; the schedule and "run now" skip a deleted scenario.
 */
export async function archiveOldGenerated(
  executor: DatabaseExecutor,
  scope: Scope,
  fields: { deleted_at: Date; deleted_by: null; updated_at: Date },
): Promise<string[]> {
  const ids = (
    await oldGenerated(executor, scope).select('scenarios.id').execute()
  ).map(({ id }) => id);
  if (ids.length === 0) return [];
  await executor
    .updateTable('scenarios')
    .set(fields)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('id', 'in', ids)
    .execute();
  return ids;
}

/**
 * The workspace's account surfaces (web apps and sign-up surfaces) as
 * `<kind>:<key>`, oldest first: which account was found first decides which
 * keeps a line's `<line>/getting-started` workflow.
 */
export async function listAccountOrder(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string[]> {
  const rows = await executor
    .selectFrom('brand_entities')
    .select(['kind', 'key'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('kind', 'in', ['web_app', 'sign_up'])
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  return rows.map(({ kind, key }) => `${kind}:${key}`);
}

/** A live workflow as the mix reads it: its place, who made it, and its content in use. */
export interface MixWorkflowRow {
  readonly id: string;
  readonly productKey: string;
  readonly capabilityKey: string | null;
  readonly surface: SimulationSurface | null;
  readonly byPerson: boolean;
  /** A person added or moved it, or wrote one of its versions. */
  readonly personEdited: boolean;
  readonly title: string;
  /** The version in use's content, or undefined when none is in use. */
  readonly content: unknown;
  /**
   * The application a run of this workflow starts in (the version in use's
   * starter), or null when it starts in none.
   */
  readonly starter: {
    readonly description: string;
    readonly frameworks: readonly string[];
  } | null;
}

export async function listMixWorkflows(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<MixWorkflowRow[]> {
  const rows = await readInPages(
    (afterId) => {
      let query = executor
        .selectFrom('workflows')
        .leftJoinLateral(
          (eb) =>
            versionInUseOf(eb, 'workflows')
              .select(['in_use.content', 'in_use.starter_repository_id'])
              .as('in_use'),
          (join) => join.onTrue(),
        )
        // Starters are shared by every workspace: no tenant columns.
        .leftJoin(
          'simulation_starter_repositories as starter',
          'starter.id',
          'in_use.starter_repository_id',
        )
        .select([
          'starter.display_name as starter_name',
          'starter.frameworks as starter_frameworks',
          'workflows.id',
          'workflows.product_key',
          'workflows.capability_key',
          'workflows.surface',
          'workflows.created_by',
          'workflows.title',
          'in_use.content',
        ])
        .select((eb) =>
          eb
            .exists(
              eb
                .selectFrom('workflow_versions as by_person')
                .select('by_person.id')
                .whereRef('by_person.org_id', '=', 'workflows.org_id')
                .whereRef(
                  'by_person.workspace_id',
                  '=',
                  'workflows.workspace_id',
                )
                .whereRef('by_person.workflow_id', '=', 'workflows.id')
                .where('by_person.created_by', 'is not', null),
            )
            .as('person_version'),
        )
        .where('workflows.org_id', '=', scope.orgId)
        .where('workflows.workspace_id', '=', scope.workspaceId)
        .where('workflows.deleted_at', 'is', null);
      if (afterId !== undefined)
        query = query.where('workflows.id', '>', afterId);
      return query.orderBy('workflows.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
  return rows.map((row) => ({
    id: row.id,
    productKey: row.product_key,
    capabilityKey: row.capability_key,
    surface: row.surface,
    byPerson: row.created_by !== null,
    personEdited: row.created_by !== null || Boolean(row.person_version),
    title: row.title,
    content: row.content ?? undefined,
    // Both columns come from the one joined starter: present together or not at all.
    starter:
      row.starter_name === null || row.starter_frameworks === null
        ? null
        : {
            description: row.starter_name,
            frameworks: row.starter_frameworks,
          },
  }));
}

export interface NewScenario {
  readonly productKey: string;
  readonly workflowId: string | null;
  readonly topicId: string;
  readonly kind: ScenarioKind;
  readonly competitorKey: string | null;
  readonly askText: string;
  readonly model: string;
  /** The slot's position in the mix at this generation. */
  readonly rank: number;
  readonly situationKey: string | null;
  /** The cited wording's first http(s) source, else null. */
  readonly sourceUrl: string | null;
  /** Live tags of the workspace the ask is filed under; nobody chose them. */
  readonly tagIds: readonly string[];
}

/**
 * Generated scenarios, their first versions and the agent/models each runs
 * on: one statement each. The schedule pairs a scenario only with the
 * agent/models it links, so a scenario with none never runs.
 */
export async function insertGeneratedScenarios(
  executor: DatabaseExecutor,
  scope: Scope,
  rows: readonly NewScenario[],
  agentModelIds: readonly string[],
): Promise<void> {
  if (rows.length === 0) return;
  const ids = await executor
    .selectFrom(sql<{ n: number }>`generate_series(1, ${rows.length})`.as('n'))
    .select(sql<string>`uuidv7()`.as('id'))
    .execute();
  const withIds = rows.map((row, index) => {
    const id = ids[index]?.id;
    if (id === undefined)
      throw new InvariantViolationError(
        'uuidv7 returned fewer ids than asked for.',
      );
    return { ...row, id };
  });
  await executor
    .insertInto('scenarios')
    .values(
      withIds.map((row) => ({
        id: row.id,
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        product_key: row.productKey,
        workflow_id: row.workflowId,
        topic_id: row.topicId,
        kind: row.kind,
        competitor_key: row.competitorKey,
        rank: row.rank,
        // Every generated ask runs; only a person holds one out.
        held_out: false,
        situation_key: row.situationKey,
        created_by: null,
      })),
    )
    .execute();
  await executor
    .insertInto('scenario_versions')
    .values(
      withIds.map((row) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        scenario_id: row.id,
        version: 1,
        ask_text: row.askText.trim(),
        model: row.model,
        source_url: row.sourceUrl,
        created_by: null,
      })),
    )
    .execute();
  const tagged = withIds.flatMap((row) =>
    row.tagIds.map((tagId) => ({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      scenario_id: row.id,
      tag_id: tagId,
      created_by: null,
    })),
  );
  if (tagged.length > 0)
    await executor.insertInto('scenario_tags').values(tagged).execute();
  if (agentModelIds.length === 0) return;
  await executor
    .insertInto('scenario_agent_models')
    .values(
      withIds.flatMap((row) =>
        agentModelIds.map((agentModelId) => ({
          org_id: scope.orgId,
          workspace_id: scope.workspaceId,
          scenario_id: row.id,
          agent_model_id: agentModelId,
          created_by: null,
        })),
      ),
    )
    .execute();
}

/**
 * The workspace's live tags with these slugs, by slug. A slug an Admin
 * deleted, or renamed away from, is absent.
 */
export async function findLiveTagIdsBySlug(
  executor: DatabaseExecutor,
  scope: Scope,
  slugs: readonly string[],
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();
  const rows = await executor
    .selectFrom('tags')
    .select(['id', 'slug'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('deleted_at', 'is', null)
    .where('slug', 'in', slugs)
    .execute();
  return new Map(rows.map(({ id, slug }) => [slug, id]));
}
