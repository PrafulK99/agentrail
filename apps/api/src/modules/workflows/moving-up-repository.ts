import type {
  SimulationOutcome,
  WorkflowVersionBasis,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { sql } from '@agentrail/db';

import { versionInUseOf, type Scope } from './repository.js';

/** The outcomes that say the job was done. */
export const DONE_OUTCOMES: readonly SimulationOutcome[] = [
  'used_the_product',
  'needed_person_then_used',
  'done_expected_route',
  'done_other_route',
  'done_needed_person',
];

/** What moving up reads of one judged run, in one query. */
export interface JudgedRunForMovingUp {
  readonly runKind: 'baseline' | 'gate' | 'scenario';
  readonly testId: string | null;
  readonly workflowId: string | null;
  readonly versionId: string | null;
  readonly basis: WorkflowVersionBasis | null;
  /** The version in use of the run's workflow; null when it has none. */
  readonly versionInUseId: string | null;
  /** The pass's outcome row, when it is the run's current one. */
  readonly outcome: SimulationOutcome | null;
  /**
   * An earlier pass of this run already wrote an outcome: this pass judged
   * it again (a backfill, the backstop), so it is not the run's first
   * judgment.
   */
  readonly judgedBefore: boolean;
  /**
   * Another scheduled or run-now run of the same version was judged done on
   * its first judgment, by a pass that ended before this one. A row is never
   * deleted, only retired, so the answer only ever turns true.
   */
  readonly doneBefore: boolean;
}

/**
 * The run, its version and that version's workflow, the pass's current
 * outcome, and whether an earlier pass already judged another run of the
 * version done. Undefined when the workspace has no
 * such run.
 */
export async function findJudgedRunForMovingUp(
  executor: DatabaseExecutor,
  scope: Scope & { readonly runId: string; readonly passId: string },
): Promise<JudgedRunForMovingUp | undefined> {
  const row = await executor
    .selectFrom('simulation_runs as r')
    .innerJoin('simulation_judging_passes as p', (join) =>
      join
        .onRef('p.org_id', '=', 'r.org_id')
        .onRef('p.workspace_id', '=', 'r.workspace_id')
        .onRef('p.run_id', '=', 'r.id')
        .on('p.id', '=', scope.passId),
    )
    .leftJoin('workflow_versions as v', (join) =>
      join
        .onRef('v.org_id', '=', 'r.org_id')
        .onRef('v.workspace_id', '=', 'r.workspace_id')
        .onRef('v.id', '=', 'r.workflow_version_id'),
    )
    .leftJoin('workflows as w', (join) =>
      join
        .onRef('w.org_id', '=', 'v.org_id')
        .onRef('w.workspace_id', '=', 'v.workspace_id')
        .onRef('w.id', '=', 'v.workflow_id')
        .on('w.deleted_at', 'is', null),
    )
    .leftJoin('simulation_data_points as o', (join) =>
      join
        .onRef('o.org_id', '=', 'r.org_id')
        .onRef('o.workspace_id', '=', 'r.workspace_id')
        .onRef('o.run_id', '=', 'r.id')
        .onRef('o.pass_id', '=', 'p.id')
        .on('o.kind', '=', 'outcome')
        .on('o.is_current', '=', true),
    )
    .select((eb) => [
      'r.run_kind',
      'r.test_id',
      'w.id as workflow_id',
      'v.id as version_id',
      'v.basis',
      'o.outcome',
      versionInUseOf(eb, 'w').select('in_use.id').as('version_in_use_id'),
      // Written rows are never deleted, only retired, and an ended pass
      // never changes: once a first judgment of a run reads done, every later
      // pass sees it, so the version gets one try, from its first run judged
      // done the first time, however often its runs are judged again.
      eb
        .exists(
          eb
            .selectFrom('simulation_data_points as before')
            .whereRef('before.org_id', '=', 'r.org_id')
            .whereRef('before.workspace_id', '=', 'r.workspace_id')
            .whereRef('before.run_id', '=', 'r.id')
            .where('before.kind', '=', 'outcome')
            .whereRef('before.pass_id', '<>', 'p.id'),
        )
        .as('judged_before'),
      eb
        .exists(
          eb
            .selectFrom('simulation_data_points as earlier')
            .innerJoin('simulation_runs as other', (join) =>
              join
                .onRef('other.org_id', '=', 'earlier.org_id')
                .onRef('other.workspace_id', '=', 'earlier.workspace_id')
                .onRef('other.id', '=', 'earlier.run_id'),
            )
            .innerJoin('simulation_judging_passes as earlier_pass', (join) =>
              join
                .onRef('earlier_pass.org_id', '=', 'earlier.org_id')
                .onRef('earlier_pass.workspace_id', '=', 'earlier.workspace_id')
                .onRef('earlier_pass.id', '=', 'earlier.pass_id'),
            )
            .whereRef('earlier.org_id', '=', 'r.org_id')
            .whereRef('earlier.workspace_id', '=', 'r.workspace_id')
            .where('earlier.kind', '=', 'outcome')
            .where('earlier.outcome', 'in', DONE_OUTCOMES)
            .whereRef('other.workflow_version_id', '=', 'r.workflow_version_id')
            .whereRef('other.id', '<>', 'r.id')
            .where('other.run_kind', '=', 'scenario')
            .where('other.test_id', 'is', null)
            .where(sql<boolean>`earlier_pass.ended_at < p.ended_at`)
            // Only that run's first judgment counts: a done reached by judging
            // a run again (a backfill after a prompt change) never uses up the
            // version's one try (decided 2026-11-21).
            .where((inner) =>
              inner.not(
                inner.exists(
                  inner
                    .selectFrom('simulation_data_points as prior')
                    .innerJoin(
                      'simulation_judging_passes as prior_pass',
                      (join) =>
                        join
                          .onRef('prior_pass.org_id', '=', 'prior.org_id')
                          .onRef(
                            'prior_pass.workspace_id',
                            '=',
                            'prior.workspace_id',
                          )
                          .onRef('prior_pass.id', '=', 'prior.pass_id'),
                    )
                    .whereRef('prior.org_id', '=', 'earlier.org_id')
                    .whereRef('prior.workspace_id', '=', 'earlier.workspace_id')
                    .whereRef('prior.run_id', '=', 'earlier.run_id')
                    .where('prior.kind', '=', 'outcome')
                    .whereRef('prior.pass_id', '<>', 'earlier.pass_id')
                    .where(
                      sql<boolean>`(prior_pass.ended_at, prior_pass.id) < (earlier_pass.ended_at, earlier_pass.id)`,
                    ),
                ),
              ),
            ),
        )
        .as('done_before'),
    ])
    .where('r.org_id', '=', scope.orgId)
    .where('r.workspace_id', '=', scope.workspaceId)
    .where('r.id', '=', scope.runId)
    .executeTakeFirst();
  if (row === undefined) return undefined;
  return {
    runKind: row.run_kind,
    testId: row.test_id,
    workflowId: row.workflow_id,
    versionId: row.version_id,
    basis: row.basis,
    versionInUseId: row.version_in_use_id,
    outcome: row.outcome,
    judgedBefore: Boolean(row.judged_before),
    doneBefore: Boolean(row.done_before),
  };
}
