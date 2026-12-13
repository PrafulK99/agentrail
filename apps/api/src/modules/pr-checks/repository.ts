import type {
  DatabaseExecutor,
  PrCheckConclusion,
  PrCheckReason,
  PrCheckState,
  SimulationSurface,
} from '@agentrail/db';
import type {
  PrCheckBuilds,
  PrCheckChanged,
  PrCheckEntries,
  PrCheckSurfaces,
} from '@agentrail/contracts';

import type { TimestampIdCursor } from '../../domain/keyset-cursor.js';
import {
  PAGE_SIZE,
  readInPages,
  versionInUseOf,
} from '../workflows/repository.js';

/**
 * `pr_checks`. Every read
 * and write filters by `org_id` and `workspace_id`; the workspace comes from
 * the GitHub installation's `integration_connections` row.
 *
 * A check's state moves by the job alone, with no person behind it, so its
 * writes carry the state they expect instead of `buildStatusChange`'s
 * who-and-when fields, which this table does not have.
 */

export interface WorkspaceScope {
  orgId: string;
  workspaceId: string;
}

/** A check that has not ended: the states a write may expect. */
export type OpenPrCheckState = Exclude<PrCheckState, 'ended'>;

const summaryColumns = [
  'id',
  'repository',
  'pr_number',
  'pr_title',
  'head_sha',
  'base_ref',
  'base_sha',
  'state',
  'conclusion',
  'reason',
  'created_at',
] as const;

/**
 * Inserts a check with its check-file entries, finding its builds, or already ended when its file
 * was missing or invalid. A second open check of the same commit fails on
 * `pr_checks_open_unique`: the caller ends the old one first, in the same
 * transaction.
 */
export function insertPrCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    repository: string;
    repositoryId: string;
    prNumber: number;
    prTitle: string;
    headSha: string;
    baseRef: string;
    baseSha: string;
    entries: PrCheckEntries | null;
    ended: {
      conclusion: PrCheckConclusion;
      reason: PrCheckReason;
      now: Date;
    } | null;
  },
) {
  return executor
    .insertInto('pr_checks')
    .values({
      org_id: input.orgId,
      workspace_id: input.workspaceId,
      repository: input.repository,
      repository_id: input.repositoryId,
      pr_number: input.prNumber,
      pr_title: input.prTitle,
      head_sha: input.headSha,
      base_ref: input.baseRef,
      base_sha: input.baseSha,
      entries: input.entries === null ? null : JSON.stringify(input.entries),
      ...(input.ended === null
        ? { state: 'finding_builds' as const }
        : {
            state: 'ended' as const,
            conclusion: input.ended.conclusion,
            reason: input.ended.reason,
            ended_at: input.ended.now,
          }),
    })
    .returning(['id', 'created_at'])
    .executeTakeFirstOrThrow();
}

/**
 * The PR's open checks: one per commit (`pr_checks_open_unique`). `entries`
 * null marks a push check.
 */
export function listOpenPrChecks(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    repositoryId: string;
    prNumber: number;
    /**
     * Lock them for the caller's transaction: the open step ends the ones it
     * supersedes under this lock, so a look moving one on meanwhile waits.
     */
    lock?: boolean;
  },
) {
  const statement = executor
    .selectFrom('pr_checks')
    .select(['id', 'head_sha', 'state', 'github_check_run_id', 'entries'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('repository_id', '=', input.repositoryId)
    .where('pr_number', '=', input.prNumber)
    .where('state', '<>', 'ended')
    .$narrowType<{ state: OpenPrCheckState }>()
    .orderBy('created_at');
  return (input.lock === true ? statement.forUpdate() : statement).execute();
}

/**
 * Locks the check's row for the rest of the transaction: base runs are
 * added and the check ended only under this lock, so a cancel, a second
 * test end and a report never interleave. Inngest's concurrency
 * key limits executing steps, not runs, so it cannot do this.
 */
export function lockPrCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string },
) {
  return executor
    .selectFrom('pr_checks')
    .select(['id', 'state', 'conclusion', 'reason', 'entries'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .forUpdate()
    .executeTakeFirst();
}

/** Writes the entries again once their tests started: each with its test id. */
export function setPrCheckEntries(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string; entries: PrCheckEntries },
) {
  return executor
    .updateTable('pr_checks')
    .set({ entries: JSON.stringify(input.entries) })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .execute();
}

/**
 * The PR's newest check that read and resolved its file: a check with entries, including a
 * Re-run that ended `nothing_changed`. `headSha` narrows it to one commit.
 */
export function findLastTestedCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    repositoryId: string;
    prNumber: number;
    headSha?: string;
  },
) {
  let statement = executor
    .selectFrom('pr_checks')
    .select(['id', 'head_sha', 'state', 'conclusion'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('repository_id', '=', input.repositoryId)
    .where('pr_number', '=', input.prNumber)
    .where('entries', 'is not', null);
  if (input.headSha !== undefined)
    statement = statement.where('head_sha', '=', input.headSha);
  return statement
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/**
 * The PR's newest check by when it opened, or with `headSha` its newest
 * check of that commit (a Re-run opens another check on the same commit);
 * undefined before any.
 */
export function findNewestPrCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    repositoryId: string;
    prNumber: number;
    headSha?: string;
  },
) {
  let statement = executor
    .selectFrom('pr_checks')
    .select(['id', 'head_sha', 'state', 'reason', 'github_check_run_id'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('repository_id', '=', input.repositoryId)
    .where('pr_number', '=', input.prNumber);
  if (input.headSha !== undefined)
    statement = statement.where('head_sha', '=', input.headSha);
  return statement
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
}

/**
 * Ends a check from the state the caller read. Nothing is returned when the
 * check has moved or ended meanwhile.
 */
export function endPrCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    checkId: string;
    expectedState: OpenPrCheckState;
    conclusion: PrCheckConclusion;
    reason: PrCheckReason | null;
    now: Date;
  },
) {
  return executor
    .updateTable('pr_checks')
    .set({
      state: 'ended',
      conclusion: input.conclusion,
      reason: input.reason,
      ended_at: input.now,
    })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .where('state', '=', input.expectedState)
    .returning('id')
    .executeTakeFirst();
}

/** The check moves from finding builds to testing them. */
export function startPrCheckTesting(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string },
) {
  return executor
    .updateTable('pr_checks')
    .set({ state: 'testing' })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .where('state', '=', 'finding_builds')
    .returning('id')
    .executeTakeFirst();
}

/** The id GitHub gave the check run, which every later update names. */
export function setPrCheckRunId(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string; githubCheckRunId: string },
) {
  return executor
    .updateTable('pr_checks')
    .set({ github_check_run_id: input.githubCheckRunId })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .returning('id')
    .executeTakeFirst();
}

/** Every surface the repository matched (a monorepo matches several). */
export function setPrCheckSurfaces(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string; surfaces: PrCheckSurfaces },
) {
  return executor
    .updateTable('pr_checks')
    .set({ surfaces: JSON.stringify(input.surfaces) })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .returning('id')
    .executeTakeFirst();
}

export function setPrCheckBuilds(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string; builds: PrCheckBuilds },
) {
  return executor
    .updateTable('pr_checks')
    .set({ builds: JSON.stringify(input.builds) })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .returning('id')
    .executeTakeFirst();
}

export function setPrCheckChanged(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string; changed: PrCheckChanged },
) {
  return executor
    .updateTable('pr_checks')
    .set({ changed: JSON.stringify(input.changed) })
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .returning('id')
    .executeTakeFirst();
}

/**
 * One check, everything the detail and the job read. `surfaces`, `builds`,
 * `changed` and `entries` come back as stored JSON; the caller parses them with the
 * contract schemas.
 */
export function findPrCheck(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { checkId: string },
) {
  return executor
    .selectFrom('pr_checks')
    .select([
      ...summaryColumns,
      'repository_id',
      'github_check_run_id',
      'surfaces',
      'builds',
      'changed',
      'entries',
    ])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('id', '=', input.checkId)
    .executeTakeFirst();
}

/** One page of the list, newest first, by `pr_checks_created_idx`. */
export function listPrChecksPage(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  query: {
    limit: number;
    conclusion?: PrCheckConclusion;
    repository?: string;
    cursor?: TimestampIdCursor;
  },
) {
  let statement = executor
    .selectFrom('pr_checks')
    .select(summaryColumns)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId);
  if (query.conclusion !== undefined)
    statement = statement.where('conclusion', '=', query.conclusion);
  if (query.repository !== undefined)
    statement = statement.where('repository', '=', query.repository);
  if (query.cursor !== undefined) {
    const cursor = query.cursor;
    statement = statement.where((eb) =>
      eb.or([
        eb('created_at', '<', cursor.createdAt),
        eb.and([
          eb('created_at', '=', cursor.createdAt),
          eb('id', '<', cursor.id),
        ]),
      ]),
    );
  }
  return statement
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(query.limit)
    .execute();
}

/**
 * The title of the check whose check run GitHub re-ran: a re-run's event
 * carries none. Undefined when no check of the repository has it.
 */
export function findPrCheckTitleByCheckRun(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { repositoryId: string; githubCheckRunId: string },
) {
  return executor
    .selectFrom('pr_checks')
    .select('pr_title')
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('repository_id', '=', input.repositoryId)
    .where('github_check_run_id', '=', input.githubCheckRunId)
    .executeTakeFirst();
}

/**
 * The checks of a repository still finding builds whose head or base is
 * `sha`: a build signal for that commit makes each look again.
 * Only checks whose GitHub check run is stored: a look could end a newer
 * one before its check run exists, and GitHub would get no check. The open
 * step's own `pr-check/look` starts its first look once the run is stored.
 */
export function findChecksAwaitingBuild(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { repositoryId: string; sha: string },
) {
  return readInPages(
    (afterId) => {
      let query = executor
        .selectFrom('pr_checks')
        .select(['id', 'repository_id', 'pr_number'])
        .where('org_id', '=', input.orgId)
        .where('workspace_id', '=', input.workspaceId)
        .where('repository_id', '=', input.repositoryId)
        .where('state', '=', 'finding_builds')
        .where('github_check_run_id', 'is not', null)
        .where((eb) =>
          eb.or([
            eb('head_sha', '=', input.sha),
            eb('base_sha', '=', input.sha),
          ]),
        );
      if (afterId !== undefined) query = query.where('id', '>', afterId);
      return query.orderBy('id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
}

/**
 * One page of the workspace's recent workflow runs that used a surface of
 * one of `surfaces`: scheduled scenario runs (no test's),
 * with a workflow version, created since `since`, ended, whose current judgment has
 * a `surface_used` data point of that kind (judging writes it, so the run
 * was judged). Only scenarios the schedule would run now count: not deleted,
 * not held out, their workflow live with a version in use (`findDuePairs`).
 * Oldest first, or newest first for the draft; `after` is the last
 * run of the previous page.
 */
export function listRecentWorkflowRuns(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    since: Date | null;
    surfaces: readonly SimulationSurface[];
    limit: number;
    after?: TimestampIdCursor;
    newestFirst: boolean;
  },
) {
  const direction = input.newestFirst ? 'desc' : 'asc';
  const past = input.newestFirst ? '<' : '>';
  let statement = executor
    .selectFrom('simulation_runs as r')
    .innerJoin('scenario_versions as v', (join) =>
      join
        .onRef('v.org_id', '=', 'r.org_id')
        .onRef('v.workspace_id', '=', 'r.workspace_id')
        .onRef('v.id', '=', 'r.scenario_version_id'),
    )
    .innerJoin('scenarios as s', (join) =>
      join
        .onRef('s.org_id', '=', 'v.org_id')
        .onRef('s.workspace_id', '=', 'v.workspace_id')
        .onRef('s.id', '=', 'v.scenario_id'),
    )
    .innerJoin('workflows as w', (join) =>
      join
        .onRef('w.org_id', '=', 's.org_id')
        .onRef('w.workspace_id', '=', 's.workspace_id')
        .onRef('w.id', '=', 's.workflow_id'),
    )
    .select(['r.id', 'r.created_at', 'w.id as workflow_id'])
    .where('r.org_id', '=', input.orgId)
    .where('r.workspace_id', '=', input.workspaceId)
    .where('r.run_kind', '=', 'scenario')
    .where('r.test_id', 'is', null)
    .where('r.state', '=', 'ended')
    .where('r.workflow_version_id', 'is not', null)
    .where('s.deleted_at', 'is', null)
    .where('s.held_out', '=', false)
    .where('w.deleted_at', 'is', null)
    .where((eb) => eb.exists(versionInUseOf(eb, 'w').select('in_use.id')))
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('simulation_data_points as d')
          .select('d.id')
          .whereRef('d.org_id', '=', 'r.org_id')
          .whereRef('d.workspace_id', '=', 'r.workspace_id')
          .whereRef('d.run_id', '=', 'r.id')
          .where('d.kind', '=', 'surface_used')
          .where('d.is_current', '=', true)
          .where('d.subject_surface', 'in', [...input.surfaces]),
      ),
    );
  if (input.since !== null)
    statement = statement.where('r.created_at', '>=', input.since);
  if (input.after !== undefined) {
    const after = input.after;
    statement = statement.where((eb) =>
      eb.or([
        eb('r.created_at', past, after.createdAt),
        eb.and([
          eb('r.created_at', '=', after.createdAt),
          eb('r.id', past, after.id),
        ]),
      ]),
    );
  }
  return statement
    .orderBy('r.created_at', direction)
    .orderBy('r.id', direction)
    .limit(input.limit)
    .execute();
}

/**
 * Each pair's harness and model. Agent models are the platform catalogue's,
 * with no tenant; the ids come from the workspace's own test.
 */
export function listPairNames(
  executor: DatabaseExecutor,
  agentModelIds: readonly string[],
) {
  if (agentModelIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('simulation_agent_models as m')
    .innerJoin('simulation_agents as a', 'a.id', 'm.agent_id')
    .select(['m.id as agent_model_id', 'a.display_name as harness', 'm.model'])
    .where('m.id', 'in', [...agentModelIds])
    .execute();
}

/** Whether the workspace is undeleted and its organisation active. */
export async function findWorkspaceLive(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
): Promise<boolean> {
  const row = await executor
    .selectFrom('workspaces')
    .innerJoin('organizations', 'organizations.id', 'workspaces.org_id')
    .select('workspaces.id')
    .where('workspaces.org_id', '=', scope.orgId)
    .where('workspaces.id', '=', scope.workspaceId)
    .where('workspaces.deleted_at', 'is', null)
    .where('organizations.status', '=', 'active')
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The workspace's undeleted workflows, each with whether it has a version
 * in use: what a check file's `workflow` values are matched against, by the schedule's rule (`findDuePairs`, `versionInUseOf`).
 */
export function listWorkflowsForCheckFile(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
) {
  return readInPages(
    (afterId) => {
      let query = executor
        .selectFrom('workflows as w')
        .select((eb) => [
          'w.id',
          'w.title',
          eb
            .exists(versionInUseOf(eb, 'w').select('in_use.id'))
            .$castTo<boolean>()
            .as('inUse'),
        ])
        .where('w.org_id', '=', scope.orgId)
        .where('w.workspace_id', '=', scope.workspaceId)
        .where('w.deleted_at', 'is', null);
      if (afterId !== undefined) query = query.where('w.id', '>', afterId);
      return query.orderBy('w.id').limit(PAGE_SIZE).execute();
    },
    (row) => row.id,
  );
}

/**
 * The workflows' scenarios that name the product:
 * undeleted, not held out (as the schedule), oldest first, each with its
 * latest version (the ask a run launched now takes).
 */
export function listNamedScenarios(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { workflowIds: readonly string[] },
) {
  if (input.workflowIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('scenarios as s')
    .innerJoinLateral(
      (eb) =>
        eb
          .selectFrom('scenario_versions as v')
          .select('v.id')
          .whereRef('v.org_id', '=', 's.org_id')
          .whereRef('v.workspace_id', '=', 's.workspace_id')
          .whereRef('v.scenario_id', '=', 's.id')
          .orderBy('v.version', 'desc')
          .limit(1)
          .as('latest'),
      (join) => join.onTrue(),
    )
    .select([
      's.id as scenario_id',
      's.workflow_id',
      'latest.id as scenario_version_id',
    ])
    .where('s.org_id', '=', input.orgId)
    .where('s.workspace_id', '=', input.workspaceId)
    .where('s.workflow_id', 'in', [...input.workflowIds])
    .where('s.kind', '=', 'named')
    .where('s.held_out', '=', false)
    .where('s.deleted_at', 'is', null)
    .orderBy('s.created_at')
    .orderBy('s.id')
    .execute();
}

/**
 * The scenarios' pairs with their agent's name (`claude-code`), oldest link
 * first.
 */
export function listScenarioPairs(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { scenarioIds: readonly string[] },
) {
  if (input.scenarioIds.length === 0) return Promise.resolve([]);
  return (
    executor
      .selectFrom('scenario_agent_models as sam')
      .innerJoin('simulation_agent_models as m', 'm.id', 'sam.agent_model_id')
      .innerJoin('simulation_agents as a', 'a.id', 'm.agent_id')
      .select(['sam.scenario_id', 'sam.agent_model_id', 'a.name as agent'])
      .where('sam.org_id', '=', input.orgId)
      .where('sam.workspace_id', '=', input.workspaceId)
      .where('sam.scenario_id', 'in', [...input.scenarioIds])
      .where('m.deleted_at', 'is', null)
      .where('a.deleted_at', 'is', null)
      // As the engine's pairs (`findAskPairs`): a model with no provider runs
      // nothing.
      .where('m.provider', '<>', 'none')
      .orderBy('sam.created_at')
      .orderBy('sam.agent_model_id')
      .execute()
  );
}

/** The workflows' titles, by id: the jobs the PR checks page shows. */
export function listWorkflowTitles(
  executor: DatabaseExecutor,
  scope: WorkspaceScope,
  workflowIds: readonly string[],
) {
  if (workflowIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('workflows')
    .select(['id', 'title'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', [...workflowIds])
    .execute();
}

/**
 * A check of this commit inserted ended at open (no file, an invalid file)
 * whose check run is not made yet: a retry of the open that inserted it
 * after its answer was lost reuses it, so it gets no second row.
 */
export function findEndedAtOpen(
  executor: DatabaseExecutor,
  input: WorkspaceScope & {
    repositoryId: string;
    prNumber: number;
    headSha: string;
  },
) {
  return executor
    .selectFrom('pr_checks')
    .select(['id', 'reason'])
    .where('org_id', '=', input.orgId)
    .where('workspace_id', '=', input.workspaceId)
    .where('repository_id', '=', input.repositoryId)
    .where('pr_number', '=', input.prNumber)
    .where('head_sha', '=', input.headSha)
    .where('reason', 'in', ['no_check_file', 'invalid_check_file'])
    .where('github_check_run_id', 'is', null)
    .executeTakeFirst();
}

/** The commits of the PR that a check read its file on: its tested heads. */
export async function listTestedHeads(
  executor: DatabaseExecutor,
  input: WorkspaceScope & { repositoryId: string; prNumber: number },
): Promise<string[]> {
  const rows = await readInPages(
    (afterSha) => {
      let query = executor
        .selectFrom('pr_checks')
        .select('head_sha')
        .distinct()
        .where('org_id', '=', input.orgId)
        .where('workspace_id', '=', input.workspaceId)
        .where('repository_id', '=', input.repositoryId)
        .where('pr_number', '=', input.prNumber)
        .where('entries', 'is not', null);
      if (afterSha !== undefined)
        query = query.where('head_sha', '>', afterSha);
      return query.orderBy('head_sha').limit(PAGE_SIZE).execute();
    },
    (row) => row.head_sha,
  );
  return rows.map((row) => row.head_sha);
}
