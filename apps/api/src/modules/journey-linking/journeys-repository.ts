import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { DatabaseExecutor, JourneySurface } from '@agentrail/db';
import { sql } from '@agentrail/db';
import {
  JOURNEY_COUNT_CAP,
  type NormalizedJourneyFilters,
} from '@agentrail/contracts';

import { storedEventsDiagnosticOnly } from '../../adapters/raw-store/postgres-diagnostic.js';
import type { PageWindow } from '../../domain/page-number.js';
import type { HiddenJourneyWindow } from '../../domain/hidden-journey-windows.js';

/**
 * A workspace's stored journeys as its members read them, each read under
 * the organization the caller's token resolved and the workspace checked in
 * it.
 */

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

const JOURNEY_COLUMNS = [
  'id',
  'anchor_event_id',
  'entry_event_id',
  'actor_kind',
  'actor_name',
  'actor_basis',
  'actor_signed_in',
  'actor_harness',
  // Who runs the agent, where a check said: a key of its detail's identity.
  sql<
    string | null
  >`linked_journeys.detail -> 'identity' -> 'operator' ->> 'name'`.as(
    'operator',
  ),
  'events',
  'proven',
  'inferred',
  'ambiguous',
  'start_ms',
  'end_ms',
  'last_received_at',
  'first_received_at',
  // node-postgres parses the arrays it knows, and an enum's is not one.
  sql<JourneySurface[]>`surfaces::text[]`.as('surfaces'),
] as const;

interface DiagnosticRead {
  /**
   * Read `linked_journeys.diagnostic_only` rather than the stored events
   * (`JOURNEYS_DIAGNOSTIC_COLUMN`): on once the column is backfilled.
   */
  readonly diagnosticColumn: boolean;
}

/** Whether the `linked_journeys` row is MCP transport diagnostics alone. */
function diagnosticOnly(input: WorkspaceScope & DiagnosticRead) {
  return input.diagnosticColumn
    ? sql<boolean>`linked_journeys.diagnostic_only`
    : storedEventsDiagnosticOnly(input);
}

interface HiddenRead {
  /** Spans of `first_received_at` billing hides (`readHiddenJourneyWindows`). */
  readonly hiddenWindows?: readonly HiddenJourneyWindow[];
}

/** The workspace's journeys these filters match, in no order. */
function matchingJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    DiagnosticRead &
    HiddenRead & { readonly filters: NormalizedJourneyFilters },
) {
  let query = executor
    .selectFrom('linked_journeys')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId);
  for (const window of input.hiddenWindows ?? [])
    query = query.where((eb) =>
      eb.or([
        eb('first_received_at', 'is', null),
        eb('first_received_at', '<', window.from),
        eb('first_received_at', '>=', window.to),
      ]),
    );
  const filters = input.filters;
  query = query.where(
    diagnosticOnly(input),
    '=',
    filters.activity === 'diagnostics',
  );
  // Crawlers do nobody's task: only a list that names them gets them.
  query =
    filters.who.length > 0
      ? query.where('actor_kind', 'in', filters.who)
      : query.where('actor_kind', '<>', 'crawler');
  if (filters.identity.length > 0) {
    const named = filters.identity.filter((identity) => identity !== 'none');
    query = query.where((eb) =>
      eb.or([
        ...(named.length > 0 ? [eb('actor_basis', 'in', named)] : []),
        ...(filters.identity.includes('none')
          ? [eb('actor_basis', 'is', null)]
          : []),
      ]),
    );
  }
  if (filters.surfaces.length > 0)
    query = query.where(
      sql<boolean>`surfaces::text[] && ${filters.surfaces}::text[]`,
    );
  if (filters.evidence.length > 0) {
    // A diagnostic storage anchor is not membership evidence.
    query = query.where(sql<boolean>`${filters.activity === 'journeys'}`);
    query = query.where((eb) =>
      eb.or(
        filters.evidence.map((evidence) => {
          if (evidence === 'has_inferred') return eb('inferred', '>', 0);
          if (evidence === 'has_ambiguous') return eb('ambiguous', '>', 0);
          return eb.and([eb('inferred', '=', 0), eb('ambiguous', '=', 0)]);
        }),
      ),
    );
  }
  if (filters.from !== null)
    query = query.where('last_received_at', '>=', new Date(filters.from));
  if (filters.to !== null)
    query = query.where('last_received_at', '<', new Date(filters.to));
  if (filters.minSteps !== null)
    query = query.where('events', '>=', filters.minSteps);
  if (filters.maxSteps !== null)
    query = query.where('events', '<=', filters.maxSteps);
  if (filters.minDuration !== null)
    query = query.where(
      sql<number>`end_ms - start_ms`,
      '>=',
      filters.minDuration * 1000,
    );
  // A case-folded prefix of the two columns with an index for one. Anything
  // wider reads every row of the workspace on every page and every count.
  if (filters.q !== '') {
    const prefix = `${filters.q.replace(/[\\%_]/gu, '\\$&')}%`;
    query = query.where((eb) =>
      eb.or([
        eb(sql<string>`lower(id)`, 'like', prefix),
        eb(sql<string>`lower(actor_name)`, 'like', prefix),
      ]),
    );
  }
  return query;
}

/**
 * One numbered page of the workspace's journeys, the one that last received
 * first; the id breaks a tie in receive time, so pages never overlap. Its
 * count reads the same `matchingJourneys`.
 */
export function listWorkspaceJourneysPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    DiagnosticRead &
    HiddenRead &
    PageWindow & { readonly filters: NormalizedJourneyFilters },
) {
  return matchingJourneys(executor, input)
    .select([...JOURNEY_COLUMNS, diagnosticOnly(input).as('diagnostic')])
    .orderBy('last_received_at', 'desc')
    .orderBy('id', 'desc')
    .limit(input.limit)
    .offset(input.offset)
    .execute();
}

/**
 * How many of the workspace's journeys these filters match, up to one past
 * the cap, on every page: journeys are written by ingest at volume, and
 * reading on past the cap would cost a whole workspace on every page for an
 * answer nobody needs exactly. The table offers pages only up to the cap.
 */
export async function countWorkspaceJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    DiagnosticRead &
    HiddenRead & { readonly filters: NormalizedJourneyFilters },
) {
  const { total } = await executor
    .selectFrom(
      matchingJourneys(executor, input)
        .select('id')
        .limit(JOURNEY_COUNT_CAP + 1)
        .as('matching'),
    )
    .select((eb) => eb.fn.countAll<string>().as('total'))
    .executeTakeFirstOrThrow();
  return Number(total);
}

export function findWorkspaceJourney(
  executor: DatabaseExecutor,
  input: WorkspaceScope & DiagnosticRead & { readonly journeyId: string },
) {
  return executor
    .selectFrom('linked_journeys')
    .select([
      ...JOURNEY_COLUMNS,
      'anchor_basis',
      'run_id',
      diagnosticOnly(input).as('diagnostic'),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.journeyId)
    .executeTakeFirst();
}

/** These journeys' list columns with their run and model, by id, in no order. */
export function findWorkspaceJourneyHeads(
  executor: DatabaseExecutor,
  input: WorkspaceScope & DiagnosticRead & { readonly ids: readonly string[] },
) {
  return executor
    .selectFrom('linked_journeys')
    .select([
      ...JOURNEY_COLUMNS,
      'run_id',
      'actor_model',
      diagnosticOnly(input).as('diagnostic'),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.ids}::text[])`)
    .execute();
}

/** The journey that holds this event now: one at most, by its primary key. */
export function findJourneyHoldingEvent(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventId: string },
) {
  return executor
    .selectFrom('linked_journey_members')
    .select('journey_id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', input.eventId)
    .executeTakeFirst();
}

/**
 * The part of a journey's stored `detail` that these steps touch, in its
 * stored shape: everything else stays in the database. Undefined once a later
 * run has replaced the journey.
 */
export async function findJourneyStepDetail(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly journeyId: string;
    readonly runId: string;
    readonly eventIds: readonly string[];
  },
) {
  const ids = sql`${input.eventIds}::text[]`;
  const { rows } = await sql<{ detail: unknown }>`
    with stored as materialized (
      select detail #> '{journey,id}' as id,
        detail #> '{journey,anchor}' as anchor,
        detail #> '{journey,events}' as members,
        detail #> '{journey,order,edges}' as edges,
        detail -> 'links' as links,
        detail -> 'ambiguities' as ambiguities,
        detail -> 'clockOffsets' as offsets,
        detail -> 'drivers' as drivers
      from linked_journeys
      where org_id = ${input.orgId}
        and workspace_id = ${input.workspaceId}
        and id = ${input.journeyId}
        and run_id = ${input.runId}
    )
    select jsonb_build_object(
      'journey', jsonb_build_object(
        'id', stored.id,
        'anchor', stored.anchor,
        'events', (
          select coalesce(jsonb_agg(item.value), '[]'::jsonb)
          from jsonb_array_elements(stored.members) item
          where item.value ->> 'eventId' = any(${ids})
        ),
        'order', jsonb_build_object(
          'layers', '[]'::jsonb,
          'edges', (
            select coalesce(jsonb_agg(item.value), '[]'::jsonb)
            from jsonb_array_elements(stored.edges) item
            where item.value ->> 'from' = any(${ids})
              or item.value ->> 'to' = any(${ids})
          )
        )
      ),
      'links', (
        select coalesce(jsonb_agg(item.value), '[]'::jsonb)
        from jsonb_array_elements(stored.links) item
        where item.value ->> 'from' = any(${ids})
          or item.value ->> 'to' = any(${ids})
      ),
      'ambiguities', (
        select coalesce(jsonb_agg(item.value), '[]'::jsonb)
        from jsonb_array_elements(stored.ambiguities) item
        where item.value ->> 'eventId' = any(${ids})
      ),
      -- Every offset: the caller keeps those of the page's events'
      -- instances, from the events it reads beside this.
      'clockOffsets', coalesce(stored.offsets, '[]'::jsonb)
    ) || case
      when stored.drivers is null then '{}'::jsonb
      else jsonb_build_object('drivers', (
        select coalesce(jsonb_agg(item.value), '[]'::jsonb)
        from jsonb_array_elements(stored.drivers) item
        where item.value ->> 'eventId' = any(${ids})
      ))
    end as detail
    from stored
  `.execute(executor);
  return rows[0]?.detail;
}

/** Of these events, the ones in this journey. */
export function findJourneyMembers(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly journeyId: string;
    readonly eventIds: readonly string[];
  },
) {
  return executor
    .selectFrom('linked_journey_members')
    .select('event_id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('journey_id', '=', input.journeyId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .execute();
}

/**
 * The run that stored a journey; undefined once raw retention has deleted it,
 * which it does 90 days after the run finished when no row in PostgreSQL
 * names it any more: a `clickhouse_settled` journey ClickHouse keeps for 13
 * months outlives its run there.
 */
export function findWorkspaceJourneyRun(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly runId: string },
) {
  return executor
    .selectFrom('journey_linking_runs')
    .select('finished_at')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.runId)
    .executeTakeFirst();
}

export function findAccessibleJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly ids: readonly string[] },
) {
  return executor
    .selectFrom('linked_journeys')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.ids}::text[])`)
    .execute();
}

/** Exact totals over the same predicate as the journeys list. */
export function summarizeWorkspaceJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    DiagnosticRead &
    HiddenRead & { readonly filters: NormalizedJourneyFilters },
) {
  return matchingJourneys(executor, input)
    .select([
      sql<string>`count(*)`.as('total'),
      sql<string>`count(*) filter (where actor_kind = 'agent')`.as('agents'),
      sql<string>`count(*) filter (where ${input.filters.activity === 'journeys'} and inferred = 0 and ambiguous = 0)`.as(
        'allProven',
      ),
      sql<string>`count(*) filter (where ${input.filters.activity === 'journeys'} and inferred > 0)`.as(
        'withInferred',
      ),
      sql<string>`count(*) filter (where ${input.filters.activity === 'journeys'} and ambiguous > 0)`.as(
        'withAmbiguous',
      ),
    ])
    .executeTakeFirstOrThrow();
}
/** A journey counts once per surface it touched; surfaces are not a funnel. */
export function summarizeJourneySurfaces(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    DiagnosticRead &
    HiddenRead & { readonly filters: NormalizedJourneyFilters },
) {
  return executor
    .selectFrom(
      matchingJourneys(executor, input)
        .select(sql<JourneySurface>`unnest(surfaces)`.as('surface'))
        .as('observed'),
    )
    .select(['surface', sql<string>`count(*)`.as('journeys')])
    .groupBy('surface')
    .orderBy('journeys', 'desc')
    .orderBy('surface')
    .execute();
}

/**
 * When the workspace first entered `clickhouse`, from which its crawler
 * visits are no journeys; null for one that never has.
 */
export async function findClickHouseEnteredAt(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
): Promise<Date | null> {
  const row = await executor
    .selectFrom('workspaces')
    .select(pipelineStorage(executor).enteredAt.as('enteredAt'))
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
  return row?.enteredAt ?? null;
}
