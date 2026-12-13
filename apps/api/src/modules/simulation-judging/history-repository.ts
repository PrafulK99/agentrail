import { sql, type DatabaseExecutor } from '@agentrail/db';

import {
  endedByPersonaFailure,
  endedByProviderRefusal,
  neverReachedModel,
} from '../../domain/simulation-run-exclusions.js';
import {
  CHOICE_KINDS,
  PIPELINE_KIND_PARTS,
  type JudgedKind,
} from './catalogue.js';
import type { WorkspaceScope } from './judging-repository.js';

import { isJobAsk } from './validity.js';

const eligibleKind = sql`(
  c.kind <> all(${[...CHOICE_KINDS]}::simulation_data_point_kind[])
  or not ${isJobAsk}
)`;

/**
 * Kysely queries for judging history: which runs a backfill or a re-judge
 * names, and the daily backstop's read with no tenant, which reads ids only
 * and hands each to a workspace-scoped job (`agentrail/packages/db/AGENTS.md`).
 */

/** One page of a list read in id order: the ids after `after`, at most `limit`. */
export interface IdPage {
  readonly after: string | null;
  readonly limit: number;
}

/**
 * Each run whose current answer to a kind is on an earlier version than the
 * code's (`versions`), or judging failed (`failed`), with those kinds.
 */
export async function listRunsToJudgeAgain(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & {
    readonly reason: 'versions' | 'failed';
    readonly versions: Readonly<Record<JudgedKind, number>>;
    readonly kinds: readonly JudgedKind[];
    readonly page: IdPage;
  },
): Promise<{ readonly runId: string; readonly kinds: JudgedKind[] }[]> {
  if (scope.kinds.length === 0) return [];
  const kinds = [...scope.kinds];
  const versions = kinds.map((kind) => scope.versions[kind]);
  const { rows } = await sql<{
    run_id: string;
    kinds: JudgedKind[];
  }>`
    select c.run_id, array_agg(c.kind::text order by c.kind) as kinds
    from simulation_data_point_coverage c
    join simulation_runs on simulation_runs.org_id = c.org_id
      and simulation_runs.workspace_id = c.workspace_id
      and simulation_runs.id = c.run_id
    join unnest(
      ${kinds}::simulation_data_point_kind[],
      ${versions}::smallint[]
    ) as v (kind, version) on v.kind = c.kind
    where c.org_id = ${scope.orgId}
      and c.workspace_id = ${scope.workspaceId}
      and c.is_current
      and ${eligibleKind}
      and ${scope.reason === 'versions' ? sql`c.version <> v.version` : sql`c.outcome = 'failed'`}
      ${scope.page.after === null ? sql`` : sql`and c.run_id > ${scope.page.after}`}
    group by c.run_id
    order by c.run_id
    limit ${scope.page.limit}
  `.execute(executor);
  return rows.map((row) => ({ runId: row.run_id, kinds: row.kinds }));
}

/**
 * Runs whose latest judged pass read another vault version than this one,
 * by run id (`vault`).
 */
export async function listRunsOnOtherVault(
  executor: DatabaseExecutor,
  scope: WorkspaceScope & { readonly versionId: string; readonly page: IdPage },
): Promise<string[]> {
  const { rows } = await sql<{ run_id: string }>`
    select run_id from (
      select distinct on (run_id) run_id, brand_vault_version_id
      from simulation_judging_passes
      where org_id = ${scope.orgId}
        and workspace_id = ${scope.workspaceId}
        and state = 'judged'
      order by run_id, ended_at desc
    ) latest
    where brand_vault_version_id <> ${scope.versionId}
      ${scope.page.after === null ? sql`` : sql`and run_id > ${scope.page.after}`}
    order by run_id
    limit ${scope.page.limit}
  `.execute(executor);
  return rows.map((row) => row.run_id);
}

/**
 * The backstop's second read: runs whose current answer to a kind failed for
 * a reason on our side (`causes`) -- a provider that refused our account or
 * kept failing, a key not set -- each with the pass that failed and those
 * kinds, in live workspaces of active organizations, oldest failure first.
 * Like the first, it leaves out what the start would skip: a run back in the
 * queue, or one the provider's refusal ended (a later attempt can end so
 * after an earlier one was judged). Ids only, like the first.
 */
export async function listRunsFailedOnOurSide(
  executor: DatabaseExecutor,
  input: {
    readonly causes: readonly string[];
    readonly kinds: readonly JudgedKind[];
    readonly limit: number;
  },
): Promise<
  {
    readonly org_id: string;
    readonly workspace_id: string;
    readonly run_id: string;
    readonly pass_id: string;
    readonly kinds: JudgedKind[];
  }[]
> {
  const { rows } = await sql<{
    org_id: string;
    workspace_id: string;
    run_id: string;
    pass_id: string;
    kinds: JudgedKind[];
  }>`
    select c.org_id, c.workspace_id, c.run_id, c.pass_id,
      array_agg(c.kind::text order by c.kind) as kinds
    from simulation_data_point_coverage c
    join simulation_runs on simulation_runs.org_id = c.org_id
      and simulation_runs.workspace_id = c.workspace_id
      and simulation_runs.id = c.run_id
    join workspaces w on w.org_id = c.org_id and w.id = c.workspace_id
      and w.deleted_at is null
    join organizations o on o.id = c.org_id and o.status = 'active'
    where c.is_current
      and ${eligibleKind}
      and c.outcome = 'failed'
      and simulation_runs.state = 'ended'
      and simulation_runs.ending <> 'could_not_start'
      and not ${endedByProviderRefusal()}
      and not ${neverReachedModel}
      and (
        c.failure_type in ('provider_error', 'refused', 'internal_error')
        or (c.failure_type is null and c.failure_cause = any(${[...input.causes]}::text[]))
      )
      and c.kind = any(${[...input.kinds]}::simulation_data_point_kind[])
    group by c.org_id, c.workspace_id, c.run_id, c.pass_id
    order by min(c.created_at), c.run_id
    limit ${input.limit}
  `.execute(executor);
  return rows;
}

/**
 * The backstop: ended runs that are not baseline runs, that neither the AI
 * model provider's refusal nor the simulated user's failure ended, that
 * reached their model, and that no judging pass has started. The query
 * joins live workspaces and active organizations, returning ids oldest first. A test run that ended on Argus's
 * side is sent too while its test is still open: judging skips it and tells
 * the test it settled, so a lost send never holds a test open.
 */
export function listUnjudgedRuns(executor: DatabaseExecutor, limit: number) {
  return executor
    .selectFrom('simulation_runs')
    .innerJoin('workspaces', (join) =>
      join
        .onRef('workspaces.org_id', '=', 'simulation_runs.org_id')
        .onRef('workspaces.id', '=', 'simulation_runs.workspace_id'),
    )
    .innerJoin('organizations', 'organizations.id', 'simulation_runs.org_id')
    .select([
      'simulation_runs.org_id',
      'simulation_runs.workspace_id',
      'simulation_runs.id',
      'simulation_runs.current_execution_id',
    ])
    .where('simulation_runs.state', '=', 'ended')
    .where('simulation_runs.run_kind', '<>', 'baseline')
    .where('simulation_runs.judging_started_at', 'is', null)
    .where(
      sql<boolean>`((simulation_runs.ending <> 'could_not_start'
          and not ${endedByProviderRefusal()}
          and not ${endedByPersonaFailure}
          and not ${neverReachedModel})
        or exists (select 1 from simulation_tests open_test
          where open_test.org_id = simulation_runs.org_id
            and open_test.workspace_id = simulation_runs.workspace_id
            and open_test.id = simulation_runs.test_id
            and open_test.ended_at is null))`,
    )
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .orderBy('simulation_runs.ended_at')
    .limit(limit)
    .execute();
}

/**
 * Automatic background backfill read (cross-workspace, IDs only): live
 * workspaces of active organizations that still have ended runs with a judged
 * pass for `current_execution_id` lacking an `is_current` pass.
 */
export async function listWorkspacesNeedingConclusionBackfill(
  executor: DatabaseExecutor,
  limit: number,
): Promise<{ readonly org_id: string; readonly workspace_id: string }[]> {
  const { rows } = await sql<{ org_id: string; workspace_id: string }>`
    select distinct r.org_id, r.workspace_id
    from simulation_runs r
    join workspaces w on w.org_id = r.org_id and w.id = r.workspace_id
      and w.deleted_at is null
    join organizations o on o.id = r.org_id and o.status = 'active'
    where r.state = 'ended'
      and r.current_execution_id is not null
      and exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id
          and p.run_id = r.id and p.execution_id = r.current_execution_id
          and p.state = 'judged'
      )
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id
          and p.run_id = r.id and p.is_current
      )
    order by r.org_id, r.workspace_id
    limit ${limit}
  `.execute(executor);
  return rows;
}

/**
 * Automatic background backfill read (cross-workspace, IDs only): live
 * workspaces of active organizations that still have credit/quota-refused
 * runs lacking an `excluded_provider_credit` current pass.
 */
export async function listWorkspacesNeedingBillingCleanup(
  executor: DatabaseExecutor,
  limit: number,
): Promise<{ readonly org_id: string; readonly workspace_id: string }[]> {
  const { rows } = await sql<{ org_id: string; workspace_id: string }>`
    select distinct r.org_id, r.workspace_id
    from simulation_runs r
    join simulation_executions e on e.org_id = r.org_id
      and e.workspace_id = r.workspace_id and e.id = r.current_execution_id
    join workspaces w on w.org_id = r.org_id and w.id = r.workspace_id
      and w.deleted_at is null
    join organizations o on o.id = r.org_id and o.status = 'active'
    where r.state = 'ended'
      and r.ending = 'agent_failed'
      and r.brand_vault_version_id is not null
      and r.agent_fingerprint is not null
      and r.setup_fingerprint is not null
      and e.provider_refusal->>'reason' in ('credit', 'quota')
      and e.provider_refused_at <= e.ended_at
      and (e.provider_answered_at is null or e.provider_refused_at > e.provider_answered_at)
      and not exists (
        select 1 from simulation_execution_usage u
        where u.org_id = r.org_id and u.workspace_id = r.workspace_id
          and u.execution_id = r.current_execution_id and u.output_tokens <> 0
      )
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id
          and p.run_id = r.id and p.is_current
          and p.execution_id = e.id
          and p.run_validity = 'excluded_provider_credit'
      )
    order by r.org_id, r.workspace_id
    limit ${limit}
  `.execute(executor);
  return rows;
}

/**
 * Automatic background version backfill read (cross-workspace, IDs only):
 * ended valid runs, already judged, in live workspaces of active
 * organizations, with each kind the run is judged for (a job ask
 * leaving out the choice kinds) whose current answer is on an older version
 * than `versions` or that has no current answer at all -- a kind added after
 * the run was judged, such as `visited_docs`. A permanently unobservable
 * answer counts as current. Runs currently judging are left out; newest
 * first.
 */
export async function listRunsWithOutdatedVersions(
  executor: DatabaseExecutor,
  input: {
    readonly versions: Readonly<Record<JudgedKind, number>>;
    readonly limit: number;
  },
): Promise<
  {
    readonly org_id: string;
    readonly workspace_id: string;
    readonly run_id: string;
    readonly latest_pass_id: string;
    readonly kinds: JudgedKind[];
  }[]
> {
  const parts = PIPELINE_KIND_PARTS;
  const kinds = [...new Set(Object.values(parts).flat())];
  const versions = kinds.map((kind) => input.versions[kind]);
  const { rows } = await sql<{
    org_id: string;
    workspace_id: string;
    run_id: string;
    latest_pass_id: string;
    kinds: JudgedKind[];
  }>`
    select simulation_runs.org_id, simulation_runs.workspace_id,
      simulation_runs.id as run_id,
      latest.pass_id as latest_pass_id,
      needed.kinds
    from simulation_runs
    join workspaces w on w.org_id = simulation_runs.org_id
      and w.id = simulation_runs.workspace_id
      and w.deleted_at is null
    join organizations o on o.id = simulation_runs.org_id
      and o.status = 'active'
    left join scenario_versions sv on sv.org_id = simulation_runs.org_id
      and sv.workspace_id = simulation_runs.workspace_id
      and sv.id = simulation_runs.scenario_version_id
    cross join lateral (
      select max(c.pass_id::text) as pass_id
      from simulation_data_point_coverage c
      where c.org_id = simulation_runs.org_id
        and c.workspace_id = simulation_runs.workspace_id
        and c.run_id = simulation_runs.id
        and c.is_current
    ) latest
    cross join lateral (
      select array_agg(applies.kind::text order by applies.kind::text) as kinds
      from unnest(
        ${[...parts.everyRun]}::simulation_data_point_kind[]
        || case when simulation_runs.test_id is null
          then '{}'::simulation_data_point_kind[]
          else ${[...parts.testRun]}::simulation_data_point_kind[] end
        || case when simulation_runs.workflow_version_id is not null
          then ${[...parts.workflowRun]}::simulation_data_point_kind[]
          when sv.judge_instructions is not null
          then ${[...parts.standaloneJudge]}::simulation_data_point_kind[]
          else '{}'::simulation_data_point_kind[] end
      ) as applies (kind)
      join unnest(
        ${kinds}::simulation_data_point_kind[],
        ${versions}::smallint[]
      ) as v (kind, version) on v.kind = applies.kind
      where not (
          applies.kind = any(${[...CHOICE_KINDS]}::simulation_data_point_kind[])
          and ${isJobAsk}
        )
        and not exists (
          select 1 from simulation_data_point_coverage c
          where c.org_id = simulation_runs.org_id
            and c.workspace_id = simulation_runs.workspace_id
            and c.run_id = simulation_runs.id
            and c.kind = applies.kind
            and c.is_current
            and (
              c.version = v.version
              or (c.outcome = 'failed' and c.failure_type = 'unobservable')
            )
        )
    ) needed
    where latest.pass_id is not null
      and needed.kinds is not null
      and simulation_runs.state = 'ended'
      and simulation_runs.run_kind <> 'baseline'
      and simulation_runs.ending <> 'could_not_start'
      and not ${endedByProviderRefusal()}
      and not ${endedByPersonaFailure}
      and not ${neverReachedModel}
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = simulation_runs.org_id
          and p.workspace_id = simulation_runs.workspace_id
          and p.run_id = simulation_runs.id
          and (
            p.state = 'judging'
            or (p.is_current and p.run_validity = 'excluded_provider_credit')
            or (p.state = 'no_record' and p.execution_id = simulation_runs.current_execution_id)
            or (p.state = 'failed' and p.ended_at > now() - interval '24 hours')
          )
      )
    order by simulation_runs.ended_at desc nulls last, simulation_runs.id desc
    limit ${input.limit}
  `.execute(executor);
  return rows;
}
