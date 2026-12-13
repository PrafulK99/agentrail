import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { DatabaseExecutor } from '@agentrail/db';

import { STORED_WORK, pendingLedgerCalls } from './repository.js';

interface WorkspaceScope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * Which of these workspaces stored a linking run that started at or after
 * `since`, each read by both of its predicates through
 * `journey_linking_runs_workspace_idx`: the sweep's stall check, over the
 * scopes its pending read named.
 */
export async function findWorkspacesLinkedSince(
  executor: DatabaseExecutor,
  scopes: readonly WorkspaceScope[],
  since: Date,
): Promise<WorkspaceScope[]> {
  if (scopes.length === 0) return [];
  return executor
    .selectFrom('journey_linking_runs')
    .select(['org_id as orgId', 'workspace_id as workspaceId'])
    .distinct()
    .where((eb) =>
      eb.or(
        scopes.map((scope) =>
          eb.and([
            eb('org_id', '=', scope.orgId),
            eb('workspace_id', '=', scope.workspaceId),
          ]),
        ),
      ),
    )
    .where('started_at', '>=', since)
    .execute();
}

/**
 * A pending call received at or before `receivedBy`, ClickHouse's copy held
 * or not (`pendingLedgerCalls`), or only those it holds, on the stored
 * index's own predicate: filtering the union's rows instead would read every
 * call it does not hold yet, which is unbounded while the ingest worker is
 * behind. Either way an index range on the time received, stopping at its
 * first row.
 */
async function hasCallReceivedBy(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: { readonly receivedBy: Date; readonly storedOnly: boolean },
): Promise<boolean> {
  const call = input.storedOnly
    ? await executor
        .selectFrom('journey_ingest_calls')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('linked_run_id', 'is', null)
        .where(pipelineStorage(executor).stored())
        .where(STORED_WORK)
        .where('received_at', '<=', input.receivedBy)
        .limit(1)
        .executeTakeFirst()
    : await executor
        .selectFrom(pendingLedgerCalls(executor, [scope]).as('ledger'))
        .select('ledger.id')
        .where('ledger.received_at', '<=', input.receivedBy)
        .limit(1)
        .executeTakeFirst();
  return call !== undefined;
}

/**
 * Whether the workspace holds work no run has linked, received at or before
 * `receivedBy`: a pending call or a call's pending telemetry work. With
 * `storedOnly`, for a workspace whose linker reads only ClickHouse, a call
 * ClickHouse does not hold yet is not work a run can take, as the sweep's
 * pending read holds. Telemetry work is probed a call at a time from its
 * pending index, and stops at the first call old enough.
 */
export async function hasWorkReceivedBy(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  input: { readonly receivedBy: Date; readonly storedOnly: boolean },
): Promise<boolean> {
  if (await hasCallReceivedBy(executor, scope, input)) return true;
  let work = executor
    .selectFrom('journey_telemetry_work as w')
    .innerJoin('journey_ingest_calls as c', (join) =>
      join
        .onRef('c.org_id', '=', 'w.org_id')
        .onRef('c.workspace_id', '=', 'w.workspace_id')
        .onRef('c.id', '=', 'w.call_id'),
    )
    .select('w.call_id')
    .where('w.org_id', '=', scope.orgId)
    .where('w.workspace_id', '=', scope.workspaceId)
    .where('w.linked_run_id', 'is', null)
    .where('c.received_at', '<=', input.receivedBy);
  if (input.storedOnly)
    work = work.where(pipelineStorage(executor).stored('c'));
  return (await work.limit(1).executeTakeFirst()) !== undefined;
}
