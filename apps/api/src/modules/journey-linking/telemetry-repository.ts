import { sql, type DatabaseExecutor } from '@agentrail/db';

import {
  IDS_PER_READ,
  inChunks,
  readInChunks,
  ROWS_PER_MARK_LINKED,
} from './repository.js';

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * These calls' telemetry work no run has linked, in call then trace order,
 * `IDS_PER_READ` calls a read. The calls are read in PostgreSQL's uuid order,
 * which their lowercase text sorts in, so the reads' rows join in the order
 * one read of every call gives: a run admits traces in that order until its
 * budget is spent.
 */
export function findPendingTelemetryWork(
  executor: DatabaseExecutor,
  scope: Scope,
  callIds: readonly string[],
) {
  return readInChunks([...new Set(callIds)].sort(), IDS_PER_READ, (chunk) =>
    executor
      .selectFrom('journey_telemetry_work')
      .select(['call_id', 'trace_id', 'records'])
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where('call_id', '=', sql<string>`any(${chunk}::uuid[])`)
      .where('linked_run_id', 'is', null)
      .orderBy('call_id')
      .orderBy('trace_id')
      .execute(),
  );
}

/** Selected trace groups complete independently of the call's base event pass. */
export function markTelemetryWorkLinked(
  executor: DatabaseExecutor,
  scope: Scope,
  groups: readonly { call_id: string; trace_id: string }[],
  runId: string,
) {
  return inChunks(groups, ROWS_PER_MARK_LINKED, (chunk) =>
    executor
      .updateTable('journey_telemetry_work')
      .set({ linked_run_id: runId })
      .where('org_id', '=', scope.orgId)
      .where('workspace_id', '=', scope.workspaceId)
      .where(
        sql<boolean>`(call_id, trace_id) in (select * from unnest(${chunk.map((group) => group.call_id)}::uuid[], ${chunk.map((group) => group.trace_id)}::text[]))`,
      )
      .where('linked_run_id', 'is', null)
      .execute(),
  );
}
