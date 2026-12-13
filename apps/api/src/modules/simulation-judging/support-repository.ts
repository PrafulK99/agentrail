import { sql, type DatabaseExecutor } from '@agentrail/db';

import {
  endedByProviderRefusal,
  neverReachedModel,
} from '../../domain/simulation-run-exclusions.js';
import type { JudgedKind } from './catalogue.js';

/**
 * The reads `support:judging` plans from. Operator work with no tenant, like
 * the support commands and the admin panel: it reads ids and counts across
 * workspaces, returns nothing to any tenant, and each workspace it names is
 * judged again by a job that carries both scope predicates.
 */

export interface StaleKindRow {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly kind: JudgedKind;
  readonly runs: number;
  /** The workspace's runs across every kind, each once. */
  readonly workspace_runs: number;
  /** The products the runs mention, which the reason against may be asked about. */
  readonly mentioned: number;
}

/**
 * Per workspace and kind, the runs whose current answer is on another
 * version than the code's (`versions`), or failed judging (`failed`), in
 * live workspaces of active organizations -- with the final choice those
 * kinds ask again alongside them. A run judging never judges now (the
 * provider's refusal ended it, or it never reached its model) is left out.
 */
export async function listRunsToJudgeAgainEverywhere(
  executor: DatabaseExecutor,
  input: {
    readonly reason: 'versions' | 'failed';
    readonly versions: Readonly<Record<JudgedKind, number>>;
    readonly kinds: readonly JudgedKind[];
    readonly workspaceId?: string | undefined;
  },
): Promise<StaleKindRow[]> {
  const kinds = [...input.kinds];
  const versions = kinds.map((kind) => input.versions[kind]);
  const { rows } = await sql<StaleKindRow>`
    with requested as (
      select c.org_id, c.workspace_id, c.run_id, c.kind
      from simulation_data_point_coverage c
      join unnest(${kinds}::simulation_data_point_kind[], ${versions}::smallint[])
        as v (kind, version) on v.kind = c.kind
      join workspaces w on w.org_id = c.org_id and w.id = c.workspace_id
        and w.deleted_at is null
      join organizations o on o.id = c.org_id and o.status = 'active'
      join simulation_runs
        on simulation_runs.org_id = c.org_id
        and simulation_runs.workspace_id = c.workspace_id
        and simulation_runs.id = c.run_id
      where c.is_current
        and ${input.reason === 'versions' ? sql`c.version <> v.version` : sql`c.outcome = 'failed'`}
        and not ${endedByProviderRefusal()}
        and not ${neverReachedModel}
        ${input.workspaceId === undefined ? sql`` : sql`and c.workspace_id = ${input.workspaceId}`}
    ),
    -- What judging will ask: the reason against waits on the final choice,
    -- so each is asked again with the other.
    stale as (
      select org_id, workspace_id, run_id, kind from requested
      union
      select org_id, workspace_id, run_id,
        (case when kind = 'final_choice' then 'reason_against' else 'final_choice' end)::simulation_data_point_kind
      from requested
      where kind in ('final_choice', 'reason_against')
    )
    select s.org_id, s.workspace_id, s.kind, count(*)::int as runs,
      (select count(distinct w.run_id) from stale w
        where w.org_id = s.org_id and w.workspace_id = s.workspace_id)::int as workspace_runs,
      coalesce(sum((select count(*) from simulation_data_points d
        where d.org_id = s.org_id and d.workspace_id = s.workspace_id and d.run_id = s.run_id
          and d.kind = 'mentioned' and d.is_current)), 0)::int as mentioned
    from stale s
    group by s.org_id, s.workspace_id, s.kind
    order by s.org_id, s.workspace_id, s.kind`.execute(executor);
  return rows;
}

/** Live workspaces of active organizations with a judged run, or the one asked for. */
export function listJudgedWorkspaces(
  executor: DatabaseExecutor,
  input: {
    readonly workspaceId?: string | undefined;
    /** One page in id order: the workspaces after `after`, at most `limit`. */
    readonly after: string | null;
    readonly limit: number;
  },
) {
  const query = executor
    .selectFrom('workspaces as w')
    .innerJoin('organizations as o', 'o.id', 'w.org_id')
    .select(['w.org_id', 'w.id'])
    .where('w.deleted_at', 'is', null)
    .where('o.status', '=', 'active')
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('simulation_judging_passes as p')
          .select('p.id')
          .whereRef('p.org_id', '=', 'w.org_id')
          .whereRef('p.workspace_id', '=', 'w.id')
          .where('p.state', '=', 'judged'),
      ),
    )
    .orderBy('w.id')
    .limit(input.limit);
  const after =
    input.after === null ? query : query.where('w.id', '>', input.after);
  return (
    input.workspaceId === undefined
      ? after
      : after.where('w.id', '=', input.workspaceId)
  ).execute();
}

export interface OtherVaultRow {
  readonly org_id: string;
  readonly workspace_id: string;
  /** The version the runs were compared with, as given. */
  readonly version_id: string;
  readonly runs: number;
  /** Runs with a workflow version, which ask the claimed outcome. */
  readonly experience_runs: number;
  readonly mentioned: number;
}

/**
 * Per workspace, the runs whose latest judged pass read another vault
 * version than the one given for it, with the rows their questions would
 * read again.
 */
export async function countRunsOnOtherVault(
  executor: DatabaseExecutor,
  versions: readonly {
    readonly orgId: string;
    readonly workspaceId: string;
    readonly versionId: string;
  }[],
): Promise<OtherVaultRow[]> {
  if (versions.length === 0) return [];
  const { rows } = await sql<OtherVaultRow>`
    with latest_version (org_id, workspace_id, version_id) as (
      select * from unnest(
        ${versions.map((one) => one.orgId)}::uuid[],
        ${versions.map((one) => one.workspaceId)}::uuid[],
        ${versions.map((one) => one.versionId)}::uuid[]
      )
    ),
    latest_pass as (
      select distinct on (p.run_id) p.org_id, p.workspace_id, p.run_id,
        p.brand_vault_version_id
      from simulation_judging_passes p
      join latest_version v on v.org_id = p.org_id and v.workspace_id = p.workspace_id
      where p.state = 'judged'
      order by p.run_id, p.ended_at desc
    ),
    stale as (
      select l.org_id, l.workspace_id, l.run_id, v.version_id
      from latest_pass l
      join latest_version v on v.org_id = l.org_id and v.workspace_id = l.workspace_id
      where l.brand_vault_version_id <> v.version_id
    )
    select s.org_id, s.workspace_id, s.version_id, count(*)::int as runs,
      (count(*) filter (where r.workflow_version_id is not null))::int as experience_runs,
      coalesce(sum((select count(*) from simulation_data_points d
        where d.org_id = s.org_id and d.workspace_id = s.workspace_id and d.run_id = s.run_id
          and d.kind = 'mentioned' and d.is_current)), 0)::int as mentioned
    from stale s
    join simulation_runs r on r.org_id = s.org_id and r.workspace_id = s.workspace_id
      and r.id = s.run_id
    group by s.org_id, s.workspace_id, s.version_id
    order by s.org_id, s.workspace_id`.execute(executor);
  return rows;
}

/** The audit fact an earlier apply with this execution reference wrote, if any. */
export function findJudgingSupportExecution(
  executor: DatabaseExecutor,
  input: { readonly operatorRef: string; readonly executionId: string },
) {
  return executor
    .selectFrom('audit_events')
    .select(['metadata'])
    .where('actor_type', '=', 'support')
    .where('actor_ref', '=', input.operatorRef)
    .where('action', '=', 'support.judging_requested')
    .where(sql<boolean>`metadata ->> 'executionId' = ${input.executionId}`)
    .executeTakeFirst();
}
