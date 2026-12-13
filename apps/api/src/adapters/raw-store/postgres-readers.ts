import { sql, type DatabaseExecutor } from '@agentrail/db';
import type {
  NormalizedJourneyFilters,
  PerformanceEvidence,
} from '@agentrail/contracts';

import type { TimestampTextCursor } from '../../domain/keyset-cursor.js';
import type {
  EvidenceAttempt,
  EvidenceRow,
  JourneyFactsRow,
  JourneyStepPlaceRow,
  RawEventStore,
  TextPage,
  ToolCallStepRow,
  WorkspaceScope,
} from '../../ports/raw-event-store.js';

/*
 * The other readers of the raw tables (journeys pages, the admin panel,
 * journey alerts, plugin performance, run truth, connector usage and the
 * agent tool calls backfill), as their repositories read them before the
 * store existed, using byte order for text keysets and tie breakers.
 */

/** The stored events under these ids. */
export function eventsByIds(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  eventIds: readonly string[],
) {
  return executor
    .selectFrom('journey_events')
    .select(['event_id', 'event'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('event_id', '=', sql<string>`any(${eventIds}::text[])`)
    .orderBy(sql`event_id collate "C"`)
    .execute();
}

const SETTLED_ENTRIES_PER_READ = 1_000;

/**
 * Of these events, the ones a settled journey holds, `SETTLED_ENTRIES_PER_READ`
 * ids a read: a run's admitted spans name up to 50,000 entry ids.
 */
export async function settledEntryIds(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  eventIds: readonly string[],
  settledBefore: Date,
): Promise<Set<string>> {
  const unique = [...new Set(eventIds)];
  const held = new Set<string>();
  for (let at = 0; at < unique.length; at += SETTLED_ENTRIES_PER_READ) {
    // One transaction's connection runs one statement at a time.
    // eslint-disable-next-line no-await-in-loop
    const rows = await executor
      .selectFrom('linked_journey_members as m')
      .innerJoin('linked_journeys as j', (join) =>
        join
          .onRef('j.org_id', '=', 'm.org_id')
          .onRef('j.workspace_id', '=', 'm.workspace_id')
          .onRef('j.id', '=', 'm.journey_id'),
      )
      .select('m.event_id')
      .where('m.org_id', '=', scope.orgId)
      .where('m.workspace_id', '=', scope.workspaceId)
      .where(
        'm.event_id',
        '=',
        sql<string>`any(${unique.slice(at, at + SETTLED_ENTRIES_PER_READ)}::text[])`,
      )
      .where('j.last_received_at', '<', settledBefore)
      .execute();
    for (const row of rows) held.add(row.event_id);
  }
  return held;
}

/** A journey's heading shows this many of its registration steps. */
export const JOURNEY_MILESTONES = 4;

/**
 * What a journey as a whole shows, in one pass over its steps in SQL: a
 * journey can hold 25,000, and neither they nor its stored `detail` come back
 * here. Its span on corrected clocks, how many steps carried a verified
 * signature, its last registration steps, each claim with how long it took
 * from its registration's creation, and what its behaviour showed and who
 * it is, the two keys of its detail these need, each absent from one stored
 * before it was read.
 */
export async function journeyFacts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeyId: string,
): Promise<JourneyFactsRow | undefined> {
  const input = { ...scope, journeyId };
  const { rows } = await sql<JourneyFactsRow>`
    with clock as (
      select offset_entry.value ->> 'instance' as instance,
        (offset_entry.value ->> 'offsetMs')::double precision as offset_ms
      from linked_journeys journey
      cross join lateral
        jsonb_array_elements(journey.detail -> 'clockOffsets') offset_entry
      where journey.org_id = ${input.orgId}
        and journey.workspace_id = ${input.workspaceId}
        and journey.id = ${input.journeyId}
    ),
    corrected as (
      select stored.event_id,
        stored.start_ms - coalesce(clock.offset_ms, 0) as start_ms,
        coalesce(
          (stored.event ->> 'end')::double precision, stored.start_ms
        ) - coalesce(clock.offset_ms, 0) as end_ms,
        stored.event #>> '{actor,signature,outcome}' as signature,
        stored.event ->> 'hashKeyId' as hash_key_id,
        stored.event -> 'registration' as registration
      from linked_journey_members member
      join journey_events stored
        on stored.org_id = member.org_id
        and stored.workspace_id = member.workspace_id
        and stored.event_id = member.event_id
      left join clock
        on clock.instance = stored.event #>> '{resource,serviceInstanceId}'
      where member.org_id = ${input.orgId}
        and member.workspace_id = ${input.workspaceId}
        and member.journey_id = ${input.journeyId}
    ),
    registered as (
      select event_id, start_ms, registration ->> 'phase' as phase,
        min(start_ms) filter (where registration ->> 'phase' = 'created') over (
          partition by hash_key_id, registration ->> 'id'
        ) as created_ms
      from corrected
      where jsonb_typeof(registration) = 'object'
    ),
    milestones as (
      select event_id, start_ms, phase,
        case
          when phase = 'claim_completed' and start_ms >= created_ms
            then start_ms - created_ms
        end as claim_ms
      from registered
      order by start_ms desc, event_id collate "C" desc
      limit ${JOURNEY_MILESTONES}
    )
    select min(start_ms) as started_ms,
      max(greatest(start_ms, end_ms)) as ended_ms,
      (count(*) filter (where signature = 'verified'))::integer as signatures,
      (
        select coalesce(
          jsonb_agg(
            jsonb_build_object(
              'eventId', event_id, 'phase', phase, 'claimMs', claim_ms
            )
            order by start_ms, event_id collate "C"
          ),
          '[]'::jsonb
        )
        from milestones
      ) as milestones,
      (
        select journey.detail -> 'behaviour'
        from linked_journeys journey
        where journey.org_id = ${input.orgId}
          and journey.workspace_id = ${input.workspaceId}
          and journey.id = ${input.journeyId}
      ) as behaviour,
      (
        select journey.detail -> 'identity'
        from linked_journeys journey
        where journey.org_id = ${input.orgId}
          and journey.workspace_id = ${input.workspaceId}
          and journey.id = ${input.journeyId}
      ) as identity
    from corrected
  `.execute(executor);
  return rows[0];
}

/**
 * A page of the journey's steps in its order: layer by layer, each by
 * corrected start then id, as `stepsOf` orders them, numbered in SQL so the
 * page is a window on that order and nothing else of the journey is read
 * here. Each step comes with who drove its tab before it, when that was
 * someone else, which depends on every step before it. Run-scoped: the order
 * belongs to the run that made it.
 */
export async function journeyStepPlaces(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  place: {
    readonly journeyId: string;
    readonly runId: string;
    readonly after: number;
    readonly limit: number;
  },
): Promise<JourneyStepPlaceRow[]> {
  const input = { ...scope, ...place };
  const { rows } = await sql<JourneyStepPlaceRow>`
    with stored as materialized (
      select detail #> '{journey,order,layers}' as layers,
        detail -> 'clockOffsets' as offsets,
        detail -> 'drivers' as drivers
      from linked_journeys
      where org_id = ${input.orgId}
        and workspace_id = ${input.workspaceId}
        and id = ${input.journeyId}
        and run_id = ${input.runId}
    ),
    placed as (
      select (layer.position - 1)::integer as layer, member.event_id
      from stored
      cross join lateral jsonb_array_elements(stored.layers)
        with ordinality as layer(ids, position)
      cross join lateral jsonb_array_elements_text(layer.ids)
        as member(event_id)
    ),
    clock as (
      select offset_entry.value ->> 'instance' as instance,
        (offset_entry.value ->> 'offsetMs')::double precision as offset_ms
      from stored
      cross join lateral jsonb_array_elements(stored.offsets) offset_entry
    ),
    -- Materialized so the sort below carries an event's two needed values,
    -- not the whole of each event: 20,000 of those spill to disk.
    read as materialized (
      select placed.layer, placed.event_id, event.start_ms,
        event.event #>> '{resource,serviceInstanceId}' as instance
      from placed
      join journey_events event
        on event.org_id = ${input.orgId}
        and event.workspace_id = ${input.workspaceId}
        and event.event_id = placed.event_id
    ),
    ranked as (
      select read.layer, read.event_id,
        coalesce(read.instance, 'event:' || read.event_id) as tab,
        (row_number() over (
          order by read.layer,
            read.start_ms - coalesce(clock.offset_ms, 0),
            read.event_id collate "C"
        ))::integer as position
      from read
      left join clock on clock.instance = read.instance
    ),
    driven as (
      select ranked.event_id, driver.value ->> 'kind' as kind,
        lag(driver.value ->> 'kind') over (
          partition by ranked.tab order by ranked.position
        ) as before
      from stored
      cross join lateral jsonb_array_elements(stored.drivers) driver
      join ranked on ranked.event_id = driver.value ->> 'eventId'
    )
    select ranked.position, ranked.event_id, ranked.layer,
      case when driven.before <> driven.kind then driven.before end
        as changed_from
    from ranked
    left join driven on driven.event_id = ranked.event_id
    where ranked.position > ${input.after}
    order by ranked.position
    limit ${input.limit}
  `.execute(executor);
  return rows;
}

/**
 * These journeys' browser steps, a page at a time by event id: each
 * member's stored event and the source that sent it.
 */
export function browserMemberEvents(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly journeyIds: readonly string[] },
) {
  let query = executor
    .selectFrom('linked_journey_members')
    .innerJoin('journey_events', (join) =>
      join
        .onRef('journey_events.org_id', '=', 'linked_journey_members.org_id')
        .onRef(
          'journey_events.workspace_id',
          '=',
          'linked_journey_members.workspace_id',
        )
        .onRef(
          'journey_events.event_id',
          '=',
          'linked_journey_members.event_id',
        ),
    )
    .select([
      'linked_journey_members.event_id',
      'linked_journey_members.journey_id',
      'journey_events.source_id',
      'journey_events.event',
    ])
    .where('linked_journey_members.org_id', '=', scope.orgId)
    .where('linked_journey_members.workspace_id', '=', scope.workspaceId)
    .where(
      'linked_journey_members.journey_id',
      '=',
      sql<string>`any(${input.journeyIds}::text[])`,
    )
    .where('journey_events.surface', '=', 'browser');
  if (input.after !== null)
    query = query.where(
      sql<boolean>`linked_journey_members.event_id collate "C" > ${input.after}`,
    );
  return query
    .orderBy(sql`linked_journey_members.event_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/** These journeys' events, in `start_ms` order: their steps. */
export function journeyStepEvents(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeyIds: readonly string[],
) {
  const input = { ...scope, journeyIds };
  return executor
    .selectFrom('linked_journey_members as member')
    .innerJoin('journey_events as event', (join) =>
      join
        .onRef('event.org_id', '=', 'member.org_id')
        .onRef('event.workspace_id', '=', 'member.workspace_id')
        .onRef('event.event_id', '=', 'member.event_id'),
    )
    .select(['member.journey_id', 'event.event'])
    .where('member.org_id', '=', input.orgId)
    .where('member.workspace_id', '=', input.workspaceId)
    .where('event.org_id', '=', input.orgId)
    .where('event.workspace_id', '=', input.workspaceId)
    .where(
      'member.journey_id',
      '=',
      sql<string>`any(${input.journeyIds}::text[])`,
    )
    .orderBy('event.start_ms')
    .orderBy(sql`event.event_id collate "C"`)
    .execute();
}

/** A page of an attempt's exact-operation evidence, oldest first. */
function evidenceMetadataQuery(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  attemptRow: EvidenceAttempt,
  cursor: TimestampTextCursor | undefined,
  limit: number,
) {
  // Page exact-operation evidence first. Current membership is a read-time LEFT
  // JOIN; no stale attempt-to-journey mapping and no multiplication of totals.
  return db
    .with('page', (qb) => {
      let page = qb
        .selectFrom('workflow_event_facts')
        .selectAll()
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('namespace_id', '=', attemptRow.namespace_id)
        .where('environment', '=', attemptRow.environment)
        .where('hash_key_id', '=', attemptRow.hash_key_id)
        .where('operation_hash', '=', attemptRow.operation_hash);
      if (cursor)
        page = page.where(
          sql<boolean>`(occurred_at, event_id collate "C") > (${cursor.at}, ${cursor.key})`,
        );
      return page
        .orderBy('occurred_at')
        .orderBy(sql`event_id collate "C"`)
        .limit(limit);
    })
    .selectFrom('page as f')
    .leftJoin('workflow_attempt_facts as af', (j) =>
      j
        .onRef('af.org_id', '=', 'f.org_id')
        .onRef('af.workspace_id', '=', 'f.workspace_id')
        .onRef('af.event_id', '=', 'f.event_id')
        .on('af.attempt_id', '=', attemptRow.id),
    )
    .leftJoin('linked_journey_members as m', (j) =>
      j
        .onRef('m.org_id', '=', 'f.org_id')
        .onRef('m.workspace_id', '=', 'f.workspace_id')
        .onRef('m.event_id', '=', 'f.event_id'),
    )
    .leftJoin('linked_journeys as j', (j) =>
      j
        .onRef('j.org_id', '=', 'm.org_id')
        .onRef('j.workspace_id', '=', 'm.workspace_id')
        .onRef('j.id', '=', 'm.journey_id'),
    )
    .leftJoin('plugin_bindings as b', (j) =>
      j
        .onRef('b.org_id', '=', 'f.org_id')
        .onRef('b.workspace_id', '=', 'f.workspace_id')
        .onRef('b.id', '=', 'f.binding_id'),
    )
    .leftJoin('plugins as p', (j) =>
      j
        .onRef('p.org_id', '=', 'b.org_id')
        .onRef('p.workspace_id', '=', 'b.workspace_id')
        .onRef('p.id', '=', 'b.plugin_id'),
    )
    .leftJoin('plugin_releases as r', (j) =>
      j
        .onRef('r.org_id', '=', 'b.org_id')
        .onRef('r.workspace_id', '=', 'b.workspace_id')
        .onRef('r.id', '=', 'b.release_id'),
    )
    .select([
      'f.event_id',
      'f.event_name',
      'f.source_id',
      'f.occurred_at',
      'f.received_at',
      'f.invocation_id',
      'f.binding_id',
      'af.attempt_id as included_attempt_id',
      'af.milestone_key',
      'm.journey_id',
      'm.state as membership_state',
      'j.run_id as journey_run_id',
      'p.id as plugin_id',
      'p.name as plugin_name',
      'p.platform',
      'b.deployment_ref',
      'r.id as release_id',
      'r.label as release_label',
      'r.artifact_sha256',
    ])
    .where('f.org_id', '=', scope.orgId)
    .where('f.workspace_id', '=', scope.workspaceId)
    .orderBy('f.occurred_at')
    .orderBy(sql`f.event_id collate "C"`);
}

export function evidencePageMetadata(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  attempt: EvidenceAttempt,
  cursor: TimestampTextCursor | undefined,
  limit: number,
): Promise<Omit<EvidenceRow, 'duration_ms'>[]> {
  return evidenceMetadataQuery(db, scope, attempt, cursor, limit).execute();
}

export function evidencePage(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  attemptRow: EvidenceAttempt,
  cursor: TimestampTextCursor | undefined,
  limit: number,
) {
  return evidenceMetadataQuery(db, scope, attemptRow, cursor, limit)
    .select(
      sql<
        number | null
      >`(e.event->>'end')::double precision - (e.event->>'start')::double precision`.as(
        'duration_ms',
      ),
    )
    .innerJoin('journey_events as e', (j) =>
      j
        .onRef('e.org_id', '=', 'f.org_id')
        .onRef('e.workspace_id', '=', 'f.workspace_id')
        .onRef('e.event_id', '=', 'f.event_id'),
    )
    .execute();
}

const heldEvidenceProjection =
  sql<PerformanceEvidence | null>`case when f.event_id is null then null else jsonb_build_object(
        'namespaceId', f.namespace_id, 'operationHash', f.operation_hash, 'environment', f.environment,
        'role', f.role, 'eventName', f.event_name, 'plugin', case when f.binding_id is null then null
          else jsonb_build_object('bindingId', f.binding_id, 'invocationId', f.invocation_id) end) end`.as(
    'evidence',
  );

export function heldEvidenceFacts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  ids: readonly string[],
) {
  return executor
    .selectFrom('workflow_event_facts as f')
    .select(['f.event_id', 'f.hash_key_id', heldEvidenceProjection])
    .where('f.org_id', '=', scope.orgId)
    .where('f.workspace_id', '=', scope.workspaceId)
    .where('f.event_id', 'in', ids)
    .execute();
}

/** These stored events, with the evidence fact each projected. */
export function heldEvidence(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  ids: readonly string[],
) {
  return executor
    .selectFrom('journey_events as e')
    .leftJoin('workflow_event_facts as f', (j) =>
      j
        .onRef('f.org_id', '=', 'e.org_id')
        .onRef('f.workspace_id', '=', 'e.workspace_id')
        .onRef('f.event_id', '=', 'e.event_id'),
    )
    .select([
      'e.event_id',
      'e.call_id',
      'f.hash_key_id',
      heldEvidenceProjection,
    ])
    .where('e.org_id', '=', scope.orgId)
    .where('e.workspace_id', '=', scope.workspaceId)
    .where('e.event_id', '=', sql<string>`any(${ids}::text[])`)
    .orderBy(sql`e.event_id collate "C"`)
    .execute();
}

/** Those calls' events, with only the fields the match reads. */
export function matchEventsOfCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  callIds: readonly string[],
) {
  return executor
    .selectFrom('journey_events')
    .select(['event_id', 'source_id', 'surface', 'start_ms'])
    .select([
      sql<string>`event->>'kind'`.as('kind'),
      sql<number | null>`(event->>'end')::double precision`.as('end_ms'),
      sql<string | null>`event->>'hashKeyId'`.as('hash_key_id'),
      sql<string | null>`event#>>'{actor,egress}'`.as('egress'),
      sql<string | null>`event#>>'{content,jsonrpcId}'`.as('jsonrpc_id'),
      sql<string | null>`event#>>'{actor,userAgent}'`.as('user_agent'),
      sql<{
        readonly served: readonly { readonly value: string }[];
        readonly seen: readonly string[];
      }>`event->'markers'`.as('markers'),
      sql<{
        readonly method: string;
        readonly host: string;
        readonly path: string;
        readonly status: number | null;
        readonly tool?: string | null;
      } | null>`event->'http'`.as('http'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('call_id', '=', sql<string>`any(${callIds}::uuid[])`)
    .orderBy(sql`event_id collate "C"`)
    .execute();
}

/**
 * A page of the capture's events received in these ranges, in full, by the
 * calls that brought them.
 */
export function callsInSpan(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: {
    readonly ranges: readonly { readonly from: Date; readonly to: Date }[];
    readonly after: {
      readonly receivedAt: Date;
      readonly callId: string;
      readonly eventId: string;
    } | null;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('journey_ingest_calls as call')
    .innerJoin('journey_events as stored', (join) =>
      join
        .onRef('stored.org_id', '=', 'call.org_id')
        .onRef('stored.workspace_id', '=', 'call.workspace_id')
        .onRef('stored.call_id', '=', 'call.id'),
    )
    .select([
      'call.received_at',
      'call.id as call_id',
      // Null until a linking run has read the call.
      sql<boolean>`call.linked_run_id is not null`.as('linked'),
      'stored.event_id',
      'stored.event',
    ])
    .where('call.org_id', '=', scope.orgId)
    .where('call.workspace_id', '=', scope.workspaceId)
    .where((eb) =>
      eb.or(
        input.ranges.map(({ from, to }) =>
          eb.and([
            eb('call.received_at', '>=', from),
            eb('call.received_at', '<=', to),
          ]),
        ),
      ),
    );
  const { after } = input;
  if (after !== null)
    query = query.where(
      sql<boolean>`(call.received_at, call.id, stored.event_id collate "C") > (${after.receivedAt}::timestamptz, ${after.callId}::uuid, ${after.eventId}::text)`,
    );
  return query
    .orderBy('call.received_at')
    .orderBy('call.id')
    .orderBy(sql`stored.event_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/**
 * A page of one source's calls that added events, received from `floor` (the
 * usage cursor's counted-through time) and before `bound`, after the keyset,
 * oldest first, through `journey_ingest_calls_source_received_idx`, which
 * starts at the source and carries `accepted`, so the read is one source's
 * range answered from the index. A call's receive time is written from
 * milliseconds, so the keyset is exact.
 */
export function sourceCallsAfter(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  input: Parameters<RawEventStore['sourceCallsAfter']>[1],
) {
  let query = db
    .selectFrom('journey_ingest_calls')
    .select(['id', 'received_at', 'accepted'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('source_id', '=', input.sourceId)
    .where('accepted', '>', 0)
    .where('received_at', '<', input.bound)
    // The floor bounds every read, so a source gone quiet never makes a run
    // rescan the workspace back to its last call.
    .where('received_at', '>=', input.floor);
  if (input.after !== null)
    query = query.where(
      sql<boolean>`(received_at, id) > (${input.after.receivedAt}::timestamptz, ${input.after.id}::uuid)`,
    );
  return query
    .orderBy('received_at')
    .orderBy('id')
    .limit(input.limit)
    .execute();
}

/**
 * The MCP requests these calls added: when each started, its client, its
 * verified principal, and what it called. A recording of the MCP request
 * names a `tools/call`'s tool (`http.tool`) and, once it read the answer,
 * whether the result said it failed. A server SDK's event names nothing
 * itself, so its span's stored record is joined by the event's own trace
 * and span id (the span table's key, under both predicates): its name says
 * what it called, its status and `errorType` how it ended. The span and its
 * event arrive in one export, so a counted event's span is already stored.
 */
export function mcpEventsOf(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  callIds: readonly string[],
) {
  return db
    .selectFrom('journey_events as e')
    .leftJoin('journey_telemetry_spans as s', (j) =>
      j
        .onRef('s.org_id', '=', 'e.org_id')
        .onRef('s.workspace_id', '=', 'e.workspace_id')
        .on(sql<boolean>`s.trace_id = e.event->'span'->>'traceId'`)
        .on(sql<boolean>`s.span_id = e.event->'span'->>'spanId'`)
        .on(sql<boolean>`e.event_id like 'otel:%'`)
        .on(sql<boolean>`e.event->>'emittedBy' = 'argus'`),
    )
    .select('e.start_ms')
    .select(sql<string | null>`e.event->'actor'->>'client'`.as('client'))
    .select(
      sql<string | null>`e.event->'principal'->>'kind'`.as('principal_kind'),
    )
    .select(sql<string | null>`e.event->'principal'->>'id'`.as('principal_id'))
    .select(
      sql<string | null>`e.event->'principal'->>'actingUserId'`.as(
        'acting_user_id',
      ),
    )
    .select(sql<string | null>`e.event->'http'->>'tool'`.as('http_tool'))
    .select(
      sql<boolean | null>`(e.event->'content'->>'isError')::boolean`.as(
        'content_is_error',
      ),
    )
    .select(sql<string | null>`s.record->>'name'`.as('span_name'))
    .select(sql<number | null>`(s.record->>'status')::int`.as('span_status'))
    .select(sql<string | null>`s.record->>'errorType'`.as('span_error_type'))
    .where('e.org_id', '=', scope.orgId)
    .where('e.workspace_id', '=', scope.workspaceId)
    .where('e.call_id', '=', sql<string>`any(${callIds}::uuid[])`)
    .where('e.surface', '=', 'mcp')
    .orderBy('e.start_ms')
    .orderBy(sql`e.event_id collate "C"`)
    .execute();
}

/**
 * Workspaces holding a step that could make an agent tool call row, across
 * tenants: operator work for `support:agent-tool-calls` only, the bounded
 * exception in agentrail/packages/db/AGENTS.md.
 */
export async function workspacesWithToolCallSteps(
  db: DatabaseExecutor,
): Promise<WorkspaceScope[]> {
  const { rows } = await sql<WorkspaceScope>`
    select distinct e.org_id as "orgId", e.workspace_id as "workspaceId"
    from journey_events e
    where e.surface in ('mcp', 'browser', 'http', 'edge')
    order by e.workspace_id, e.org_id
  `.execute(db);
  return rows;
}

/** A page of the workspace's steps that could make a call row, by start then id. */
export async function toolCallStepsAfter(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  after: { readonly startMs: number; readonly eventId: string } | null,
  limit: number,
): Promise<ToolCallStepRow[]> {
  const { rows } = await sql<ToolCallStepRow>`
    select e.event_id, e.start_ms, e.source_id, e.call_id, s.kind, e.event,
      t.record as span
    from journey_events e
    join journey_sources s
      on s.org_id = e.org_id and s.workspace_id = e.workspace_id
      and s.id = e.source_id
    left join journey_telemetry_spans t
      on t.org_id = e.org_id and t.workspace_id = e.workspace_id
      and e.event_id like 'otel:%'
      and t.trace_id = split_part(e.event_id, ':', 2)
      and t.span_id = split_part(e.event_id, ':', 3)
    where e.org_id = ${scope.orgId}
      and e.workspace_id = ${scope.workspaceId}
      and e.surface in ('mcp', 'browser', 'http', 'edge')
      ${
        after === null
          ? sql``
          : sql`and (e.start_ms, e.event_id collate "C") > (${after.startMs}, ${after.eventId})`
      }
    order by e.start_ms, e.event_id collate "C"
    limit ${limit}
  `.execute(db);
  return rows;
}

/** One page of raw events, with date filters on when the API received them. */
export function readPostgresCrawlerEventPage(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  filters: NormalizedJourneyFilters,
  after: string | undefined,
) {
  let query = executor
    .selectFrom('journey_events as stored')
    .innerJoin('journey_ingest_calls as call', (join) =>
      join
        .onRef('call.org_id', '=', 'stored.org_id')
        .onRef('call.workspace_id', '=', 'stored.workspace_id')
        .onRef('call.id', '=', 'stored.call_id'),
    )
    .select(['stored.event_id', 'stored.event'])
    .where('stored.org_id', '=', scope.orgId)
    .where('stored.workspace_id', '=', scope.workspaceId);
  if (filters.from !== null)
    query = query.where('call.received_at', '>=', new Date(filters.from));
  if (filters.to !== null)
    query = query.where('call.received_at', '<', new Date(filters.to));
  if (filters.surfaces.length > 0)
    query = query.where('stored.surface', 'in', filters.surfaces);
  if (after !== undefined) query = query.where('stored.event_id', '>', after);
  return query.orderBy('stored.event_id').limit(500).execute();
}
