import type { DatabaseExecutor } from '@agentrail/db';
import type { RunScope } from './run-read-service.js';

/** Select coverage before expanding subjects; retain the newest pass even without coverage. */
export async function findAttemptResults(
  db: DatabaseExecutor,
  scope: RunScope & { executionId: string },
) {
  return db
    .with('attempt_passes', (query) =>
      query
        .selectFrom('simulation_judging_passes')
        .select([
          'id',
          'org_id',
          'workspace_id',
          'run_id',
          'brand_vault_version_id',
          'started_at',
          'judging_status',
          'run_validity',
          'ask_type',
          'record_observability',
          'conclusion',
          'consistency_flags',
          'is_current',
          'record_complete',
          'state',
          'failure_cause',
        ])
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('run_id', '=', scope.runId)
        .where('execution_id', '=', scope.executionId),
    )
    .with('latest_pass', (query) =>
      query
        .selectFrom('attempt_passes')
        .select([
          'brand_vault_version_id',
          'judging_status',
          'run_validity',
          'ask_type',
          'record_observability',
          'conclusion',
          'consistency_flags',
          'record_complete',
          'state',
          'failure_cause',
        ])
        .orderBy(
          (eb) =>
            eb.and([
              eb('is_current', '=', true),
              eb('run_validity', '=', 'excluded_provider_credit'),
            ]),
          (order) => order.desc().nullsLast(),
        )
        .orderBy('started_at', 'desc')
        .orderBy('id', 'desc')
        .limit(1),
    )
    .with('latest_coverage', (query) =>
      query
        .selectFrom('attempt_passes as p')
        .innerJoin('simulation_data_point_coverage as c', (join) =>
          join
            .onRef('c.pass_id', '=', 'p.id')
            .onRef('c.org_id', '=', 'p.org_id')
            .onRef('c.workspace_id', '=', 'p.workspace_id')
            .onRef('c.run_id', '=', 'p.run_id'),
        )
        .distinctOn('c.kind')
        .select([
          'c.org_id',
          'c.workspace_id',
          'c.run_id',
          'c.pass_id',
          'c.kind',
          'c.version',
          'c.outcome',
          'c.failure_cause',
          'p.brand_vault_version_id as vault_version_id',
        ])
        .orderBy('c.kind')
        .orderBy('p.started_at', 'desc')
        .orderBy('p.id', 'desc'),
    )
    .selectFrom('latest_pass as n')
    .leftJoin('latest_coverage as c', (join) => join.onTrue())
    .leftJoin('simulation_data_points as d', (join) =>
      join
        .onRef('d.pass_id', '=', 'c.pass_id')
        .onRef('d.kind', '=', 'c.kind')
        .onRef('d.org_id', '=', 'c.org_id')
        .onRef('d.workspace_id', '=', 'c.workspace_id')
        .onRef('d.run_id', '=', 'c.run_id'),
    )
    .select([
      'd.id',
      'd.kind',
      'd.version',
      'd.chosen_product_key',
      'd.chosen_product_kind',
      'd.chosen_unlisted_name',
      'd.claimed_outcome',
      'd.count',
      'd.deciding',
      'd.error_code',
      'd.event_id',
      'd.fault_class',
      'd.request_summary',
      'd.subject_host',
      'd.evidence_seq',
      'd.evidence_text',
      'd.failure_kind',
      'd.flag',
      'd.no_choice_reason',
      'd.outcome',
      'd.response_status',
      'd.response_text',
      'd.signal_verdict',
      'd.subject_place',
      'd.subject_product_key',
      'd.subject_product_kind',
      'd.subject_signal_key',
      'd.subject_step_key',
      'd.subject_step_seq',
      'd.subject_surface',
      'd.subject_unlisted_name',
      'c.kind as coverage_kind',
      'c.version as coverage_version',
      'c.outcome as coverage_outcome',
      'c.failure_cause',
      'c.pass_id as coverage_pass_id',
      'n.judging_status',
      'n.run_validity',
      'n.ask_type',
      'n.record_observability',
      'n.conclusion',
      'n.consistency_flags',
      'n.record_complete',
      'n.state as pass_state',
      'n.failure_cause as pass_failure_cause',
    ])
    .select((eb) =>
      eb.fn
        .coalesce('c.vault_version_id', 'n.brand_vault_version_id')
        .as('vault_version_id'),
    )
    .orderBy('c.kind')
    .orderBy('d.id')
    .execute();
}

export function findResultsContext(db: DatabaseExecutor, scope: RunScope) {
  return db
    .selectFrom('simulation_runs as r')
    .leftJoin('workflow_versions as w', (join) =>
      join
        .onRef('w.id', '=', 'r.workflow_version_id')
        .onRef('w.org_id', '=', 'r.org_id')
        .onRef('w.workspace_id', '=', 'r.workspace_id'),
    )
    .leftJoin('scenario_versions as sv', (join) =>
      join
        .onRef('sv.id', '=', 'r.scenario_version_id')
        .onRef('sv.org_id', '=', 'r.org_id')
        .onRef('sv.workspace_id', '=', 'r.workspace_id'),
    )
    .select([
      'r.workflow_version_id',
      'r.test_id',
      'r.brand_vault_version_id',
      'w.content',
      'sv.judge_instructions',
    ])
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.id', '=', scope.runId)
    .executeTakeFirstOrThrow();
}
