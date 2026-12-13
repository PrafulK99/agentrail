import { sql, type DatabaseExecutor, type RawBuilder } from '@agentrail/db';
import { SESSION_IDENTIFIED } from '@agentrail/capture-schema';

import { telemetrySpanRecordSchema } from '../../modules/journey-ingest/otlp-schema.js';
import type {
  StoredTelemetryLogSummary,
  StoredTelemetrySpan,
} from '../../modules/journey-linking/telemetry-projection.js';
import type {
  EventTimeRange,
  RawCall,
  RawCallCounts,
  TextPage,
  TraceSpan,
  WorkspaceScope,
} from '../../ports/raw-event-store.js';

/*
 * A linking run's reads of the raw tables, as the linking repositories read
 * them before the store existed. Text keys use the C collation so ordering
 * and keyset boundaries agree with ClickHouse's byte order.
 */

export async function callCounts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  calls: readonly RawCall[],
): Promise<Map<string, RawCallCounts>> {
  if (calls.length === 0) return new Map();
  const callIds = calls.map(({ id }) => id);
  const counts = (
    table:
      | 'journey_events'
      | 'journey_browser_frames'
      | 'journey_telemetry_spans'
      | 'journey_telemetry_logs',
  ) => sql`select call_id, count(*)::int as records
    from ${sql.table(table)}
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and call_id = any(${callIds}::uuid[])
    group by call_id`;
  const { rows } = await sql<RawCallCounts & { call_id: string }>`
    select c.id as call_id, coalesce(e.records, 0) as accepted,
      coalesce(f.records, 0) as frame_batches, coalesce(s.records, 0) as span_records,
      coalesce(l.records, 0) as log_records
    from unnest(${callIds}::uuid[]) as c(id)
    left join (${counts('journey_events')}) e on e.call_id = c.id
    left join (${counts('journey_browser_frames')}) f on f.call_id = c.id
    left join (${counts('journey_telemetry_spans')}) s on s.call_id = c.id
    left join (${counts('journey_telemetry_logs')}) l on l.call_id = c.id
    order by c.id
  `.execute(executor);
  return new Map(rows.map(({ call_id, ...row }) => [call_id, row]));
}

/**
 * The events these calls added, a page at a time by event id; a duplicate
 * belongs to the call that first sent it. The calls are a run's whose events
 * no run has linked, read in the same snapshot.
 */
export function eventsOfCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly calls: readonly RawCall[] },
) {
  const callIds = input.calls.map(({ id }) => id);
  let query = executor
    .selectFrom('journey_events')
    .select(['event_id', 'event'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('call_id', '=', sql<string>`any(${callIds}::uuid[])`);
  if (input.after !== null)
    query = query.where(sql<boolean>`event_id collate "C" > ${input.after}`);
  return query
    .orderBy(sql`event_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/** A step on one of these addresses that the crowded-address check reads one from. */
function onAddress(event: RawBuilder<unknown>, addresses: readonly string[]) {
  return sql<boolean>`(
    ${event} #>> '{actor,egress}' = any(${addresses}::text[])
    and ${event} ->> 'surface' <> 'browser'
    and ${event} ->> 'kind' <> ${SESSION_IDENTIFIED}
  )`;
}

/** A step naming a person, as `personsOf` reads one: a user, the user an agent acts for, or who claimed a registration. */
function namesSomeone(event: RawBuilder<unknown>) {
  return sql<boolean>`(
    ${event} #>> '{principal,kind}' = 'user'
    or ${event} #>> '{principal,actingUserId}' is not null
    or ${event} #>> '{registration,claimedBy}' is not null
  )`;
}

/**
 * Steps of signed-in journeys the run is not reopening, overlapping one of
 * these ranges, that show someone signed in on one of these addresses, a
 * page at a time by event id: the people the crowded-address check reads
 * beside what a run links (`witnessRanges`). A request's edge step carries
 * its address and its backend spans the account, so a step is read where its
 * trace, in its journey, holds both: its steps on the address and its steps
 * naming a person; a step with no trace only by holding both
 * (`crowdWitnessesOf`, which the offline replay reads by). Each journey's
 * traces are weighed once, as a group (`signed_in_traces`): a check per step
 * against its journey's other steps took 7.7 s on production's JobBoard
 * workspace, this 24 ms. Only signed-in journeys are read, so a workspace's
 * anonymous traffic costs this nothing.
 */
export function witnessSteps(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & {
    readonly settledBefore: Date;
    readonly ranges: readonly [EventTimeRange, ...EventTimeRange[]];
    readonly addresses: readonly string[];
    readonly reopenedJourneyIds: readonly string[];
  },
) {
  const fromMs = input.ranges.map((range) => range.fromMs);
  const toMs = input.ranges.map((range) => range.toMs);
  const event = sql.ref('journey_events.event');
  let query = executor
    // Every step of the journeys near the ranges, so a trace is weighed
    // whole even where only some of its steps lie inside them.
    .with('near_steps', (db) =>
      db
        .selectFrom('linked_journeys')
        .innerJoin('linked_journey_members', (join) =>
          join
            .onRef(
              'linked_journey_members.org_id',
              '=',
              'linked_journeys.org_id',
            )
            .onRef(
              'linked_journey_members.workspace_id',
              '=',
              'linked_journeys.workspace_id',
            )
            .onRef(
              'linked_journey_members.journey_id',
              '=',
              'linked_journeys.id',
            ),
        )
        .innerJoin('journey_events', (join) =>
          join
            .onRef(
              'journey_events.org_id',
              '=',
              'linked_journey_members.org_id',
            )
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
          'linked_journey_members.journey_id',
          'journey_events.event_id',
          'journey_events.start_ms',
          'journey_events.event',
          sql<string | null>`${event} #>> '{span,traceId}'`.as('trace_id'),
          onAddress(event, input.addresses).as('on_address'),
          namesSomeone(event).as('names_someone'),
        ])
        .where('linked_journeys.org_id', '=', scope.orgId)
        .where('linked_journeys.workspace_id', '=', scope.workspaceId)
        .where('linked_journeys.actor_signed_in', '=', true)
        .where('linked_journeys.last_received_at', '>=', input.settledBefore)
        .where('linked_journeys.end_ms', '>=', input.ranges[0].fromMs)
        .where(
          'linked_journeys.id',
          '<>',
          sql<string>`all(${input.reopenedJourneyIds}::text[])`,
        )
        .where(
          sql<boolean>`exists (
            select 1
            from unnest(${fromMs}::double precision[], ${toMs}::double precision[])
              as reach (from_ms, to_ms)
            where linked_journeys.end_ms >= reach.from_ms
              and linked_journeys.start_ms <= reach.to_ms
          )`,
        ),
    )
    // Each journey's traces that came in on one of the addresses and named
    // someone.
    .with('signed_in_traces', (db) =>
      db
        .selectFrom('near_steps')
        .select(['journey_id', 'trace_id'])
        .where('trace_id', 'is not', null)
        .groupBy(['journey_id', 'trace_id'])
        .having(sql<boolean>`bool_or(on_address) and bool_or(names_someone)`),
    )
    .selectFrom('near_steps')
    .leftJoin('signed_in_traces', (join) =>
      join
        .onRef('signed_in_traces.journey_id', '=', 'near_steps.journey_id')
        .onRef('signed_in_traces.trace_id', '=', 'near_steps.trace_id'),
    )
    .select(['near_steps.event_id', 'near_steps.event'])
    .where(
      sql<boolean>`(
        (near_steps.on_address and near_steps.names_someone)
        or (
          (near_steps.on_address or near_steps.names_someone)
          and signed_in_traces.trace_id is not null
        )
      )`,
    )
    .where(
      sql<boolean>`exists (
        select 1
        from unnest(${fromMs}::double precision[], ${toMs}::double precision[])
          as reach (from_ms, to_ms)
        where coalesce(
            (near_steps.event ->> 'end')::double precision,
            near_steps.start_ms
          ) >= reach.from_ms
          and near_steps.start_ms <= reach.to_ms
      )`,
    );
  if (input.after !== null)
    query = query.where(
      sql<boolean>`near_steps.event_id collate "C" > ${input.after}`,
    );
  return query
    .orderBy(sql`near_steps.event_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/**
 * The page views whose frames these calls brought, a page at a time by page
 * view id: a call that brought frames alone, after its page's events, is
 * pending like one that brought events, and the run reopens the journeys
 * holding those page views so their drivers are read again.
 */
export function framedPagesOfCalls(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly calls: readonly RawCall[] },
) {
  const callIds = input.calls.map(({ id }) => id);
  let query = executor
    .selectFrom('journey_browser_frames')
    .select(sql<string>`page_event_id collate "C"`.as('page_event_id'))
    .distinct()
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('call_id', '=', sql<string>`any(${callIds}::uuid[])`);
  if (input.after !== null)
    query = query.where(
      sql<boolean>`page_event_id collate "C" > ${input.after}`,
    );
  return query.orderBy('page_event_id').limit(input.limit).execute();
}

/**
 * What is known of these page views' stored batches before their frames are
 * read (how many frames each holds, and when it began and ended), a page at
 * a time by batch id: what a run bounds its read by (`chooseFrameBatches`).
 */
export function frameBatchFacts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly pageEventIds: readonly string[] },
) {
  let query = executor
    .selectFrom('journey_browser_frames')
    .select(['batch_id', 'page_event_id', 'frame_count', 'first_ms', 'last_ms'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      'page_event_id',
      '=',
      sql<string>`any(${input.pageEventIds}::text[])`,
    );
  if (input.after !== null)
    query = query.where(sql<boolean>`batch_id collate "C" > ${input.after}`);
  return query
    .orderBy(sql`batch_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/**
 * The stored frames of these batches, a page at a time by batch id: the
 * batches a run chose to read, with the page view each is of.
 */
export function framesOfBatches(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly batchIds: readonly string[] },
) {
  let query = executor
    .selectFrom('journey_browser_frames')
    .select(['batch_id', 'page_event_id', 'frames'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('batch_id', '=', sql<string>`any(${input.batchIds}::text[])`);
  if (input.after !== null)
    query = query.where(sql<boolean>`batch_id collate "C" > ${input.after}`);
  return query
    .orderBy(sql`batch_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/**
 * The stored frames of these page views, every batch, a page of batches at
 * a time by batch id: the admin panel's read of a workspace's segments.
 */
export function framesOfPages(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: TextPage & { readonly pageEventIds: readonly string[] },
) {
  let query = executor
    .selectFrom('journey_browser_frames')
    .select(['batch_id', 'page_event_id', 'frames'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      'page_event_id',
      '=',
      sql<string>`any(${input.pageEventIds}::text[])`,
    );
  if (input.after !== null)
    query = query.where(sql<boolean>`batch_id collate "C" > ${input.after}`);
  return query
    .orderBy(sql`batch_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/**
 * The members of these journeys, with each one's event and where it stood,
 * a page at a time by event id.
 */
export function memberEvents(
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
      'linked_journey_members.state',
      'journey_events.event',
    ])
    .where('linked_journey_members.org_id', '=', scope.orgId)
    .where('linked_journey_members.workspace_id', '=', scope.workspaceId)
    .where(
      'linked_journey_members.journey_id',
      '=',
      sql<string>`any(${input.journeyIds}::text[])`,
    );
  if (input.after !== null)
    query = query.where(
      sql<boolean>`linked_journey_members.event_id collate "C" > ${input.after}`,
    );
  return query
    .orderBy(sql`linked_journey_members.event_id collate "C"`)
    .limit(input.limit)
    .execute();
}

/** How many events of each surface the calls received since a time added. */
export function eventCountsBySurfaceSince(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  since: Date,
) {
  return executor
    .selectFrom('journey_ingest_calls')
    .innerJoin('journey_events', (join) =>
      join
        .onRef('journey_events.org_id', '=', 'journey_ingest_calls.org_id')
        .onRef(
          'journey_events.workspace_id',
          '=',
          'journey_ingest_calls.workspace_id',
        )
        .onRef('journey_events.call_id', '=', 'journey_ingest_calls.id'),
    )
    .select([
      'journey_events.surface',
      (eb) => eb.fn.countAll<string>().as('events'),
    ])
    .where('journey_ingest_calls.org_id', '=', scope.orgId)
    .where('journey_ingest_calls.workspace_id', '=', scope.workspaceId)
    .where('journey_ingest_calls.received_at', '>=', since)
    .groupBy('journey_events.surface')
    .orderBy(sql`journey_events.surface::text collate "C"`)
    .execute();
}

export async function countTelemetrySpans(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  traceIds: readonly string[],
) {
  if (traceIds.length === 0) return new Map<string, number>();
  const rows = await executor
    .selectFrom('journey_telemetry_spans')
    .select('trace_id')
    .select((eb) => eb.fn.countAll<string>().as('records'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('trace_id', '=', sql<string>`any(${traceIds}::text[])`)
    .groupBy('trace_id')
    .orderBy('trace_id')
    .execute();
  return new Map(rows.map((row) => [row.trace_id, Number(row.records)]));
}

export async function telemetrySpans(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  traceIds: readonly string[],
): Promise<StoredTelemetrySpan[]> {
  if (traceIds.length === 0) return [];
  const rows = await executor
    .selectFrom('journey_telemetry_spans')
    .select(['record', 'received_at'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('trace_id', '=', sql<string>`any(${traceIds}::text[])`)
    .orderBy('trace_id')
    .orderBy('span_id')
    .execute();
  return rows.map((row) => ({
    record: telemetrySpanRecordSchema.parse(row.record),
    receivedAt: row.received_at.getTime(),
  }));
}

/** These spans' stored records, each by its trace and span id. */
export async function telemetryRecords(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  spans: readonly TraceSpan[],
) {
  if (spans.length === 0) return [];
  const rows = await executor
    .selectFrom('journey_telemetry_spans')
    .select('record')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where(
      sql<boolean>`(trace_id, span_id) in (select * from unnest(${spans.map((span) => span.traceId)}::text[], ${spans.map((span) => span.spanId)}::text[]))`,
    )
    .orderBy('trace_id')
    .orderBy('span_id')
    .execute();
  return rows.map((row) => telemetrySpanRecordSchema.parse(row.record));
}

/** Unknown span IDs coalesce into one unmatched group per trace, not one row per log. */
export async function telemetryLogSummaries(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  traceIds: readonly string[],
  knownSpans: readonly TraceSpan[],
): Promise<StoredTelemetryLogSummary[]> {
  if (traceIds.length === 0) return [];
  const { rows } = await sql<{
    trace_id: string | null;
    span_id: string | null;
    logs: string;
    errors: string;
    max_severity: number;
    error_types: string;
    example_error_type: string | null;
    latest_received_at: Date;
  }>`
    select l.trace_id, s.span_id, count(*) as logs,
      count(*) filter (where (l.record->>'severityNumber')::int >= 17 or l.record->>'errorType' is not null) as errors,
      max((l.record->>'severityNumber')::int) as max_severity,
      count(distinct l.record->>'errorType') as error_types,
      max((l.record->>'errorType') collate "C") as example_error_type, max(l.received_at) as latest_received_at
    from journey_telemetry_logs l
    left join (select distinct * from unnest(${knownSpans.map((span) => span.traceId)}::text[], ${knownSpans.map((span) => span.spanId)}::text[]) as known(trace_id, span_id)) s
      on s.trace_id = l.trace_id and s.span_id = l.span_id
    where l.org_id = ${scope.orgId} and l.workspace_id = ${scope.workspaceId}
      and coalesce(l.trace_id, '') = any(${traceIds}::text[])
    group by l.trace_id, s.span_id
    order by l.trace_id, s.span_id
  `.execute(executor);
  return rows.map((row) => ({
    traceId: row.trace_id ?? '',
    spanId: row.span_id,
    logs: Number(row.logs),
    errors: Number(row.errors),
    maxSeverity: row.max_severity,
    errorTypes: Number(row.error_types),
    exampleErrorType: row.example_error_type,
    latestReceivedAt: row.latest_received_at.getTime(),
  }));
}
