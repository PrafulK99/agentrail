import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import type { WorkspaceScope } from './service.js';

/**
 * The queries of `journey-remove-reads` (`remove-reads.ts`): operator work
 * with no tenant, as `journey-relabel` is (agentrail/packages/db/AGENTS.md), that reads
 * and deletes each workspace's rows by both its predicates.
 */

/** The API reads one command removes: one user agent's, on one host's path prefix. */
export interface ReadSelection {
  readonly host: string;
  readonly pathPrefix: string;
  readonly userAgent: string;
}

/** Whether a stored event is one of the selection's reads, whenever it was made. */
function isSelectedRead(selection: ReadSelection) {
  return sql<boolean>`(
    event.surface = 'http'
    and event.event -> 'http' ->> 'host' = ${selection.host}
    and starts_with(event.event -> 'http' ->> 'path', ${selection.pathPrefix})
    and event.event -> 'actor' ->> 'userAgent' = ${selection.userAgent}
  )`;
}

/** A page of the selection's reads made before `beforeMs`, by event id after `after`. */
export async function findReadsPage(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    ReadSelection & {
      readonly beforeMs: number;
      readonly after: string | null;
      readonly limit: number;
    },
): Promise<{ eventId: string; egress: string | null }[]> {
  const { rows } = await sql<{ event_id: string; egress: string | null }>`
    select event.event_id, event.event -> 'actor' ->> 'egress' as egress
    from journey_events event
    where event.org_id = ${input.orgId}
      and event.workspace_id = ${input.workspaceId}
      and ${isSelectedRead(input)}
      and event.start_ms < ${input.beforeMs}
      ${input.after === null ? sql`` : sql`and event.event_id > ${input.after}`}
    order by event.event_id
    limit ${input.limit}
  `.execute(executor);
  return rows.map((row) => ({ eventId: row.event_id, egress: row.egress }));
}

/**
 * Of these addresses, the ones that sent the workspace anything but the
 * selection's reads, at any time: a person's or an agent's, whose reads are
 * theirs.
 */
export async function findOtherSenders(
  executor: DatabaseExecutor,
  input: WorkspaceScope &
    ReadSelection & { readonly egresses: readonly string[] },
): Promise<string[]> {
  if (input.egresses.length === 0) return [];
  const { rows } = await sql<{ egress: string }>`
    select distinct event.event -> 'actor' ->> 'egress' as egress
    from journey_events event
    where event.org_id = ${input.orgId}
      and event.workspace_id = ${input.workspaceId}
      and event.event -> 'actor' ->> 'egress' = any(${input.egresses}::text[])
      and ${isSelectedRead(input)} is not true
  `.execute(executor);
  return rows.map((row) => row.egress);
}

/**
 * Of these events, the ones another record names: a run truth claim, an agent
 * tools call, a workflow fact, or a ClickHouse projection. No foreign key
 * stands behind this read any more (they were dropped for the raw pipeline):
 * a claim used to be deleted with its event and the others refused the delete,
 * so this is what keeps all four, and `findReferencedEvents` must name every
 * table whose rows name an event and are not deleted with its journey.
 */
export async function findReferencedEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<string[]> {
  if (input.eventIds.length === 0) return [];
  const ids = sql`any(${input.eventIds}::text[])`;
  const scoped = (table: string) => sql`
    select event_id from ${sql.table(table)}
    where org_id = ${input.orgId}
      and workspace_id = ${input.workspaceId}
      and event_id = ${ids}
  `;
  const { rows } = await sql<{ event_id: string }>`
    ${scoped('agent_tool_calls')}
    union ${scoped('workflow_event_facts')}
    ${databaseHooks(executor)?.additionalEventReferences(input) ?? sql``}
  `.execute(executor);
  return rows.map((row) => row.event_id);
}

/**
 * Locks these stored events until the transaction ends, so a second removal
 * or a writer that updates them waits. A record that names an event is no
 * longer made to wait by a foreign key, and run truth matches events outside
 * any transaction and writes its claims later, in its own transaction, with no
 * run lock. So a claim computed from an event read before the page, and
 * committed after it, names a deleted event; that claim then drops out of the
 * archive's `run_truth` (an inner join). The race is accepted for an operator
 * command on a path that ends when the raw tables are dropped.
 */
export async function lockEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<void> {
  if (input.eventIds.length === 0) return;
  await executor
    .selectFrom('journey_events')
    .select('event_id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .forUpdate()
    .execute();
}

/**
 * Locks these stored journeys until the transaction ends, in id order: an
 * alerts pass that holds one keeps it until it commits, so its outcome is
 * read before the delete; one that comes after waits, and finds it gone.
 */
export async function lockJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<void> {
  if (input.journeyIds.length === 0) return;
  await executor
    .selectFrom('linked_journeys')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.journeyIds}::text[])`)
    .orderBy('id')
    .forUpdate()
    .execute();
}

/**
 * The UTC days, `YYYY-MM-DD`, on which the calls that carried these events
 * were received: the days of the raw archive their rows were written to.
 */
export async function findCallDaysOfEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<string[]> {
  if (input.eventIds.length === 0) return [];
  const { rows } = await sql<{ day: string }>`
    select distinct to_char(call.received_at at time zone 'UTC', 'YYYY-MM-DD') as day
    from journey_events event
    join journey_ingest_calls call
      on call.org_id = event.org_id
        and call.workspace_id = event.workspace_id
        and call.id = event.call_id
    where event.org_id = ${input.orgId}
      and event.workspace_id = ${input.workspaceId}
      and call.org_id = ${input.orgId}
      and call.workspace_id = ${input.workspaceId}
      and event.event_id = any(${input.eventIds}::text[])
  `.execute(executor);
  return rows.map((row) => row.day);
}

/** The stored journeys that hold any of these events. */
export async function findJourneysHolding(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<string[]> {
  if (input.eventIds.length === 0) return [];
  const rows = await executor
    .selectFrom('linked_journey_members')
    .select('journey_id')
    .distinct()
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .execute();
  return rows.map((row) => row.journey_id);
}

/** Which PostgreSQL journey holds each of these events, for those PG holds. */
export function findEventJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<{ readonly event_id: string; readonly journey_id: string }[]> {
  if (input.eventIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('linked_journey_members')
    .select(['event_id', 'journey_id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .execute();
}

/** Of these journeys, the ones named by an alert outcome or an alert stop. */
export async function findAlertedJourneyIds(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<string[]> {
  if (input.journeyIds.length === 0) return [];
  const ids = sql`any(${input.journeyIds}::text[])`;
  const { rows } = await sql<{ id: string }>`
    select distinct journey_id as id
    from journey_alert_outcomes
    where org_id = ${input.orgId}
      and workspace_id = ${input.workspaceId}
      and journey_id = ${ids}
    union
    select distinct first_journey_id as id
    from journey_alert_stops
    where org_id = ${input.orgId}
      and workspace_id = ${input.workspaceId}
      and first_journey_id = ${ids}
  `.execute(executor);
  return rows.map((row) => row.id);
}

/** Of these journey ids, the ones PostgreSQL currently holds in `linked_journeys`. */
export async function findExistingJourneyIds(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<string[]> {
  if (input.journeyIds.length === 0) return [];
  const rows = await executor
    .selectFrom('linked_journeys')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.journeyIds}::text[])`)
    .execute();
  return rows.map((row) => row.id);
}

export interface HeldJourney {
  readonly id: string;
  /** The run that wrote it: one a run relinked since is that run's. */
  readonly runId: string;
  readonly lastReceivedAt: Date;
  readonly eventIds: readonly string[];
  /** Whether an alert names it, whose outcome would go with it. */
  readonly alerted: boolean;
}

/** These stored journeys, each with every event it holds and whether an alert names it. */
export async function findHeldJourneys(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly journeyIds: readonly string[] },
): Promise<HeldJourney[]> {
  if (input.journeyIds.length === 0) return [];
  const { rows } = await sql<{
    id: string;
    run_id: string;
    last_received_at: Date;
    event_ids: string[];
    alerted: boolean;
  }>`
    select journey.id, journey.run_id, journey.last_received_at,
      array(
        select member.event_id from linked_journey_members member
        where member.org_id = journey.org_id
          and member.workspace_id = journey.workspace_id
          and member.journey_id = journey.id
      ) as event_ids,
      (exists (
        select 1 from journey_alert_outcomes outcome
        where outcome.org_id = journey.org_id
          and outcome.workspace_id = journey.workspace_id
          and outcome.journey_id = journey.id
      ) or exists (
        select 1 from journey_alert_stops stop
        where stop.org_id = journey.org_id
          and stop.workspace_id = journey.workspace_id
          and stop.first_journey_id = journey.id
      )) as alerted
    from linked_journeys journey
    where journey.org_id = ${input.orgId}
      and journey.workspace_id = ${input.workspaceId}
      and journey.id = any(${input.journeyIds}::text[])
  `.execute(executor);
  return rows.map((row) => ({
    id: row.id,
    runId: row.run_id,
    lastReceivedAt: row.last_received_at,
    eventIds: row.event_ids,
    alerted: row.alerted,
  }));
}

/**
 * Deletes each journey where the run that wrote it is still the one that
 * did; its members and keys go with it by cascade, and its alert outcomes in
 * the same statement. The ids it deleted.
 */
export async function deleteJourneysOfRuns(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  journeys: readonly { readonly id: string; readonly runId: string }[],
): Promise<string[]> {
  if (journeys.length === 0) return [];
  const { rows } = await sql<{ id: string }>`
    with gone as (
      delete from linked_journeys journey
      using unnest(
        ${journeys.map((journey) => journey.id)}::text[],
        ${journeys.map((journey) => journey.runId)}::uuid[]
      ) as u(id, run_id)
      where journey.org_id = ${scope.orgId}
        and journey.workspace_id = ${scope.workspaceId}
        and journey.id = u.id
        and journey.run_id = u.run_id
      returning journey.id
    ),
    outcomes as (
      delete from journey_alert_outcomes outcome
      using gone
      where outcome.org_id = ${scope.orgId}
        and outcome.workspace_id = ${scope.workspaceId}
        and outcome.journey_id = gone.id
    )
    select id from gone
  `.execute(executor);
  return rows.map((row) => row.id);
}

/** Deletes these stored events. How many it deleted. */
export async function deleteEvents(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly eventIds: readonly string[] },
): Promise<number> {
  if (input.eventIds.length === 0) return 0;
  const result = await executor
    .deleteFrom('journey_events')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('event_id', '=', sql<string>`any(${input.eventIds}::text[])`)
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

/**
 * Of these calls, the ones still waiting to be linked: a read of one is no
 * journey's yet, and is kept.
 */
export async function findPendingCallsOf(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly callIds: readonly string[] },
): Promise<string[]> {
  if (input.callIds.length === 0) return [];
  const rows = await executor
    .selectFrom('journey_ingest_calls')
    .select('id')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.callIds)
    .where('linked_run_id', 'is', null)
    .execute();
  return rows.map((row) => row.id);
}
