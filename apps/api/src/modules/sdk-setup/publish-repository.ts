import {
  sql,
  type DatabaseExecutor,
  type SdkSetupPrState,
} from '@agentrail/db';

import type { Scope } from './repository.js';

/** An ending's status fields, from `buildStatusChange`. */
interface StatusChange<Status> {
  readonly status: Status;
  readonly status_changed_at: Date;
  readonly status_changed_by: string | null;
  readonly updated_at: Date;
}

/**
 * The publish's and pull request tracking's queries.
 * Each is called with the scope the attempt's hand-off or GitHub's notice
 * carries, which the API resolved before sending it, and filters by both
 * `org_id` and `workspace_id`; every write of an attempt also asks that it
 * is still `publishing`, so a repeated hand-off changes nothing once the
 * attempt has ended.
 */

/** An attempt with what its publish reads: its repository, plan and connection. */
export function findAttemptToPublish(
  executor: DatabaseExecutor,
  scope: Scope,
  attemptId: string,
) {
  return executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .innerJoin('sdk_setup_plans as plan', (join) =>
      join
        .onRef('plan.id', '=', 'repository.plan_id')
        .onRef('plan.org_id', '=', 'repository.org_id')
        .onRef('plan.workspace_id', '=', 'repository.workspace_id'),
    )
    .innerJoin('integration_connections as connection', (join) =>
      join
        .onRef('connection.id', '=', 'plan.connection_id')
        .onRef('connection.org_id', '=', 'plan.org_id')
        .onRef('connection.workspace_id', '=', 'plan.workspace_id'),
    )
    .innerJoin('workspaces as workspace', (join) =>
      join
        .onRef('workspace.id', '=', 'attempt.workspace_id')
        .onRef('workspace.org_id', '=', 'attempt.org_id'),
    )
    .innerJoin(
      'organizations as organization',
      'organization.id',
      'attempt.org_id',
    )
    .select([
      'attempt.id',
      'attempt.mode',
      'attempt.status',
      'attempt.plan_repository_id',
      'attempt.plan_snapshot',
      'attempt.report',
      'attempt.base_commit',
      'attempt.head_commit',
      'attempt.branch_name',
      'repository.plan_id',
      'repository.github_repository_id',
      'connection.status as connection_status',
      'connection.external_id as installation_id',
    ])
    .where('attempt.org_id', '=', scope.orgId)
    .where('attempt.workspace_id', '=', scope.workspaceId)
    .where('attempt.id', '=', attemptId)
    .where('workspace.deleted_at', 'is', null)
    .where('organization.status', '=', 'active')
    .executeTakeFirst();
}

/**
 * The repository's attempts that recorded a branch, latest first, with the
 * pull request each tracks: where the next branch's suffix comes from, and
 * which pull request is the repository's latest.
 */
export function listRepositoryBranches(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryId: string,
) {
  return executor
    .selectFrom('sdk_setup_attempts')
    .select(['id', 'branch_name', 'pr_number', 'pr_state'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', planRepositoryId)
    .where((eb) =>
      eb.or([
        eb('branch_name', 'is not', null),
        eb('pr_number', 'is not', null),
      ]),
    )
    .orderBy('attempt_number', 'desc')
    .execute();
}

/**
 * Whether an attempt in the workspace wrote `commit` for this GitHub
 * repository, through any plan: a branch at a commit nobody recorded is a
 * person's.
 */
export async function isRecordedHead(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly githubRepositoryId: string; readonly commit: string },
): Promise<boolean> {
  const row = await executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .select('attempt.id')
    .where('repository.org_id', '=', scope.orgId)
    .where('repository.workspace_id', '=', scope.workspaceId)
    .where('repository.github_repository_id', '=', input.githubRepositoryId)
    .where('attempt.head_commit', '=', input.commit)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The commit this attempt wrote and the branch it goes on, recorded before
 * the branch moves, so a retry recognises its own commit there; false when
 * the attempt is no longer `publishing`.
 */
export async function recordHead(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly headCommit: string;
    readonly branchName: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      head_commit: input.headCommit,
      branch_name: input.branchName,
      updated_at: input.now,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'publishing')
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** The pull request an attempt opened or updated: its ending, with all four fields. */
export async function endWithPullRequest(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly change: StatusChange<'pr_opened' | 'pr_updated'>;
    readonly headCommit: string;
    readonly branchName: string;
    readonly pullRequest: {
      readonly number: number;
      readonly url: string;
      readonly updatedAt: Date;
    };
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      ...input.change,
      head_commit: input.headCommit,
      branch_name: input.branchName,
      pr_number: input.pullRequest.number,
      pr_url: input.pullRequest.url,
      pr_state: 'open',
      pr_state_at: input.pullRequest.updatedAt,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'publishing')
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** Nothing changed: the attempt ends `no_changes`, with no pull request. */
export async function endWithNoChanges(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly change: StatusChange<'no_changes'>;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set(input.change)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'publishing')
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Each live repository of the plan with the pull request of its latest
 * attempt that has one, Cloud or local, and what a Cloud one's description
 * is written from: the plan's pull requests, which each description links
 * and the publish rewrites.
 */
export function listPlanPullRequests(
  executor: DatabaseExecutor,
  scope: Scope,
  planId: string,
) {
  return executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .distinctOn('attempt.plan_repository_id')
    .select([
      'attempt.id',
      'attempt.mode',
      'attempt.status',
      'attempt.plan_repository_id',
      'attempt.plan_snapshot',
      'attempt.report',
      'attempt.base_commit',
      'attempt.pr_number',
      'attempt.pr_url',
      'attempt.pr_state',
      'repository.github_repository_id',
      'repository.full_name',
    ])
    .where('attempt.org_id', '=', scope.orgId)
    .where('attempt.workspace_id', '=', scope.workspaceId)
    .where('repository.plan_id', '=', planId)
    .where('repository.deleted_at', 'is', null)
    .where('attempt.pr_number', 'is not', null)
    .orderBy('attempt.plan_repository_id')
    .orderBy('attempt.attempt_number', 'desc')
    .execute();
}

/**
 * Every open pull request the workspace's plan tracks of the named live
 * repositories, any attempt's: what a start's merged refusal reads, never
 * throttled, since a pull request merged a moment ago must still be refused.
 */
export function listOpenPullRequests(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planId: string;
    readonly planRepositoryIds: readonly string[];
  },
) {
  if (input.planRepositoryIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .select(['attempt.pr_number', 'repository.github_repository_id'])
    .distinct()
    .where('attempt.org_id', '=', scope.orgId)
    .where('attempt.workspace_id', '=', scope.workspaceId)
    .where('repository.plan_id', '=', input.planId)
    .where('repository.deleted_at', 'is', null)
    .where('attempt.plan_repository_id', 'in', input.planRepositoryIds)
    .where('attempt.pr_state', '=', 'open')
    .execute();
}

/**
 * The pull requests the page shows as open (each live repository's latest
 * attempt's) that no read has checked in the last minute, claimed by
 * stamping `pr_checked_at` with the database's clock in the same statement:
 * every API task together reads each from GitHub at most once a minute,
 * however often the page polls. Answers the
 * ones this call claimed.
 */
export function claimOpenPullRequestChecks(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string },
) {
  const latest = executor
    .selectFrom('sdk_setup_attempts')
    .distinctOn('plan_repository_id')
    .select('id')
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .orderBy('plan_repository_id')
    .orderBy('attempt_number', 'desc');
  return executor
    .updateTable('sdk_setup_attempts as attempt')
    .from('sdk_setup_plan_repositories as repository')
    .set({ pr_checked_at: sql<Date>`now()` })
    .whereRef('repository.id', '=', 'attempt.plan_repository_id')
    .whereRef('repository.org_id', '=', 'attempt.org_id')
    .whereRef('repository.workspace_id', '=', 'attempt.workspace_id')
    .where('attempt.org_id', '=', scope.orgId)
    .where('attempt.workspace_id', '=', scope.workspaceId)
    .where('repository.plan_id', '=', input.planId)
    .where('repository.deleted_at', 'is', null)
    .where('attempt.pr_state', '=', 'open')
    .where('attempt.id', 'in', latest)
    .where((eb) =>
      eb.or([
        eb('attempt.pr_checked_at', 'is', null),
        eb(
          'attempt.pr_checked_at',
          '<',
          sql<Date>`now() - interval '1 minute'`,
        ),
      ]),
    )
    .returning(['attempt.pr_number', 'repository.github_repository_id'])
    .execute();
}

/** Whether an attempt of the workspace tracks this repository's pull request. */
export async function isTrackedPullRequest(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly githubRepositoryId: string; readonly number: number },
): Promise<boolean> {
  const row = await executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .select('attempt.id')
    .where('attempt.org_id', '=', scope.orgId)
    .where('attempt.workspace_id', '=', scope.workspaceId)
    .where('repository.github_repository_id', '=', input.githubRepositoryId)
    .where('attempt.pr_number', '=', input.number)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * GitHub's state of one pull request, applied to every attempt of the
 * workspace tracking it, matched by GitHub's repository id and the pull
 * request's number and never by branch or address. A state older
 * than the one applied, by the pull request's `updated_at`, changes nothing,
 * so notices out of order cannot reopen a merged pull request, and merged
 * never moves back; a state, address and time already applied is not
 * written again. The address is refreshed with it. Answers how many
 * attempts it changed.
 */
export async function applyPullRequestState(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly githubRepositoryId: string;
    readonly number: number;
    readonly url: string;
    readonly state: SdkSetupPrState;
    readonly updatedAt: Date;
    readonly now: Date;
  },
): Promise<number> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      pr_state: input.state,
      pr_url: input.url,
      pr_state_at: input.updatedAt,
      updated_at: input.now,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('pr_number', '=', input.number)
    .where('pr_state_at', '<=', input.updatedAt)
    // Merged is final: a later close or reopen in the same second, or any
    // notice after, never moves it back.
    .$if(input.state !== 'merged', (query) =>
      query.where('pr_state', '<>', 'merged'),
    )
    // A read that changes nothing writes nothing.
    .where((eb) =>
      eb.or([
        eb('pr_state', 'is distinct from', input.state),
        eb('pr_url', 'is distinct from', input.url),
        eb('pr_state_at', 'is distinct from', input.updatedAt),
      ]),
    )
    .where('plan_repository_id', 'in', (eb) =>
      eb
        .selectFrom('sdk_setup_plan_repositories')
        .select('id')
        .where('org_id', '=', scope.orgId)
        .where('workspace_id', '=', scope.workspaceId)
        .where('github_repository_id', '=', input.githubRepositoryId),
    )
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** A renamed repository keeps its rows, under its new name (product doc §7, case 7). */
export async function renameRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly githubRepositoryId: string;
    readonly fullName: string;
    readonly now: Date;
  },
): Promise<void> {
  await executor
    .updateTable('sdk_setup_plan_repositories')
    .set({ full_name: input.fullName, updated_at: input.now })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('github_repository_id', '=', input.githubRepositoryId)
    .where('full_name', '<>', input.fullName)
    .execute();
}
