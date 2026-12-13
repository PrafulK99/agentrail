import { sql, type DatabaseExecutor } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';

import type { WorkspaceScope } from './service.js';

/**
 * The queries of `journey-raw-facts` (`raw-facts-backfill.ts`): operator work
 * with no tenant, as `journey-relabel` is (agentrail/packages/db/AGENTS.md), that reads
 * and writes each workspace by its own scope.
 */

/**
 * A page of a workspace's stored journeys the linker wrote before it kept
 * their raw facts, by id: each one's id, the run that wrote it and its entry.
 */
export function findJourneysWithoutRawFacts(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly after: string | null;
    readonly limit: number;
  },
) {
  let query = executor
    .selectFrom('linked_journeys')
    .select(['id', 'run_id', 'entry_event_id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('first_received_at', 'is', null);
  if (input.after !== null) query = query.where('id', '>', input.after);
  return query.orderBy('id').limit(input.limit).execute();
}

/** How many of a workspace's stored journeys still have no raw facts. */
export async function countJourneysWithoutRawFacts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<number> {
  const row = await executor
    .selectFrom('linked_journeys')
    .select((eb) => eb.fn.countAll<string>().as('journeys'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('first_received_at', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.journeys);
}

export interface RawFactsRow {
  readonly id: string;
  /** The run that wrote the row read: a run since has relinked it, with its own facts. */
  readonly runId: string;
  readonly diagnosticOnly: boolean;
  readonly firstReceivedAt: Date;
}

/**
 * Writes each journey's raw facts where the run that wrote it is still the
 * one that did and none are written yet: a journey a run relinked since
 * carries the facts that run wrote. How many it wrote.
 */
export async function writeRawFacts(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  rows: readonly RawFactsRow[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const result = await sql`
    update linked_journeys journey
    set diagnostic_only = facts.diagnostic_only,
      first_received_at = facts.first_received_at
    from unnest(
      ${rows.map((row) => row.id)}::text[],
      ${rows.map((row) => row.runId)}::uuid[],
      ${rows.map((row) => row.diagnosticOnly)}::boolean[],
      ${rows.map((row) => row.firstReceivedAt)}::timestamptz[]
    ) as facts (id, run_id, diagnostic_only, first_received_at)
    where journey.org_id = ${scope.orgId}
      and journey.workspace_id = ${scope.workspaceId}
      and journey.id = facts.id
      and journey.run_id = facts.run_id
      and journey.first_received_at is null
  `.execute(executor);
  // PostgreSQL counts the rows every UPDATE wrote.
  if (result.numAffectedRows === undefined)
    throw new InvariantViolationError('An UPDATE came back with no row count.');
  return Number(result.numAffectedRows);
}
