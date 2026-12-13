import {
  sql,
  type DatabaseExecutor,
  type SimulationAskType,
  type SimulationJudgingStatus,
  type SimulationRunValidity,
} from '@agentrail/db';

import type { SimulationJudgingConclusion } from '@agentrail/contracts';
import { endedByProviderRefusal } from '../../domain/simulation-run-exclusions.js';
import type { IdPage } from './history-repository.js';
import type { WorkspaceScope } from './judging-repository.js';
import type { conclusionOf } from './conclusion.js';
import { isJobAsk } from './validity.js';

export type BackfillBatch = WorkspaceScope & { readonly page: IdPage };
export interface IncidentWindow {
  readonly from: Date;
  readonly to: Date;
}

/** Locks the same runs that judging publishes under. Scope and cursor come from the event. */
export async function lockBackfillRuns(
  executor: DatabaseExecutor,
  input: BackfillBatch,
  mode:
    | { readonly reason: 'conclusions' }
    | {
        readonly reason: 'billing_cleanup';
        readonly incident?: IncidentWindow | undefined;
      },
) {
  const billed =
    mode.reason === 'billing_cleanup'
      ? sql`
      r.ending = 'agent_failed'
      and r.brand_vault_version_id is not null and r.agent_fingerprint is not null
      and r.setup_fingerprint is not null
      and not exists (
        select 1 from simulation_execution_usage u
        where u.org_id = r.org_id and u.workspace_id = r.workspace_id
          and u.execution_id = r.current_execution_id and u.output_tokens <> 0
      )
      and (
        (e.provider_refusal->>'reason' in ('credit', 'quota')
          and e.provider_refused_at <= e.ended_at
          and (e.provider_answered_at is null or e.provider_refused_at > e.provider_answered_at))
        ${mode.incident === undefined ? sql`` : sql`or (r.ended_at >= ${mode.incident.from} and r.ended_at < ${mode.incident.to})`}
      )
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id and p.run_id = r.id
          and p.is_current and p.execution_id = e.id and p.run_validity = 'excluded_provider_credit'
      )
    `
      : sql`
      exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id and p.run_id = r.id
          and p.execution_id = e.id and p.state = 'judged'
      ) and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id and p.run_id = r.id and p.is_current
      )
    `;
  const { rows } = await sql<{ id: string }>`
    select r.id from simulation_runs r
    join simulation_executions e on e.org_id = r.org_id and e.workspace_id = r.workspace_id
      and e.id = r.current_execution_id
    where r.org_id = ${input.orgId} and r.workspace_id = ${input.workspaceId}
      and r.state = 'ended'
      ${input.page.after === null ? sql`` : sql`and r.id > ${input.page.after}::uuid`}
      and ${billed}
    order by r.id
    limit ${input.page.limit}
    for update of r
  `.execute(executor);
  return rows.map((row) => row.id);
}

type ConclusionRows = Parameters<typeof conclusionOf>[0]['rows'];

export interface HistoricalPass {
  readonly id: string;
  readonly run_kind: 'scenario' | 'baseline' | 'gate';
  readonly ending: import('@agentrail/db').SimulationRunEnding;
  readonly is_job_ask: boolean;
  readonly scenario_kind: import('@agentrail/db').ScenarioKind | null;
  readonly record_complete: boolean | null;
  readonly credit_refusal: boolean;
  readonly provider_refusal: boolean;
  readonly persona_failure: boolean;
  readonly coverage: ConclusionRows['coverage'];
  readonly points: ConclusionRows['dataPoints'];
}

export async function readHistoricalPasses(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  runIds: readonly string[],
): Promise<HistoricalPass[]> {
  const { rows } = await sql<HistoricalPass>`
    select p.id, simulation_runs.run_kind, simulation_runs.ending, simulation_runs.scenario_kind,
      ${isJobAsk} as is_job_ask, p.record_complete,
      coalesce(e.provider_refusal->>'reason' in ('credit', 'quota'), false) as credit_refusal,
      ${endedByProviderRefusal()} as provider_refusal,
      (simulation_runs.run_kind = 'gate' and simulation_runs.ending = 'interrupted' and e.persona_failed_at is not null) as persona_failure,
      coalesce((
        select jsonb_agg(jsonb_build_object('kind', c.kind, 'outcome', c.outcome))
        from simulation_data_point_coverage c
        join simulation_judging_passes cp
          on cp.org_id = c.org_id and cp.workspace_id = c.workspace_id and cp.id = c.pass_id
          and cp.execution_id = e.id
        where c.org_id = simulation_runs.org_id and c.workspace_id = simulation_runs.workspace_id and c.run_id = simulation_runs.id and c.is_current
          and c.kind <> 'judged_phases'
      ), '[]') as coverage,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'kind', d.kind, 'outcome', d.outcome, 'subjectHost', d.subject_host,
          'chosenProduct', case d.chosen_product_kind
            when 'unlisted' then jsonb_build_object('kind', d.chosen_product_kind, 'name', d.chosen_unlisted_name)
            else case when d.chosen_product_kind is null then null
              else jsonb_build_object('kind', d.chosen_product_kind, 'key', d.chosen_product_key)
            end
          end, 'noChoiceReason', d.no_choice_reason))
        from simulation_data_points d
        join simulation_data_point_coverage c
          on c.org_id = d.org_id and c.workspace_id = d.workspace_id and c.run_id = d.run_id
          and c.pass_id = d.pass_id and c.kind = d.kind and c.is_current and c.outcome = 'judged'
        join simulation_judging_passes dp
          on dp.org_id = d.org_id and dp.workspace_id = d.workspace_id and dp.id = d.pass_id
          and dp.execution_id = e.id
        where d.org_id = simulation_runs.org_id and d.workspace_id = simulation_runs.workspace_id and d.run_id = simulation_runs.id and d.is_current
          and d.kind in ('outcome', 'final_choice', 'company_host_visited')
      ), '[]') as points
    from simulation_runs
    join simulation_executions e on e.org_id = simulation_runs.org_id and e.workspace_id = simulation_runs.workspace_id and e.id = simulation_runs.current_execution_id
    join lateral (
      select p.id, p.record_complete
      from simulation_judging_passes p
      where p.org_id = simulation_runs.org_id and p.workspace_id = simulation_runs.workspace_id and p.run_id = simulation_runs.id
        and p.execution_id = e.id and p.state = 'judged'
      order by p.started_at desc, p.id desc limit 1
    ) p on true
    where simulation_runs.org_id = ${scope.orgId} and simulation_runs.workspace_id = ${scope.workspaceId}
      and simulation_runs.id = any(${[...runIds]}::uuid[])
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = simulation_runs.org_id and p.workspace_id = simulation_runs.workspace_id and p.run_id = simulation_runs.id and p.is_current
      )
  `.execute(executor);
  return rows;
}

export async function updateHistoricalConclusions(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  items: readonly {
    readonly id: string;
    readonly validity: SimulationRunValidity;
    readonly status: SimulationJudgingStatus;
    readonly askType: SimulationAskType;
    readonly conclusion: SimulationJudgingConclusion | null;
  }[],
) {
  const result = await sql`
    update simulation_judging_passes p
    set is_current = true, run_validity = data.validity, judging_status = data.status,
      ask_type = data."askType", conclusion = data.conclusion
    from jsonb_to_recordset(${JSON.stringify(items)}::jsonb)
      as data(id uuid, validity simulation_run_validity, status simulation_judging_status,
        "askType" simulation_ask_type, conclusion jsonb)
    where p.org_id = ${scope.orgId} and p.workspace_id = ${scope.workspaceId}
      and p.id = data.id and not p.is_current
  `.execute(executor);
  return Number(result.numAffectedRows);
}

export async function markHistoricalBillingSkips(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  runIds: readonly string[],
) {
  const selected = sql`
    select r.id from simulation_runs r
    where r.org_id = ${scope.orgId} and r.workspace_id = ${scope.workspaceId}
      and r.id = any(${[...runIds]}::uuid[])
      and not exists (
        select 1 from simulation_judging_passes p
        where p.org_id = r.org_id and p.workspace_id = r.workspace_id and p.run_id = r.id
          and p.is_current and p.execution_id = r.current_execution_id and p.run_validity = 'excluded_provider_credit'
      )`;
  // Read the eligible set again after locking for overlapping deliveries.
  const { rows } = await sql<{
    id: string;
  }>`select id from (${selected}) eligible`.execute(executor);
  const eligibleIds = rows.map((row) => row.id);
  await sql`
    update simulation_judged_phases set is_current = false
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and run_id = any(${eligibleIds}::uuid[]) and is_current
  `.execute(executor);
  await sql`
    update simulation_data_point_coverage set is_current = false
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and run_id = any(${eligibleIds}::uuid[]) and is_current and kind = 'judged_phases'
  `.execute(executor);
  await sql`
    update simulation_judging_passes
    set is_current = false
    where org_id = ${scope.orgId} and workspace_id = ${scope.workspaceId}
      and run_id = any(${eligibleIds}::uuid[]) and is_current
  `.execute(executor);
  const inserted = await sql`
    insert into simulation_judging_passes (
      org_id, workspace_id, run_id, execution_id, brand_vault_version_id,
      setup_fingerprint, agent_fingerprint, state, started_at, ended_at, is_current,
      run_validity, judging_status, ask_type, record_observability
    )
    select simulation_runs.org_id, simulation_runs.workspace_id, simulation_runs.id, simulation_runs.current_execution_id, simulation_runs.brand_vault_version_id,
      simulation_runs.setup_fingerprint, simulation_runs.agent_fingerprint, 'no_record', now(), now(), true,
      'excluded_provider_credit', 'skipped',
      (case when ${isJobAsk} then 'job'
        when simulation_runs.scenario_kind in ('head_to_head', 'not_named') then 'comparison' else 'info' end)::simulation_ask_type,
      'unobservable'
    from simulation_runs
    where simulation_runs.org_id = ${scope.orgId} and simulation_runs.workspace_id = ${scope.workspaceId}
      and simulation_runs.id = any(${eligibleIds}::uuid[])
  `.execute(executor);
  return Number(inserted.numAffectedRows);
}

/** Cursor order is the pass UUID, so a page does not move when phases are written. */
export function findPhaseBackfillPasses(
  executor: DatabaseExecutor,
  scope: { readonly orgId: string; readonly workspaceId: string },
  page: { readonly after: string | null; readonly limit: number },
) {
  const query = executor
    .selectFrom('simulation_judging_passes as p')
    .innerJoin('simulation_runs as r', (join) =>
      join
        .onRef('r.org_id', '=', 'p.org_id')
        .onRef('r.workspace_id', '=', 'p.workspace_id')
        .onRef('r.id', '=', 'p.run_id')
        .onRef('r.current_execution_id', '=', 'p.execution_id'),
    )
    .select([
      'p.id as passId',
      'p.run_id as runId',
      'p.execution_id as executionId',
    ])
    .where('p.org_id', '=', scope.orgId)
    .where('p.workspace_id', '=', scope.workspaceId)
    .where('p.is_current', '=', true)
    .where('p.state', '=', 'judged')
    .where('p.run_validity', '=', 'valid')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('simulation_judged_phases as ph')
            .select('ph.pass_id')
            .whereRef('ph.org_id', '=', 'p.org_id')
            .whereRef('ph.workspace_id', '=', 'p.workspace_id')
            .whereRef('ph.pass_id', '=', 'p.id')
            .where('ph.is_current', '=', true),
        ),
      ),
    )
    .orderBy('p.id')
    .limit(page.limit);
  return (
    page.after === null ? query : query.where('p.id', '>', page.after)
  ).execute();
}
