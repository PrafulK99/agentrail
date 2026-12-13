/**
 * The recommendations table's queries. Every query carries both scope predicates. Runs,
 * judgments, workflows and vault reads are not here: Analytics, workflows and
 * the Brand Vault own them.
 */
import {
  recommendationEditSchema,
  recommendationLastPassSchema,
  recommendationObservationsSchema,
  recommendationStatusSetBySchema,
  recommendationTruthSchema,
  type RecommendationEdit,
  type RecommendationStatus,
  type RecommendationStatusSetBy,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import {
  collapseRows,
  type RecommendationUpsert,
  type StoredRecommendation,
} from './pass.js';
import { choicePlace } from './places.js';
import { LIVE_RECOMMENDATION_SCENARIO, SHOWN } from './visibility.js';

export interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Whether the workspace is undeleted in an active organization, holding its
 * row against deletion until the transaction ends.
 */
export async function lockLiveWorkspace(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select('workspaces.id')
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .forShare('workspaces')
    .executeTakeFirst();
  return row !== undefined;
}

const STORED_COLUMNS = [
  'id',
  'what_happened',
  'place',
  'scenario_id',
  'stage',
  'surface',
  'cause',
  'truth',
  'status',
  'status_changed_at',
  'first_seen_at',
  'last_seen_at',
  'last_pass',
  'observations',
] as const;

/** The workspace's rows, with what the pass needs of each. */
export async function listRows(
  executor: DatabaseExecutor,
  scope: Scope,
  options?: {
    readonly lock?: boolean;
    /** A Recheck reads its current owner even if the scenario was deleted. */
    readonly testId?: string;
  },
): Promise<StoredRecommendation[]> {
  let query = executor
    .selectFrom('recommendations')
    .select(STORED_COLUMNS)
    .select(
      sql<string | null>`case
      when scenario_id is not null and place not like 'product:%' then (
        select r.product_key
        from jsonb_array_elements(recommendations.observations) as o(value)
        join simulation_runs r on r.id = (o.value->>'runId')::uuid
          and r.org_id = recommendations.org_id
          and r.workspace_id = recommendations.workspace_id
        join scenario_versions sv on sv.id = r.scenario_version_id
          and sv.org_id = r.org_id and sv.workspace_id = r.workspace_id
          and sv.scenario_id = recommendations.scenario_id
        order by r.ended_at desc nulls last, r.id desc
        limit 1
      ) end`.as('legacy_product_key'),
    )
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
  const testId = options?.testId;
  query =
    testId === undefined
      ? query.where(LIVE_RECOMMENDATION_SCENARIO)
      : query.where('id', '=', recommendationForTest(executor, scope, testId));
  if (options?.lock) query = query.orderBy('id').forNoKeyUpdate();
  const rows = await query.execute();
  const parsed: StoredRecommendation[] = rows.map((row) => ({
    id: row.id,
    key: {
      whatHappened: row.what_happened,
      place:
        row.legacy_product_key === null
          ? row.place
          : choicePlace(row.legacy_product_key),
      scenarioId: row.scenario_id,
    },
    ...(row.legacy_product_key === null ? {} : { legacyPlace: row.place }),
    stage: row.stage,
    surface: row.surface,
    cause: row.cause,
    truth:
      row.truth === null ? null : recommendationTruthSchema.parse(row.truth),
    status: row.status,
    statusChangedAt: row.status_changed_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    lastPass: recommendationLastPassSchema.parse(row.last_pass),
    observations: recommendationObservationsSchema.parse(row.observations),
  }));
  return testId === undefined ? collapseRows(parsed) : parsed;
}

/**
 * Convert legacy keys and upsert the pass in the caller's transaction. A stored key keeps
 * its earliest sighting, status and cause once set (`coalesce`): the cause is
 * decided once. Each document is parsed with the contract first.
 * Returns the ids of the rows it raised (inserted, not updated).
 */
export async function upsertRows(
  executor: DatabaseExecutor,
  scope: Scope,
  upserts: readonly RecommendationUpsert[],
  now: Date,
): Promise<string[]> {
  if (upserts.length === 0) return [];
  const superseded = upserts.flatMap((row) => row.superseded ?? []);
  if (superseded.length > 0) {
    // Keep the tests and their runs when the owning duplicate is removed.
    await sql`update simulation_tests t set recommendation_id = v.kept
      from (values ${sql.join(superseded.map(({ id, kept }) => sql`(${id}::uuid, ${kept}::uuid)`))}) as v(id, kept)
      where t.org_id = ${scope.orgId} and t.workspace_id = ${scope.workspaceId}
        and t.recommendation_id = v.id`.execute(executor);
    await executor
      .deleteFrom('recommendations')
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where(
        'id',
        'in',
        superseded.map((row) => row.id),
      )
      .execute();
  }
  const legacy = upserts.flatMap((row) =>
    row.legacyId === undefined
      ? []
      : [sql`(${row.legacyId}::uuid, ${row.key.place}::text)`],
  );
  if (legacy.length > 0)
    await sql`update recommendations r set place = v.place
      from (values ${sql.join(legacy)}) as v(id, place)
      where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
        and r.id = v.id`.execute(executor);
  const rows = await executor
    .insertInto('recommendations')
    .values(
      upserts.map((upsert) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        what_happened: upsert.key.whatHappened,
        place: upsert.key.place,
        scenario_id: upsert.key.scenarioId,
        stage: upsert.stage,
        surface: upsert.surface,
        cause: upsert.cause,
        truth:
          upsert.truth === null
            ? null
            : JSON.stringify(recommendationTruthSchema.parse(upsert.truth)),
        first_seen_at: upsert.firstSeenAt,
        last_seen_at: upsert.lastSeenAt,
        last_pass: JSON.stringify(
          recommendationLastPassSchema.parse(upsert.lastPass),
        ),
        observations: JSON.stringify(
          recommendationObservationsSchema.parse(upsert.observations),
        ),
        status_set_by: JSON.stringify(
          recommendationStatusSetBySchema.parse({
            by: 'pass',
            runIds: upsert.hitRunIds,
          }),
        ),
        status_changed_at: now,
        updated_at: now,
      })),
    )
    .onConflict((oc) =>
      oc
        .expression(
          sql`org_id, workspace_id, what_happened, md5(place), scenario_id`,
        )
        .doUpdateSet((eb) => ({
          stage: eb.ref('excluded.stage'),
          surface: eb.ref('excluded.surface'),
          cause: sql`coalesce(recommendations.cause, excluded.cause)`,
          truth: eb.ref('excluded.truth'),
          first_seen_at: sql<Date>`least(recommendations.first_seen_at, excluded.first_seen_at)`,
          last_seen_at: eb.ref('excluded.last_seen_at'),
          last_pass: eb.ref('excluded.last_pass'),
          observations: eb.ref('excluded.observations'),
          updated_at: eb.ref('excluded.updated_at'),
        })),
    )
    // xmax is 0 on a row this statement inserted, set on one it updated.
    .returning(['id', sql<boolean>`xmax = 0`.as('inserted')])
    .execute();
  return rows.filter((row) => row.inserted).map((row) => row.id);
}

/**
 * A status change from the expected current status: the shared lifecycle
 * field set, what set it, and came back. Returns whether the row was in the
 * expected status.
 */
export async function changeStatus(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly id: string;
    readonly expected: readonly RecommendationStatus[];
    readonly fields: {
      readonly status: RecommendationStatus;
      readonly status_changed_at: Date;
      readonly status_changed_by: string | null;
      readonly updated_at: Date;
    };
    readonly setBy: RecommendationStatusSetBy;
    readonly cameBack: boolean;
    readonly mutedReason: string | null;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('recommendations')
    .set({
      ...input.fields,
      status_set_by: JSON.stringify(
        recommendationStatusSetBySchema.parse(input.setBy),
      ),
      came_back: input.cameBack,
      muted_reason: input.mutedReason,
    })
    .where('id', '=', input.id)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('status', 'in', input.expected)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * The pass's status changes in one statement, each from the status the pass
 * listed: the shared lifecycle field set (the same time and actor for every
 * row), what set it, and came back. Returns the rows it changed, with the
 * status each changed from; a row a person changed meanwhile is not among
 * them.
 */
export async function changeStatusesByPass(
  executor: DatabaseExecutor,
  scope: Scope,
  changes: readonly {
    readonly id: string;
    readonly from: RecommendationStatus;
    readonly fields: {
      readonly status: RecommendationStatus;
      readonly status_changed_at: Date;
      readonly status_changed_by: string | null;
      readonly updated_at: Date;
    };
    readonly setBy: RecommendationStatusSetBy;
    readonly cameBack: boolean;
  }[],
): Promise<
  { id: string; from: RecommendationStatus; to: RecommendationStatus }[]
> {
  const [first] = changes;
  if (first === undefined) return [];
  const values = sql.join(
    changes.map(
      (change) =>
        sql`(${change.id}::uuid, ${change.from}::recommendation_status,
          ${change.fields.status}::recommendation_status,
          ${JSON.stringify(recommendationStatusSetBySchema.parse(change.setBy))}::jsonb,
          ${change.cameBack}::boolean)`,
    ),
  );
  const { rows } = await sql<{
    id: string;
    from: RecommendationStatus;
    to: RecommendationStatus;
  }>`
    update recommendations r set
      status = v.status,
      status_set_by = v.set_by,
      came_back = v.came_back,
      muted_reason = null,
      status_changed_at = ${first.fields.status_changed_at},
      status_changed_by = ${first.fields.status_changed_by}::uuid,
      updated_at = ${first.fields.updated_at}
    from (values ${values}) as v(id, from_status, status, set_by, came_back)
    where r.id = v.id and r.org_id = ${scope.orgId}
      and r.workspace_id = ${scope.workspaceId}
      and r.status = v.from_status
    returning r.id, v.from_status as "from", v.status as "to"`.execute(
    executor,
  );
  return rows;
}

const READ_COLUMNS = [
  'id',
  'what_happened',
  'place',
  'scenario_id',
  'stage',
  'surface',
  'cause',
  'truth',
  'status',
  'came_back',
  'muted_reason',
  'last_seen_at',
  'first_seen_at',
  'last_pass',
  'observations',
  'edit',
  'place_changed_at',
] as const;

/** One shown row by id, both predicates. */
export function readRecommendation(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('recommendations')
    .select(READ_COLUMNS)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where(SHOWN)
    .where(LIVE_RECOMMENDATION_SCENARIO)
    .executeTakeFirst();
}

export type RecommendationRow = NonNullable<
  Awaited<ReturnType<typeof readRecommendation>>
>;

/** The visibility boundary shared by the list and the navigation badge. */
function visibleRecommendations(executor: DatabaseExecutor, scope: Scope) {
  return executor
    .selectFrom('recommendations')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(SHOWN)
    .where(LIVE_RECOMMENDATION_SCENARIO);
}

export async function countOpenRecommendations(
  executor: DatabaseExecutor,
  scope: Scope,
) {
  const { count } = await visibleRecommendations(executor, scope)
    .where('status', '=', 'open')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .executeTakeFirstOrThrow();
  return Number(count);
}

/** The scoped candidates for display-text search and cross-facet counts. */
export function listVisibleRecommendations(
  executor: DatabaseExecutor,
  scope: Scope,
  cursor: TimestampIdCursor | undefined,
) {
  return visibleRecommendations(executor, scope)
    .select(READ_COLUMNS)
    .select((eb) =>
      cursor === undefined
        ? eb.lit(true).as('after_cursor')
        : eb
            .or([
              eb('first_seen_at', '<', cursor.createdAt),
              eb.and([
                eb('first_seen_at', '=', cursor.createdAt),
                eb('id', '<', cursor.id),
              ]),
            ])
            .as('after_cursor'),
    )
    .orderBy('first_seen_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
}

/** One shown row's status, locked for a person's status change. */
export function lockRecommendationStatus(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('recommendations')
    .select(['id', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where(SHOWN)
    .where(LIVE_RECOMMENDATION_SCENARIO)
    .forUpdate()
    .executeTakeFirst();
}

/** The scenarios' kinds, by id: a named ask's competitor pick is a switch. */
export async function readScenarioMeta(
  executor: DatabaseExecutor,
  scope: Scope,
  scenarioIds: readonly string[],
): Promise<
  Map<string, { readonly kind: 'head_to_head' | 'named' | 'not_named' }>
> {
  if (scenarioIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('scenarios')
    .select(['id', 'kind'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', scenarioIds)
    .execute();
  return new Map(rows.map((row) => [row.id, { kind: row.kind }]));
}

/**
 * The exact scenario version and ask text behind stored observation runs,
 * so quiet proof and legacy read fallbacks stay tied to the evidence version.
 */
export async function readRunEvidenceVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<
  Map<
    string,
    {
      readonly scenarioVersionId: string;
      readonly workflowVersionId: string | null;
      readonly askText: string;
      readonly endedAt: Date | null;
    }
  >
> {
  if (runIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('simulation_runs as r')
    .innerJoin('scenario_versions as v', (join) =>
      join
        .onRef('v.org_id', '=', 'r.org_id')
        .onRef('v.workspace_id', '=', 'r.workspace_id')
        .onRef('v.id', '=', 'r.scenario_version_id'),
    )
    .select([
      'r.id as runId',
      'v.id as scenarioVersionId',
      'r.workflow_version_id as workflowVersionId',
      'v.ask_text as askText',
      'r.ended_at as endedAt',
    ])
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.id', 'in', runIds)
    .execute();
  return new Map(
    rows.map((row) => [
      row.runId,
      {
        scenarioVersionId: row.scenarioVersionId,
        workflowVersionId: row.workflowVersionId,
        askText: row.askText,
        endedAt: row.endedAt,
      },
    ]),
  );
}

/** Read exact scenario versions behind hitting or stored evidence runs. */
export async function readTruthAsks(
  executor: DatabaseExecutor,
  scope: Scope,
  versionIds: readonly string[],
) {
  if (versionIds.length === 0) return [];
  return executor
    .selectFrom('scenarios as s')
    .innerJoin('scenario_versions as v', (join) =>
      join
        .onRef('v.org_id', '=', 's.org_id')
        .onRef('v.workspace_id', '=', 's.workspace_id')
        .onRef('v.scenario_id', '=', 's.id'),
    )
    .leftJoin('workflows as w', (join) =>
      join
        .onRef('w.org_id', '=', 's.org_id')
        .onRef('w.workspace_id', '=', 's.workspace_id')
        .onRef('w.id', '=', 's.workflow_id'),
    )
    .select([
      's.id as scenarioId',
      's.product_key as productKey',
      'v.id as scenarioVersionId',
      'v.ask_text as askText',
      'w.capability_key as capabilityKey',
    ])
    .where('s.org_id', '=', scope.orgId)
    .where('s.workspace_id', '=', scope.workspaceId)
    .where('s.deleted_at', 'is', null)
    .where('v.id', 'in', versionIds)
    .execute();
}

/**
 * Each pair's name, by agent model id. The catalogue is platform data with
 * no tenant (agentrail/packages/db/AGENTS.md).
 */
export async function readPairNames(
  executor: DatabaseExecutor,
  agentModelIds: readonly string[],
): Promise<Map<string, string>> {
  if (agentModelIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('simulation_agent_models as am')
    .innerJoin('simulation_agents as a', 'a.id', 'am.agent_id')
    .select(['am.id', 'a.display_name as agent', 'am.display_name as model'])
    .where('am.id', 'in', agentModelIds)
    .execute();
  return new Map(rows.map((row) => [row.id, `${row.agent} · ${row.model}`]));
}

/**
 * One shown row locked before launching a Recheck.
 */
export function lockRecommendationForTest(
  executor: DatabaseExecutor,
  scope: Scope,
  id: string,
) {
  return executor
    .selectFrom('recommendations')
    .select(['status', 'last_pass'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', id)
    .where(SHOWN)
    .where(LIVE_RECOMMENDATION_SCENARIO)
    .forUpdate()
    .executeTakeFirst();
}

/**
 * Each recommendation's newest test, through the index on
 * `(org_id, workspace_id, recommendation_id, created_at desc)`: no pointer is
 * stored on the row (database design 4.1).
 */
export function readNewestTests(
  executor: DatabaseExecutor,
  scope: Scope,
  recommendationIds: readonly string[],
  /** Only tests of an edit (with rules), never a Recheck. */
  edits = false,
) {
  if (recommendationIds.length === 0) return Promise.resolve([]);
  let query = executor
    .selectFrom('simulation_tests')
    .select([
      'id',
      'recommendation_id',
      'plan',
      'rules',
      'result',
      'created_at',
      'ended_at',
    ])
    .distinctOn('recommendation_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('recommendation_id', 'in', recommendationIds);
  if (edits) query = query.where('rules', 'is not', null);
  return query
    .orderBy('recommendation_id')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
}

export type NewestTestRow = Awaited<ReturnType<typeof readNewestTests>>[number];

/** The active platform catalogue, matching the simulation test pair selector. */
export async function readActivePairIds(
  executor: DatabaseExecutor,
): Promise<Set<string>> {
  const rows = await executor
    .selectFrom('simulation_agent_models as model')
    .innerJoin('simulation_agents as agent', 'agent.id', 'model.agent_id')
    .select('model.id')
    .where('model.deleted_at', 'is', null)
    .where('agent.deleted_at', 'is', null)
    .where('model.provider', '<>', 'none')
    .execute();
  return new Set(rows.map(({ id }) => id));
}

/** Historical evidence still tied to a live scenario. */
export async function readActiveEvidenceRunIds(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<Set<string>> {
  if (runIds.length === 0) return new Set();
  const { rows } = await sql<{ id: string }>`
    select r.id
    from simulation_runs r
    join scenario_versions sv on sv.org_id = r.org_id
      and sv.workspace_id = r.workspace_id and sv.id = r.scenario_version_id
    join scenarios s on s.org_id = sv.org_id and s.workspace_id = sv.workspace_id
      and s.id = sv.scenario_id and s.deleted_at is null
    where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
      and r.id = any(${runIds}::uuid[])`.execute(executor);
  return new Set(rows.map(({ id }) => id));
}

function recommendationForTest(
  executor: DatabaseExecutor,
  scope: Scope,
  testId: string,
) {
  return executor
    .selectFrom('simulation_tests')
    .select('recommendation_id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', testId);
}

export async function lockRecommendationEvidence(
  executor: DatabaseExecutor,
  scope: Scope,
  testId: string,
) {
  return executor
    .selectFrom('recommendations')
    .select(['id', 'status', 'last_seen_at', 'observations'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', recommendationForTest(executor, scope, testId))
    .forNoKeyUpdate()
    .executeTakeFirst();
}

export async function recordRecheckHits(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly id: string;
    readonly lastSeenAt: Date;
    readonly now: Date;
    readonly observations: unknown;
  },
): Promise<void> {
  await executor
    .updateTable('recommendations')
    .set({
      last_seen_at: input.lastSeenAt,
      updated_at: input.now,
      observations: JSON.stringify(
        recommendationObservationsSchema.parse(input.observations),
      ),
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.id)
    .execute();
}

/**
 * The asks a test of a recommendation runs: the latest version of each
 * scenario its evidence runs ran.
 */
export async function readLatestAskVersions(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<string[]> {
  if (runIds.length === 0) return [];
  const { rows } = await sql<{ id: string }>`
    select distinct on (sv.scenario_id) latest.id
    from simulation_runs r
    join scenario_versions sv on sv.org_id = r.org_id
      and sv.workspace_id = r.workspace_id and sv.id = r.scenario_version_id
    join lateral (
      select l.id from scenario_versions l
      where l.org_id = sv.org_id and l.workspace_id = sv.workspace_id
        and l.scenario_id = sv.scenario_id
      order by l.version desc limit 1
    ) latest on true
    join scenarios s on s.org_id = sv.org_id and s.workspace_id = sv.workspace_id
      and s.id = sv.scenario_id and s.deleted_at is null
    where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
      and r.id = any(${runIds}::uuid[])
      and exists (
        select 1 from scenario_agent_models sam
        join simulation_agent_models m on m.id = sam.agent_model_id
          and m.deleted_at is null and m.provider <> 'none'
        join simulation_agents a on a.id = m.agent_id and a.deleted_at is null
        where sam.org_id = s.org_id and sam.workspace_id = s.workspace_id
          and sam.scenario_id = s.id)
    order by sv.scenario_id`.execute(executor);
  return rows.map((row) => row.id);
}

/** Stores a row's edit once every check passed; an edit is written once. */
export async function writeEdit(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly id: string;
    readonly edit: RecommendationEdit;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('recommendations')
    .set({
      edit: JSON.stringify(recommendationEditSchema.parse(input.edit)),
      updated_at: input.now,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.id)
    .where('edit', 'is', null)
    .execute();
}

/**
 * Open rows with a content edit and no page change yet, and rows with a
 * cause and no edit: what the pass's edit and page-changed steps read.
 */
export function readEditWork(
  executor: DatabaseExecutor,
  scope: Scope,
  page: {
    /** Rows with a cause and no edit too: only when an edit writer is wired. */
    readonly withEditless: boolean;
    readonly after: string | undefined;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('recommendations')
    .select([
      'id',
      'status',
      'stage',
      'cause',
      'what_happened',
      'place',
      'surface',
      'edit',
      'scenario_id',
      'observations',
      'last_pass',
      'place_changed_at',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(SHOWN)
    .where(LIVE_RECOMMENDATION_SCENARIO)
    // Only an Open row gets an edit or has its page watched.
    .where('status', '=', 'open')
    .where((eb) =>
      eb.or([
        ...(page.withEditless
          ? [
              eb.and([
                eb('edit', 'is', null),
                eb('cause', 'is not', null),
                eb('cause', '<>', 'our_environment'),
              ]),
            ]
          : []),
        eb.and([
          eb('place_changed_at', 'is', null),
          sql<boolean>`edit->>'kind' = 'content'`,
        ]),
      ]),
    );
  if (page.after !== undefined) query = query.where('id', '>', page.after);
  return query.orderBy('id').limit(page.limit).execute();
}

/** The first day a capture of an edited address differed; set once. */
export async function setPlaceChangedAt(
  executor: DatabaseExecutor,
  scope: Scope,
  changes: readonly { readonly id: string; readonly at: Date }[],
  now: Date,
): Promise<void> {
  if (changes.length === 0) return;
  await sql`
    update recommendations r set place_changed_at = changes.at, updated_at = ${now}
    from unnest(${changes.map((change) => change.id)}::uuid[],
                ${changes.map((change) => change.at)}::timestamptz[]) as changes(id, at)
    where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
      and r.id = changes.id and r.place_changed_at is null
  `.execute(executor);
}

/** The scenarios the runs ran, by run id: a use problem's asks. */
export async function readRunScenarioIds(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<string[]> {
  if (runIds.length === 0) return [];
  const rows = await executor
    .selectFrom('simulation_runs as r')
    .innerJoin('scenario_versions as sv', (join) =>
      join
        .onRef('sv.org_id', '=', 'r.org_id')
        .onRef('sv.workspace_id', '=', 'r.workspace_id')
        .onRef('sv.id', '=', 'r.scenario_version_id'),
    )
    .select('sv.scenario_id')
    .distinct()
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.id', 'in', runIds)
    .execute();
  return rows.map((row) => row.scenario_id);
}

/** The asks the runs were given: an edit never copies one in. */
export async function readRunPrompts(
  executor: DatabaseExecutor,
  scope: Scope,
  runIds: readonly string[],
): Promise<Map<string, string>> {
  if (runIds.length === 0) return new Map();
  const rows = await executor
    .selectFrom('simulation_runs')
    .select(['id', 'prompt_text'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(sql<boolean>`id = any(${runIds}::uuid[])`)
    .execute();
  return new Map(rows.map((row) => [row.id, row.prompt_text]));
}

/**
 * The pages the Brand Vault's daily change check captures for
 * recommendations: every page an Open
 * recommendation's content edit changes, so the day it changed is known, and
 * the page place of each Open use problem with a cause and no edit yet, so
 * the edit writer finds a capture of it on a later pass.
 */
/** Recommendations read at once by `readEditedAddresses`. */
const EDITED_PAGE = 100;

export async function readEditedAddresses(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string[]> {
  // Keyset pages by id (performance.md).
  const rows: { id: string; edit: unknown; place: string }[] = [];
  for (;;) {
    const after = rows.at(-1)?.id;
    let query = executor
      .selectFrom('recommendations')
      .select(['id', 'edit', 'place'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where(SHOWN)
      .where(LIVE_RECOMMENDATION_SCENARIO)
      .where('status', '=', 'open')
      .where((eb) =>
        eb.or([
          sql<boolean>`edit->>'kind' = 'content'`,
          eb.and([
            eb('edit', 'is', null),
            eb('cause', 'is not', null),
            eb('cause', '<>', 'our_environment'),
            eb('stage', '=', 'use'),
            eb('surface', 'in', ['docs', 'website']),
          ]),
        ]),
      );
    if (after !== undefined) query = query.where('id', '>', after);
    // eslint-disable-next-line no-await-in-loop -- each page starts after the last
    const page = await query.orderBy('id').limit(EDITED_PAGE).execute();
    rows.push(...page);
    if (page.length < EDITED_PAGE) break;
  }
  return rows.flatMap((row) => {
    if (row.edit === null) return [`https://${row.place}`];
    const edit = recommendationEditSchema.parse(row.edit);
    return edit.kind === 'content'
      ? edit.targets.flatMap((target) =>
          target.change === 'passages' ? [target.url] : [],
        )
      : [];
  });
}
