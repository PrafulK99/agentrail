import { sql, type DatabaseExecutor } from '@agentrail/db';

import {
  DEFAULT_CADENCE,
  DEFAULT_SAMPLES,
  startOfCurrentPeriod,
} from './prompt-schedule-policy.js';
import { versionInUseOf } from '../workflows/repository.js';
import { activeQueuedRuns } from './run-repository.js';

/**
 * The schedule's reads.
 *
 * They cross tenants, as claiming does: the job holds no tenant and is never
 * asked on anyone's behalf. What it launches is then written under the
 * workspace it locks, which re-derives both predicates (`agentrail/packages/db/AGENTS.md`).
 */

/**
 * How many runs wait to be claimed, in every workspace: one queue, including
 * capacity-deferred retries so the schedule counts them as outstanding work.
 * Gate runs are left out: a workspace's gate runs are claimed before its other
 * runs and drain within minutes, so counting them left the runner idle for the
 * rest of the half hour with scenarios due (the user, 2026-11-09).
 */
export async function countQueuedRuns(executor: DatabaseExecutor) {
  const row = await executor
    .selectFrom('simulation_runs')
    .select((eb) => eb.fn.countAll<string>().as('queued'))
    .where((eb) => activeQueuedRuns(eb))
    .where('run_kind', '<>', 'gate')
    // A test's runs are a person's, not the schedule's sample.
    .where('test_id', 'is', null)
    .executeTakeFirstOrThrow();
  return Number(row.queued);
}

/**
 * Every (scenario, agent model) pair the schedule runs, due now or not, in
 * every workspace: a live, unpaused scenario eligible for scheduling,
 * whose live unpaused workflow has a version in use (`versionInUseOf`; a scenario with
 * no workflow needs none), on each agent model it narrows to that can still be launched, in an
 * undeleted, unpaused workspace of an active organization, with its starter's
 * image prepared. `findDuePairs` narrows it to the pairs short of their
 * samples this period; `countScheduledPairs` counts one workspace's.
 */
function scheduledPairs(executor: DatabaseExecutor) {
  return (
    executor
      .selectFrom('scenarios')
      .innerJoin('organizations', 'organizations.id', 'scenarios.org_id')
      .innerJoin('workspaces', (join) =>
        join
          .onRef('workspaces.org_id', '=', 'scenarios.org_id')
          .onRef('workspaces.id', '=', 'scenarios.workspace_id'),
      )
      .leftJoin('workflows', (join) =>
        join
          .onRef('workflows.org_id', '=', 'scenarios.org_id')
          .onRef('workflows.workspace_id', '=', 'scenarios.workspace_id')
          .onRef('workflows.id', '=', 'scenarios.workflow_id'),
      )
      .leftJoinLateral(
        (eb) =>
          versionInUseOf(eb, 'workflows')
            .select(['in_use.id', 'in_use.starter_repository_id'])
            .as('in_use'),
        (join) => join.onTrue(),
      )
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('scenario_versions')
            .select('scenario_versions.id')
            .whereRef('scenario_versions.org_id', '=', 'scenarios.org_id')
            .whereRef(
              'scenario_versions.workspace_id',
              '=',
              'scenarios.workspace_id',
            )
            .whereRef('scenario_versions.scenario_id', '=', 'scenarios.id')
            .orderBy('scenario_versions.version', 'desc')
            .limit(1)
            .as('latest'),
        (join) => join.onTrue(),
      )
      .innerJoin('scenario_agent_models as narrowed', (join) =>
        join
          .onRef('narrowed.org_id', '=', 'scenarios.org_id')
          .onRef('narrowed.workspace_id', '=', 'scenarios.workspace_id')
          .onRef('narrowed.scenario_id', '=', 'scenarios.id'),
      )
      .innerJoin(
        'simulation_agent_models',
        'simulation_agent_models.id',
        'narrowed.agent_model_id',
      )
      .innerJoin(
        'simulation_agents',
        'simulation_agents.id',
        'simulation_agent_models.agent_id',
      )
      .leftJoin(
        'simulation_starter_repositories as starter',
        'starter.id',
        'in_use.starter_repository_id',
      )
      .leftJoin(
        'simulation_starter_repositories as scenario_starter',
        'scenario_starter.id',
        'scenarios.starter_repository_id',
      )
      .leftJoin('simulation_settings as settings', (join) =>
        join
          .onRef('settings.org_id', '=', 'scenarios.org_id')
          .onRef('settings.workspace_id', '=', 'scenarios.workspace_id'),
      )
      .where('scenarios.deleted_at', 'is', null)
      .where('scenarios.paused_at', 'is', null)
      .where('scenarios.held_out', '=', false)
      // A scenario with a workflow needs it live and with a version in use; one
      // with none (a topic's, a head-to-head's) is due without either.
      .where((eb) =>
        eb.or([
          eb('scenarios.workflow_id', 'is', null),
          eb.and([
            eb('workflows.deleted_at', 'is', null),
            eb('workflows.paused_at', 'is', null),
            eb('in_use.id', 'is not', null),
          ]),
        ]),
      )
      .where('organizations.status', '=', 'active')
      .where('workspaces.deleted_at', 'is', null)
      // Paused by an operator from the admin panel: nothing is due there,
      // though a person may still launch runs.
      .where('workspaces.simulation_schedule_paused_at', 'is', null)
      .where('simulation_agent_models.deleted_at', 'is', null)
      .where('simulation_agents.deleted_at', 'is', null)
      // The do-nothing agent runs only gates and baselines, never a scenario.
      .where('simulation_agent_models.provider', '<>', 'none')
      // A pair whose starter has no prepared image yet is not due: launching
      // it would be refused. Leaving it out here is what stops it taking the
      // queue's room on every tick while scenarios behind it wait; it is due
      // again the tick after its image is built.
      .where((eb) =>
        eb.or([
          eb('in_use.starter_repository_id', 'is', null),
          eb('starter.prepared_image_digest', 'is not', null),
        ]),
      )
      .where((eb) =>
        eb.or([
          eb('scenarios.starter_mode', '<>', 'selected'),
          eb('scenario_starter.prepared_image_digest', 'is not', null),
        ]),
      )
  );
}

export interface DuePair {
  readonly org_id: string;
  readonly workspace_id: string;
  readonly scenario_id: string;
  /** The scenario's latest version: the ask a run launched now takes. */
  readonly scenario_version_id: string;
  /** Its workflow's version in use; null for a scenario with no workflow. */
  readonly workflow_version_id: string | null;
  /** Standalone starter mode (`auto`, `empty`, `selected`). */
  readonly starter_mode: 'auto' | 'empty' | 'selected';
  /** Explicit starter repository ID when `starter_mode === 'selected'`. */
  readonly starter_repository_id: string | null;
  /** The product the scenario is about, whose surfaces give a linked run its key. */
  readonly product_key: string;
  readonly agent_model_id: string;
  /** Its runs created since its workspace's period started, any version. */
  readonly runs: number;
  /** How many more it needs this period to reach its workspace's samples. */
  readonly missing: number;
}

/**
 * The (scenario, agent model) pairs due now: a scenario not
 * deleted and not held out, whose live workflow has a version in use (a
 * scenario with no workflow needs none), on each
 * agent model it narrows to that can still be launched, in an undeleted
 * workspace of an active organization, with fewer runs of that scenario -- any
 * of its versions -- on that agent model created since its workspace's period
 * started than the workspace's samples. Every found run counts, whoever
 * launched it and however it ended; a preinstalled run, a test's run, and a
 * run still queued from an earlier period do not -- except one waiting for
 * a sign-up inbox, which counts until it starts. A
 * workspace that never saved its settings runs with the defaults.
 *
 * Onboarding is not asked (the user, 2026-11-04): a scenario is due once its
 * workflow has a version in use, whatever step the workspace is at. A
 * scenario with no workflow is due at once; its pair carries no workflow
 * version.
 *
 * The pair with the fewest runs this period comes first, then the oldest
 * scenario, so every pair gets its first run before any gets its second.
 *
 * `scenario` narrows the read to one scenario, which the job repeats under
 * `lockScenarioRunLaunches` so a run launched meanwhile is counted before more
 * are written.
 */
export function findDuePairs(
  executor: DatabaseExecutor,
  input: {
    readonly now: Date;
    readonly limit: number;
    /**
     * Left out of this read: organizations, workspaces and scenarios the tick already found
     * it cannot launch, so they do not take the room of those behind them.
     */
    readonly skip?: {
      readonly orgIds: readonly string[];
      readonly workspaceIds: readonly string[];
      readonly scenarioIds: readonly string[];
    };
    readonly scenario?: {
      readonly orgId: string;
      readonly workspaceId: string;
      readonly id: string;
      /** Only these of its agent models: the ones the job planned runs for. */
      readonly agentModelIds: readonly string[];
    };
  },
): Promise<DuePair[]> {
  const daily = startOfCurrentPeriod(input.now, 'daily');
  const weekly = startOfCurrentPeriod(input.now, 'weekly');

  let query = scheduledPairs(executor)
    .innerJoinLateral(
      sql<{ runs: number }>`(
        select coalesce(sum(per_version.runs), 0)::integer as runs
        from scenario_versions v
        cross join lateral (
          select count(*) as runs from simulation_runs r
          -- A test's runs never count toward the schedule's samples,
          -- and preinstalled-MCP runs don't count because scheduled samples are all 'found'.
          where r.org_id = v.org_id and r.workspace_id = v.workspace_id
            and r.scenario_version_id = v.id and r.agent_model_id = narrowed.agent_model_id
            and r.test_id is null and r.mcp_setting = 'found'
            -- This period's runs.
            and r.created_at >= case coalesce(settings.cadence, ${DEFAULT_CADENCE}::simulation_cadence)
              when 'weekly' then ${weekly}::timestamptz else ${daily}::timestamptz end
        ) per_version
        where v.org_id = scenarios.org_id and v.workspace_id = scenarios.workspace_id
          and v.scenario_id = scenarios.id
      )`.as('counted'),
      (join) => join.onTrue(),
    )
    .select([
      'scenarios.org_id',
      'scenarios.workspace_id',
      'scenarios.id as scenario_id',
      'latest.id as scenario_version_id',
      'in_use.id as workflow_version_id',
      'scenarios.starter_mode',
      'scenarios.starter_repository_id',
      'scenarios.product_key',
      'narrowed.agent_model_id',
      'counted.runs',
      sql<number>`coalesce(settings.samples, ${DEFAULT_SAMPLES}::integer) - counted.runs`.as(
        'missing',
      ),
    ])
    .where(
      sql<boolean>`counted.runs < coalesce(settings.samples, ${DEFAULT_SAMPLES}::integer)`,
    );

  if (input.skip && input.skip.orgIds.length > 0) {
    query = query.where('scenarios.org_id', 'not in', input.skip.orgIds);
  }
  if (input.skip && input.skip.workspaceIds.length > 0) {
    query = query.where(
      'scenarios.workspace_id',
      'not in',
      input.skip.workspaceIds,
    );
  }
  if (input.skip && input.skip.scenarioIds.length > 0) {
    query = query.where('scenarios.id', 'not in', input.skip.scenarioIds);
  }
  if (input.scenario) {
    query = query
      .where('scenarios.org_id', '=', input.scenario.orgId)
      .where('scenarios.workspace_id', '=', input.scenario.workspaceId)
      .where('scenarios.id', '=', input.scenario.id)
      .where('narrowed.agent_model_id', 'in', input.scenario.agentModelIds);
  }

  return query
    .orderBy('counted.runs')
    .orderBy('scenarios.created_at')
    .orderBy('scenarios.id')
    .orderBy('simulation_agents.name')
    .orderBy('simulation_agent_models.model')
    .limit(input.limit)
    .execute();
}

/**
 * How many scenarios the schedule runs on each agent model in one workspace,
 * whatever has run this period: what a change of its samples or cadence
 * multiplies.
 * A pair whose starter image is still being built is not counted: the
 * schedule runs it only once its image is prepared.
 * Scoped by the resolved organization and workspace.
 */
export function countScheduledPairs(
  executor: DatabaseExecutor,
  input: { readonly orgId: string; readonly workspaceId: string },
) {
  return scheduledPairs(executor)
    .where('scenarios.org_id', '=', input.orgId)
    .where('scenarios.workspace_id', '=', input.workspaceId)
    .groupBy([
      'narrowed.agent_model_id',
      'simulation_agents.name',
      'simulation_agent_models.model',
    ])
    .select([
      'narrowed.agent_model_id',
      'simulation_agents.name as agent',
      'simulation_agent_models.model',
      sql<number>`count(distinct scenarios.id)::integer`.as('scenarios'),
    ])
    .orderBy('simulation_agents.name')
    .orderBy('simulation_agent_models.model')
    .execute();
}
