import {
  sql,
  type DatabaseExecutor,
  type SdkSetupAttemptFailure,
  type SdkSetupAttemptStatus,
  type SdkSetupPrState,
} from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type { Scope } from './repository.js';

/**
 * SDK setup's attempts.
 * A start, the page and the merged-pull-request refusal filter by the
 * resolved `org_id` and `workspace_id`; the day's cap by `org_id`, which is
 * an organization's. The runner's claim, heartbeat and report, the lease
 * sweep, the wake's count and the gateway's reports have no tenant in their
 * call: each reads only what its comment says, takes both ids from the row
 * it read for every write after, and returns nothing to a tenant.
 */

/** The statuses an attempt is live in: one per repository (`sdk_setup_attempts_live_unique`). */
export const LIVE_STATUSES = [
  'queued',
  'running',
  'publishing',
] as const satisfies readonly SdkSetupAttemptStatus[];

interface StatusChange {
  readonly status: SdkSetupAttemptStatus;
  readonly status_changed_at: Date;
  readonly status_changed_by: string | null;
  readonly updated_at: Date;
}

/**
 * Serialises the organization's starts, as the execution quota serialises
 * launches: held to the transaction's end, so a start counts the day's
 * attempts and inserts its own with no other start between (database design
 * §2.6).
 */
export async function lockOrganizationStarts(
  executor: DatabaseExecutor,
  orgId: string,
): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`sdk-setup-cap:${orgId}`}, 0))`.execute(
    executor,
  );
}

/**
 * The plan's live repositories among `ids`, locked in id order, so two
 * starts of one repository never number or supersede at the same time and
 * two starts of several never deadlock. `for no key update`, the lock an
 * update of the row takes: it excludes another start and an untick's `for
 * update`, and not the key-share lock an attempt's insert takes on its
 * repository, which nothing here needs to wait for.
 */
export function lockStartedRepositories(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planId: string; readonly ids: readonly string[] },
) {
  return executor
    .selectFrom('sdk_setup_plan_repositories')
    .select(['id', 'github_repository_id', 'full_name', 'discovery_failure'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_id', '=', input.planId)
    .where('id', 'in', input.ids)
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
}

/** The organization's Cloud attempts created since `since`: what the day's cap counts. */
export async function countCloudAttemptsSince(
  executor: DatabaseExecutor,
  orgId: string,
  since: Date,
): Promise<number> {
  const { n } = await executor
    .selectFrom('sdk_setup_attempts')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('org_id', '=', orgId)
    .where('mode', '=', 'cloud')
    .where('created_at', '>=', since)
    .executeTakeFirstOrThrow();
  return n;
}

/**
 * The GitHub repositories among `githubRepositoryIds` any of whose pull
 * requests an attempt tracks in the workspace was merged, through any plan
 * and whether the repository is still ticked: a start is refused for each.
 */
export async function listMergedRepositories(
  executor: DatabaseExecutor,
  scope: Scope,
  githubRepositoryIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (githubRepositoryIds.length === 0) return new Set();
  const rows = await executor
    .selectFrom('sdk_setup_attempts as attempt')
    .innerJoin('sdk_setup_plan_repositories as repository', (join) =>
      join
        .onRef('repository.id', '=', 'attempt.plan_repository_id')
        .onRef('repository.org_id', '=', 'attempt.org_id')
        .onRef('repository.workspace_id', '=', 'attempt.workspace_id'),
    )
    .select('repository.github_repository_id')
    .distinct()
    .where('repository.org_id', '=', scope.orgId)
    .where('repository.workspace_id', '=', scope.workspaceId)
    .where('repository.github_repository_id', 'in', githubRepositoryIds)
    .where('attempt.pr_state', '=', 'merged')
    .execute();
  return new Set(rows.map((row) => row.github_repository_id));
}

/** The live attempts of the given repositories: at most one each. */
export function listLiveAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryIds: readonly string[],
) {
  if (planRepositoryIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('sdk_setup_attempts')
    .select(['id', 'plan_repository_id', 'mode', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', 'in', planRepositoryIds)
    .where('status', 'in', LIVE_STATUSES)
    .execute();
}

/**
 * Ends unreported local attempts `superseded`, so their repositories' next
 * attempts can be live; answers how many it ended.
 */
export async function supersedeLocalAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptIds: readonly string[];
    readonly change: StatusChange;
  },
): Promise<number> {
  if (input.attemptIds.length === 0) return 0;
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set(input.change)
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', 'in', input.attemptIds)
    .where('mode', '=', 'local')
    .where('status', '=', 'queued')
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** Each repository's highest attempt number so far. */
export function findLastAttemptNumbers(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryIds: readonly string[],
) {
  return executor
    .selectFrom('sdk_setup_attempts')
    .select([
      'plan_repository_id',
      sql<number>`max(attempt_number)::int`.as('last'),
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', 'in', planRepositoryIds)
    .groupBy('plan_repository_id')
    .execute();
}

/** A repository a start locked: what its checks and its sentences name. */
export type StartedRepository = Awaited<
  ReturnType<typeof lockStartedRepositories>
>[number];

/** A repository's next attempt, numbered, with its frozen snapshot. */
export interface NewAttempt {
  readonly planRepositoryId: string;
  readonly attemptNumber: number;
  readonly snapshot: object;
}

export interface NewCloudAttempt extends NewAttempt {
  readonly model: string;
  readonly timeBudgetSeconds: number;
}

/** What an insert of attempts answers: what the audit names. */
export interface InsertedAttempt {
  readonly id: string;
  readonly plan_repository_id: string;
  readonly attempt_number: number;
}

/** Inserts the Cloud attempts `queued`, created now: the time the day's cap counts by. */
export function insertCloudAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attempts: readonly NewCloudAttempt[];
    readonly createdBy: string;
    readonly now: Date;
  },
) {
  return executor
    .insertInto('sdk_setup_attempts')
    .values(
      input.attempts.map((attempt) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        plan_repository_id: attempt.planRepositoryId,
        attempt_number: attempt.attemptNumber,
        mode: 'cloud' as const,
        status: 'queued' as const,
        status_changed_at: input.now,
        status_changed_by: input.createdBy,
        plan_snapshot: JSON.stringify(attempt.snapshot),
        model: attempt.model,
        time_budget_seconds: attempt.timeBudgetSeconds,
        created_by: input.createdBy,
        created_at: input.now,
        updated_at: input.now,
      })),
    )
    .returning(['id', 'plan_repository_id', 'attempt_number'])
    .execute();
}

/**
 * Inserts local attempts `queued`, for `agentrail setup apply` to read: no
 * model, time budget or git fields (`sdk_setup_attempts_cloud_check`,
 * `sdk_setup_attempts_local_git_check`), and counted by no cap.
 */
export function insertLocalAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attempts: readonly NewAttempt[];
    readonly createdBy: string;
    readonly now: Date;
  },
): Promise<InsertedAttempt[]> {
  return executor
    .insertInto('sdk_setup_attempts')
    .values(
      input.attempts.map((attempt) => ({
        org_id: scope.orgId,
        workspace_id: scope.workspaceId,
        plan_repository_id: attempt.planRepositoryId,
        attempt_number: attempt.attemptNumber,
        mode: 'local' as const,
        status: 'queued' as const,
        status_changed_at: input.now,
        status_changed_by: input.createdBy,
        plan_snapshot: JSON.stringify(attempt.snapshot),
        created_by: input.createdBy,
        created_at: input.now,
        updated_at: input.now,
      })),
    )
    .returning(['id', 'plan_repository_id', 'attempt_number'])
    .execute();
}

/** The repository's queued local attempt, which `agentrail setup apply` reads; at most one is live. */
export function findQueuedLocalAttempt(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryId: string,
) {
  return executor
    .selectFrom('sdk_setup_attempts')
    .select(['id', 'attempt_number', 'plan_snapshot'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', planRepositoryId)
    .where('mode', '=', 'local')
    .where('status', '=', 'queued')
    .executeTakeFirst();
}

/** One attempt of the repository, by its id: what a local report names. */
export function findAttemptOfRepository(
  executor: DatabaseExecutor,
  scope: Scope,
  input: { readonly planRepositoryId: string; readonly attemptId: string },
) {
  return executor
    .selectFrom('sdk_setup_attempts')
    .select(['id', 'mode', 'status'])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', input.planRepositoryId)
    .where('id', '=', input.attemptId)
    .executeTakeFirst();
}

/** The pull request a local report names, as GitHub has it. */
export interface ReportedPullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: SdkSetupPrState;
  /** GitHub's `updated_at`. */
  readonly stateAt: Date;
}

/**
 * Ends a queued local attempt `reported` with the developer's report and
 * the pull request they named, if any; undefined when it was no longer a
 * queued local attempt of the repository (a start superseded it, or another
 * report ended it first). Answers what the page shows of it.
 */
export function recordLocalReport(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly planRepositoryId: string;
    readonly attemptId: string;
    readonly change: StatusChange;
    readonly report: object;
    readonly pullRequest: ReportedPullRequest | null;
  },
) {
  const { pullRequest } = input;
  return executor
    .updateTable('sdk_setup_attempts')
    .set({
      ...input.change,
      report: JSON.stringify(input.report),
      pr_number: pullRequest?.number ?? null,
      pr_url: pullRequest?.url ?? null,
      pr_state: pullRequest?.state ?? null,
      pr_state_at: pullRequest?.stateAt ?? null,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', '=', input.planRepositoryId)
    .where('id', '=', input.attemptId)
    .where('mode', '=', 'local')
    .where('status', '=', 'queued')
    .returning([
      'id',
      'plan_repository_id',
      'attempt_number',
      'mode',
      'status',
      'failure',
      'failure_sentence',
      'pr_number',
      'pr_url',
      'pr_state',
    ])
    .executeTakeFirst();
}

/** Each repository's latest attempt, for the page. */
export function listLatestAttempts(
  executor: DatabaseExecutor,
  scope: Scope,
  planRepositoryIds: readonly string[],
) {
  if (planRepositoryIds.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('sdk_setup_attempts')
    .distinctOn('plan_repository_id')
    .select([
      'id',
      'plan_repository_id',
      'attempt_number',
      'mode',
      'status',
      'failure',
      'failure_sentence',
      'pr_number',
      'pr_url',
      'pr_state',
    ])
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('plan_repository_id', 'in', planRepositoryIds)
    .orderBy('plan_repository_id')
    .orderBy('attempt_number', 'desc')
    .execute();
}

/**
 * Queued Cloud attempts a runner may take, oldest first: only in undeleted
 * workspaces of active organizations whose plan's GitHub connection is
 * `connected` and, when `organizationIds` is set, of the organizations it
 * lists; and only in workspaces with fewer than
 * `runningCap` running, read without the claim lock, so a queue full of
 * waiting workspaces never hides one with a free slot (the claim counts
 * again under the lock). No tenant in the call (database design §2.1); the
 * claim takes each candidate's scope from its row.
 */
export function listClaimCandidates(
  executor: DatabaseExecutor,
  input: {
    readonly organizationIds: readonly string[] | null;
    readonly runningCap: number;
    readonly limit: number;
  },
) {
  let query = executor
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
      'attempt.org_id',
      'attempt.workspace_id',
      'repository.github_repository_id',
      'connection.external_id as installation_id',
    ])
    .where('attempt.mode', '=', 'cloud')
    .where('attempt.status', '=', 'queued')
    .where('connection.status', '=', 'connected')
    .where('workspace.deleted_at', 'is', null)
    .where('organization.status', '=', 'active')
    .where(
      (eb) =>
        eb
          .selectFrom('sdk_setup_attempts as running')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('running.org_id', '=', 'attempt.org_id')
          .whereRef('running.workspace_id', '=', 'attempt.workspace_id')
          .where('running.status', '=', 'running'),
      '<',
      input.runningCap,
    );
  if (input.organizationIds !== null)
    query =
      input.organizationIds.length === 0
        ? query.where(sql<boolean>`false`)
        : query.where('attempt.org_id', 'in', input.organizationIds);
  return query
    .orderBy('attempt.created_at')
    .orderBy('attempt.id')
    .limit(input.limit)
    .execute();
}

/**
 * The workspace's claim lock, tried and never waited for: true when this
 * transaction holds it until it ends, false when another claim does, whose
 * workspace this claim then skips (database design §2.6).
 */
export async function tryLockWorkspaceClaim(
  executor: DatabaseExecutor,
  workspaceId: string,
): Promise<boolean> {
  const result = await sql<{
    locked: boolean;
  }>`select pg_try_advisory_xact_lock(hashtextextended(${`sdk-setup-claim:${workspaceId}`}, 0)) as locked`.execute(
    executor,
  );
  return result.rows[0]?.locked === true;
}

/** How many of the workspace's attempts run now, across its plans. */
export async function countRunningInWorkspace(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<number> {
  const { n } = await executor
    .selectFrom('sdk_setup_attempts')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('status', '=', 'running')
    .executeTakeFirstOrThrow();
  return n;
}

/**
 * Hands a queued Cloud attempt to a runner under a lease; undefined when it
 * is no longer queued.
 */
export function markAttemptRunning(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly runnerId: string;
    readonly leaseExpiresAt: Date;
    readonly change: StatusChange;
  },
) {
  return executor
    .updateTable('sdk_setup_attempts')
    .set({
      ...input.change,
      runner_id: input.runnerId,
      lease_expires_at: input.leaseExpiresAt,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('mode', '=', 'cloud')
    .where('status', '=', 'queued')
    .returning(['id', 'plan_snapshot', 'model', 'time_budget_seconds'])
    .executeTakeFirst();
}

/** The agent image the catalogue holds under a name, by digest. */
export function findAgentImage(executor: DatabaseExecutor, name: string) {
  return executor
    .selectFrom('simulation_agents')
    .select(['image_reference', 'image_digest'])
    .where('name', '=', name)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

/**
 * An attempt by its server-minted id alone, locked, with its plan's
 * connection's state: what the heartbeat, the report and the gateway's
 * refusal read (database design §2.1). Its scope comes from the row.
 */
export function lockAttemptById(executor: DatabaseExecutor, attemptId: string) {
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
    .innerJoin('organizations as organization', (join) =>
      join.onRef('organization.id', '=', 'attempt.org_id'),
    )
    .select([
      'attempt.id',
      'attempt.org_id',
      'attempt.workspace_id',
      'attempt.mode',
      'attempt.status',
      'attempt.failure',
      'attempt.runner_id',
      'connection.status as connection_status',
      'organization.status as org_status',
    ])
    .where('attempt.id', '=', attemptId)
    .forUpdate('attempt')
    .executeTakeFirst();
}

/** Renews a running attempt's lease while this runner holds it; false otherwise. */
export async function extendLease(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly runnerId: string;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({ lease_expires_at: input.leaseExpiresAt, updated_at: input.now })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'running')
    .where('runner_id', '=', input.runnerId)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Ends a Cloud attempt `failed`, with its reason and the customer's
 * sentence, from one of `from`: a runner's hold ends with it. False when it
 * was in none of them.
 */
export async function failAttempt(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly from: readonly SdkSetupAttemptStatus[];
    readonly failure: SdkSetupAttemptFailure;
    readonly sentence: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      status: 'failed',
      status_changed_at: input.now,
      status_changed_by: null,
      updated_at: input.now,
      failure: input.failure,
      failure_sentence: input.sentence,
      runner_id: null,
      lease_expires_at: null,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('mode', '=', 'cloud')
    .where('status', 'in', input.from)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Replaces a failed attempt's reason, from one of `from`: a provider's
 * refusal is the cause of an `agent_ended` or `no_result`.
 */
export async function replaceFailure(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly from: readonly SdkSetupAttemptFailure[];
    readonly failure: SdkSetupAttemptFailure;
    readonly sentence: string;
    readonly now: Date;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      failure: input.failure,
      failure_sentence: input.sentence,
      updated_at: input.now,
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'failed')
    .where('failure', 'in', input.from)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * The runner's report taken: the attempt goes `publishing` with the commit
 * it cloned and the parsed report, and the runner's hold ends. False when
 * this runner no longer held it running.
 */
export async function markAttemptPublishing(
  executor: DatabaseExecutor,
  scope: Scope,
  input: {
    readonly attemptId: string;
    readonly runnerId: string;
    readonly baseCommit: string;
    readonly report: object;
    readonly now: Date;
  },
): Promise<boolean> {
  const result = await executor
    .updateTable('sdk_setup_attempts')
    .set({
      status: 'publishing',
      status_changed_at: input.now,
      status_changed_by: null,
      updated_at: input.now,
      runner_id: null,
      lease_expires_at: null,
      base_commit: input.baseCommit,
      report: JSON.stringify(input.report),
    })
    .where('org_id', '=', scope.orgId)
    .where('workspace_id', '=', scope.workspaceId)
    .where('id', '=', input.attemptId)
    .where('status', '=', 'running')
    .where('runner_id', '=', input.runnerId)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/** The workspace's hash key, which a report is scanned for. */
export async function findWorkspaceHashKey(
  executor: DatabaseExecutor,
  scope: Scope,
): Promise<string> {
  const row = await executor
    .selectFrom('workspaces')
    .select('hash_key')
    .where('org_id', '=', scope.orgId)
    .where('id', '=', scope.workspaceId)
    .executeTakeFirstOrThrow();
  return row.hash_key;
}

const returnedScope = ['id', 'org_id', 'workspace_id'] as const;

/**
 * The lease sweep's first step: live Cloud attempts whose plan's connection
 * ended end `connection_ended`, before any lease is read, so a heartbeat
 * that stopped with its connection is never called `lease_expired`. Local
 * attempts are never touched (database design §7). No tenant in the call:
 * the attempts are found by their connection's liveness.
 */
export function endAttemptsOfEndedConnections(
  executor: DatabaseExecutor,
  input: {
    readonly sentence: string;
    readonly now: Date;
    readonly limit: number;
  },
) {
  return executor
    .updateTable('sdk_setup_attempts')
    .set(failedFields('connection_ended', input))
    .where('id', 'in', (eb) =>
      eb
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
        .select('attempt.id')
        .where('attempt.mode', '=', 'cloud')
        .where('attempt.status', 'in', LIVE_STATUSES)
        .where('connection.status', '=', 'disconnected')
        .limit(input.limit),
    )
    .where('mode', '=', 'cloud')
    .where('status', 'in', LIVE_STATUSES)
    .returning(returnedScope)
    .execute();
}

/** Running attempts whose lease lapsed end `lease_expired`: their runner stopped renewing. */
export function expireLapsedLeases(
  executor: DatabaseExecutor,
  input: {
    readonly sentence: string;
    readonly now: Date;
    readonly limit: number;
  },
) {
  return executor
    .updateTable('sdk_setup_attempts')
    .set(failedFields('lease_expired', input))
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('sdk_setup_attempts')
        .select('id')
        .where('status', '=', 'running')
        .where('lease_expires_at', '<', input.now)
        .limit(input.limit),
    )
    .where('status', '=', 'running')
    .where('lease_expires_at', '<', input.now)
    .returning(returnedScope)
    .execute();
}

/** Attempts `publishing` since before `before`, whose hand-off is sent again. */
export function listPublishingSince(
  executor: DatabaseExecutor,
  input: { readonly before: Date; readonly limit: number },
) {
  return executor
    .selectFrom('sdk_setup_attempts as attempt')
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
    .select(['attempt.id', 'attempt.org_id', 'attempt.workspace_id'])
    .where('attempt.status', '=', 'publishing')
    .where('attempt.status_changed_at', '<', input.before)
    .where('workspace.deleted_at', 'is', null)
    .where('organization.status', '=', 'active')
    .orderBy('attempt.status_changed_at')
    .limit(input.limit)
    .execute();
}

/** Attempts `publishing` since before `before` end `publish_gave_up`. */
export function giveUpPublishing(
  executor: DatabaseExecutor,
  input: {
    readonly before: Date;
    readonly sentence: string;
    readonly now: Date;
    readonly limit: number;
  },
) {
  return executor
    .updateTable('sdk_setup_attempts')
    .set(failedFields('publish_gave_up', input))
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('sdk_setup_attempts')
        .select('id')
        .where('status', '=', 'publishing')
        .where('status_changed_at', '<', input.before)
        .limit(input.limit),
    )
    .where('status', '=', 'publishing')
    .where('status_changed_at', '<', input.before)
    .returning(returnedScope)
    .execute();
}

function failedFields(
  failure: SdkSetupAttemptFailure,
  input: { readonly sentence: string; readonly now: Date },
) {
  return {
    status: 'failed' as const,
    status_changed_at: input.now,
    status_changed_by: null,
    updated_at: input.now,
    failure,
    failure_sentence: input.sentence,
    runner_id: null,
    lease_expires_at: null,
  };
}

/**
 * What the wake asks Batch for. `waiting`: per undeleted
 * workspace of an active organization setup is available to, its queued
 * Cloud attempts whose own plan's connection is `connected`, at most
 * `greatest(0, runningCap − running)` where `running` is every running
 * attempt of that workspace, across its plans; summed. `running`: every
 * running attempt in every workspace, available or not, so a draining
 * organization's jobs still count as active. Only numbers come back; no
 * tenant in the call.
 */
export async function countSetupWork(
  executor: DatabaseExecutor,
  input: {
    readonly organizationIds: readonly string[] | null;
    readonly runningCap: number;
  },
): Promise<{ readonly waiting: number; readonly running: number }> {
  const allowed =
    input.organizationIds === null
      ? sql<boolean>`true`
      : input.organizationIds.length === 0
        ? sql<boolean>`false`
        : sql<boolean>`attempt.org_id in (${sql.join(input.organizationIds)})`;
  const result = await sql<{ waiting: number; running: number }>`
    with running as (
      select org_id, workspace_id, count(*)::int as n
      from sdk_setup_attempts
      where status = 'running'
      group by org_id, workspace_id
    ),
    queued as (
      select attempt.org_id, attempt.workspace_id, count(*)::int as n
      from sdk_setup_attempts attempt
      join sdk_setup_plan_repositories repository
        on repository.id = attempt.plan_repository_id
        and repository.org_id = attempt.org_id
        and repository.workspace_id = attempt.workspace_id
      join sdk_setup_plans plan
        on plan.id = repository.plan_id
        and plan.org_id = repository.org_id
        and plan.workspace_id = repository.workspace_id
      join integration_connections connection
        on connection.id = plan.connection_id
        and connection.org_id = plan.org_id
        and connection.workspace_id = plan.workspace_id
      join workspaces workspace
        on workspace.id = attempt.workspace_id
        and workspace.org_id = attempt.org_id
      join organizations organization on organization.id = attempt.org_id
      where attempt.mode = 'cloud'
        and attempt.status = 'queued'
        and connection.status = 'connected'
        and workspace.deleted_at is null
        and organization.status = 'active'
        and ${allowed}
      group by attempt.org_id, attempt.workspace_id
    )
    select
      coalesce((
        select sum(least(queued.n, greatest(0, ${input.runningCap}::int - coalesce(running.n, 0))))
        from queued
        left join running
          on running.org_id = queued.org_id
          and running.workspace_id = queued.workspace_id
      ), 0)::int as waiting,
      coalesce((select sum(n) from running), 0)::int as running
  `.execute(executor);
  const [row] = result.rows;
  if (row === undefined)
    throw new InvariantViolationError('A select of two counts returned no row');
  return { waiting: row.waiting, running: row.running };
}

/** An attempt's scope by the id a run token names; the gateway's usage report reads it. */
export function findAttemptScope(
  executor: DatabaseExecutor,
  attemptId: string,
) {
  return executor
    .selectFrom('sdk_setup_attempts')
    .select(['id', 'org_id', 'workspace_id'])
    .where('id', '=', attemptId)
    .executeTakeFirst();
}
