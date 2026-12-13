import { pipelineStorage } from '../../ports/pipeline-storage.js';
import type { JourneyStorageMode } from '../../ports/raw-pipeline.js';
import {
  type DatabaseExecutor,
  type JourneyActorKind,
  sql,
} from '@agentrail/db';

import type { RawStoreMode } from '../../ports/raw-event-store.js';

import type { WorkspaceScope } from './service.js';

/**
 * The queries of `journey-relabel` (`relabel.ts`): operator work with no
 * tenant, as `agent-tool-calls` is (agentrail/packages/db/AGENTS.md), that reads and
 * writes each workspace by its own scope.
 */

/**
 * A page of the workspaces that hold a stored journey, in org and workspace
 * order after `after`; only those named, where `workspaceIds` names some.
 * With `includeSettled`, also includes `clickhouse_settled` workspaces with a
 * non-null settled watermark whose PostgreSQL hot rows may already be pruned.
 */
export async function findWorkspacesWithJourneys(
  executor: DatabaseExecutor,
  input: {
    readonly after: WorkspaceScope | null;
    readonly limit: number;
    readonly workspaceIds: readonly string[] | null;
    readonly includeSettled?: boolean;
  },
): Promise<WorkspaceScope[]> {
  if (!input.includeSettled) {
    let query = executor
      .selectFrom('linked_journeys')
      .select(['org_id as orgId', 'workspace_id as workspaceId'])
      .distinct()
      .orderBy('org_id')
      .orderBy('workspace_id')
      .limit(input.limit);
    if (input.after !== null)
      query = query.where(
        sql<boolean>`(org_id, workspace_id) > (${input.after.orgId}::uuid, ${input.after.workspaceId}::uuid)`,
      );
    if (input.workspaceIds !== null)
      query = query.where('workspace_id', 'in', input.workspaceIds);
    return query.execute();
  }
  const { rows } = await sql<{ orgId: string; workspaceId: string }>`
    select org_id as "orgId", workspace_id as "workspaceId"
    from (
      select distinct org_id, workspace_id from linked_journeys
      ${pipelineStorage(executor).settledWorkspaces}
    ) w
    where true
      ${
        input.after === null
          ? sql``
          : sql`and (w.org_id, w.workspace_id) > (${input.after.orgId}::uuid, ${input.after.workspaceId}::uuid)`
      }
      ${
        input.workspaceIds === null
          ? sql``
          : sql`and w.workspace_id = any(${input.workspaceIds}::uuid[])`
      }
    order by w.org_id, w.workspace_id
    limit ${input.limit}
  `.execute(executor);
  return rows;
}

/** Storage mode and settled watermark for one workspace. */
export function findWorkspaceJourneyStorage(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<
  | {
      readonly journeyMode: JourneyStorageMode;
      readonly pipelineMode: RawStoreMode;
      readonly flushedBefore: Date | null;
    }
  | undefined
> {
  return executor
    .selectFrom('workspaces')
    .select([
      pipelineStorage(executor).journeyMode.as('journeyMode'),
      pipelineStorage(executor).mode('workspaces').as('pipelineMode'),
      pipelineStorage(executor).flushedBefore.as('flushedBefore'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirst();
}

/**
 * A page of a workspace's stored journeys, by id: each one's id and how many
 * steps it holds, and nothing else, so a page of long journeys costs a list
 * of numbers.
 */
export function findJourneyStepCounts(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    readonly after: string | null;
    readonly limit: number;
    readonly minLastReceivedAt?: Date;
  },
) {
  let query = executor
    .selectFrom('linked_journeys')
    .select([
      'id',
      sql<number>`jsonb_array_length(detail -> 'journey' -> 'events')`.as(
        'steps',
      ),
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId);
  if (input.minLastReceivedAt !== undefined)
    query = query.where('last_received_at', '>=', input.minLastReceivedAt);
  if (input.after !== null) query = query.where('id', '>', input.after);
  return query.orderBy('id').limit(input.limit).execute();
}

/** These stored journeys of a workspace, by id, with what their row says of who walked them. */
export function findJourneysById(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly ids: readonly string[] },
) {
  return executor
    .selectFrom('linked_journeys')
    .select([
      'id',
      'run_id',
      'detail',
      'first_received_at',
      'last_received_at',
      'actor_kind',
      'actor_name',
      'actor_basis',
      'actor_signed_in',
      'actor_harness',
      'actor_model',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', 'in', input.ids)
    .orderBy('id')
    .execute();
}

/** Current PostgreSQL versions of these journey ids, for reopened/unpruned checks. */
export function findExistingJourneyVersions(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { readonly ids: readonly string[] },
) {
  if (input.ids.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('linked_journeys')
    .select(['id', 'run_id', 'last_received_at'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', sql<string>`any(${input.ids}::text[])`)
    .execute();
}

export interface RelabelledRow {
  readonly id: string;
  /** The run that wrote the row read: a run since has relinked it, and it is left to that run. */
  readonly runId: string;
  readonly actorKind: JourneyActorKind;
  readonly actorName: string | null;
  readonly actorBasis: 'verified' | 'declared' | 'observed' | null;
  readonly actorSignedIn: boolean;
  readonly actorHarness: string | null;
  readonly actorModel: string | null;
  readonly detail: string;
}

/**
 * Writes each journey's labels where the run that wrote it is still the one
 * that did: one a run relinked since is that run's, and is not touched. Its
 * steps, members, links and id are never written. Returns the updated ids.
 */
export async function updateJourneyLabelsReturningIds(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  rows: readonly RelabelledRow[],
): Promise<string[]> {
  if (rows.length === 0) return [];
  const column = <T>(of: (row: RelabelledRow) => T): T[] => rows.map(of);
  const { rows: updated } = await sql<{ id: string }>`
    update linked_journeys journey
    set actor_kind = u.kind::journey_actor_kind,
      actor_name = u.name,
      actor_basis = u.basis::journey_actor_basis,
      actor_signed_in = u.signed_in,
      actor_harness = u.harness,
      actor_model = u.model,
      detail = u.detail::jsonb
    from unnest(
      ${column((row) => row.id)}::text[],
      ${column((row) => row.runId)}::uuid[],
      ${column((row) => row.actorKind)}::text[],
      ${column((row) => row.actorName)}::text[],
      ${column((row) => row.actorBasis)}::text[],
      ${column((row) => row.actorSignedIn)}::boolean[],
      ${column((row) => row.actorHarness)}::text[],
      ${column((row) => row.actorModel)}::text[],
      ${column((row) => row.detail)}::text[]
    ) as u(id, run_id, kind, name, basis, signed_in, harness, model, detail)
    where journey.org_id = ${scope.orgId}
      and journey.workspace_id = ${scope.workspaceId}
      and journey.id = u.id
      and journey.run_id = u.run_id
    returning journey.id
  `.execute(executor);
  return updated.map((row) => row.id);
}
