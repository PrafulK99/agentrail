import { randomUUID } from 'node:crypto';

import {
  SDK_SETUP_REPOSITORIES_MAX,
  type SdkSetupAttemptMode,
  type SdkSetupAvailability,
  type SdkSetupGithub,
  type SdkSetupPlanRead,
  type SdkSetupPlanView,
  type SdkSetupRepositoryChoices,
  type SdkSetupServiceChangeRequest,
  type SdkSetupStartRequest,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAccessContext,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type BulkAuditWriter } from '../../audit/audit-writer.js';
import {
  buildSoftDelete,
  buildStatusChange,
} from '../../domain/lifecycle-fields.js';
import {
  ConflictError,
  InvariantViolationError,
  NotFoundError,
  recordNotFound,
  RetryableThirdPartyError,
  TerminalThirdPartyError,
  ValidationError,
} from '../../errors/index.js';
import {
  GithubRateLimitedError,
  type GithubInstallationAccess,
  type GithubRepository,
  type GithubSdkSetup,
  type GithubSourceReader,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
} from '../../ports/integration-vendor.js';
import {
  countCloudAttemptsSince,
  findLastAttemptNumbers,
  listLiveAttempts,
  listMergedRepositories,
  insertCloudAttempts,
  listLatestAttempts,
  lockOrganizationStarts,
  lockStartedRepositories,
  insertLocalAttempts,
  type InsertedAttempt,
  type NewAttempt,
  type StartedRepository,
  supersedeLocalAttempts,
} from './attempt-repository.js';
import {
  type SdkSetupCaps,
  SDK_SETUP_MODEL,
  SDK_SETUP_TIME_BUDGET_SECONDS,
  startOfUtcDay,
} from './attempt-settings.js';
import { sdkSetupAvailable, type SdkSetupSwitch } from './availability.js';
import { byCodeUnits } from './domain/discovery.js';
import { buildPlanSnapshot } from './domain/snapshot.js';
import { suggestionOf } from './domain/suggestion.js';
import {
  SdkSetupDailyLimitError,
  SdkSetupGithubRefusedError,
  SdkSetupUnavailableError,
  SdkSetupWriteAccessMissingError,
} from './errors.js';
import type {
  SdkSetupAttemptEvents,
  SdkSetupDiscoveryRequests,
} from './events.js';
import { planInputOf, planViewOf, readPlanRows } from './plan-view.js';
import type { SdkSetupPullRequestTracking } from './pull-request-tracking.js';
import {
  countLivePlanRepositories,
  findLiveGithubConnection,
  findPlanOfConnection,
  findPlanWithConnection,
  hasLiveCloudAttempt,
  insertPlan,
  insertPlanRepository,
  listLiveSources,
  listPlanRepositories,
  lockLivePlanRepository,
  lockPlanOfConnection,
  lockPlanRepositoryByGithubId,
  lockService,
  requestDiscovery,
  restorePlanRepository,
  type Scope,
  softDeletePlanRepository,
  updateService,
} from './repository.js';

/**
 * The setup page's commands:
 * the capability probe, the repository list, the plan with what the planner
 * makes of it, ticking and unticking repositories, Scan again, and the
 * review's edits. Every one but the availability read is refused for an
 * organization setup is not available to. GitHub is called with no
 * transaction open; each write is one short transaction, and a discovery is
 * asked for after it commits.
 */

export interface SdkSetupGithubAccess {
  readonly setup: GithubSdkSetup;
  /** The installation-wide reader that lists repositories, as the Brand Vault's does. */
  readonly sources: GithubSourceReader;
}

export interface PlanRepositoryParams {
  readonly workspaceId: string;
  readonly planId: string;
  readonly repositoryId: string;
}

export interface PlanServiceParams {
  readonly workspaceId: string;
  readonly planId: string;
  readonly serviceId: string;
}

export interface SdkSetupService {
  /** Whether setup is on for the workspace's organization; any member may ask. */
  availability(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<SdkSetupAvailability>;
  /** What GitHub lets Agentrail do, read now and never stored. */
  github(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<SdkSetupGithub>;
  /** Every repository the installation can see, archived and forks left out, last pushed first. */
  repositories(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<SdkSetupRepositoryChoices>;
  readPlan(
    context: OrganizationAdminContext,
    workspaceId: string,
  ): Promise<SdkSetupPlanRead>;
  /** Ticks a repository, by GitHub's id, creating the plan with the first. */
  addRepository(
    context: OrganizationAdminContext,
    workspaceId: string,
    githubRepositoryId: string,
  ): Promise<SdkSetupPlanView>;
  /** Unticks a repository; refused while a Cloud attempt of it is live. */
  removeRepository(
    context: OrganizationAdminContext,
    params: PlanRepositoryParams,
  ): Promise<SdkSetupPlanView>;
  scanRepository(
    context: OrganizationAdminContext,
    params: PlanRepositoryParams,
  ): Promise<SdkSetupPlanView>;
  changeService(
    context: OrganizationAdminContext,
    params: PlanServiceParams,
    change: SdkSetupServiceChangeRequest,
  ): Promise<SdkSetupPlanView>;
  /**
   * Starts the chosen repositories of the workspace's plan, all of them or
   * none, each with a queued attempt and its frozen snapshot: in Cloud, counted against the organization's day and woken in the
   * setup pool; or locally, counted by no cap and waiting for
   * `agentrail setup apply` to read it.
   */
  startAttempts(
    context: OrganizationAdminContext,
    workspaceId: string,
    request: SdkSetupStartRequest,
  ): Promise<SdkSetupPlanView>;
}

/** What a start needs beyond the page's commands. */
export interface SdkSetupStarts {
  readonly caps: SdkSetupCaps;
  /** The instruction pack a start freezes into each snapshot. */
  readonly instructionPackVersion: string;
  readonly events: Pick<SdkSetupAttemptEvents, 'workAvailable'>;
}

const REPOSITORY_RESOURCE = 'sdk_setup_plan_repository';
const SERVICE_RESOURCE = 'sdk_setup_service';
const REPOSITORY_ADDED = 'sdk_setup.repository_added';
const REPOSITORY_REMOVED = 'sdk_setup.repository_removed';
const SERVICE_CHANGED = 'sdk_setup.service_changed';
const ATTEMPT_RESOURCE = 'sdk_setup_attempt';
const ATTEMPT_STARTED = 'sdk_setup.attempt_started';

/** The most recently pushed repositories the list may suggest. */
const SUGGESTED_AMONG = 50;

const NOT_CONNECTED =
  'Connect GitHub to this workspace to set up the SDK from your repositories.';
const PAUSED =
  'The GitHub connection is paused. Resume it in Integrations, then try again.';

/** Each source kind a service of a kind sends through. */
const SOURCE_KIND_OF_SERVICE = {
  browser: 'browser',
  edge: 'edge',
  server: 'node',
} as const;

/**
 * GitHub's failures as answers the page reads; GitHub's own words stay in
 * the cause, for the logs and Sentry.
 */
export async function atGithub<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error: unknown) {
    if (
      error instanceof IntegrationReadUnavailableError ||
      error instanceof GithubRateLimitedError
    )
      throw new RetryableThirdPartyError("Couldn't reach GitHub. Try again.", {
        cause: error,
      });
    if (error instanceof IntegrationReadRejectedError)
      throw new TerminalThirdPartyError(
        'GitHub refused to answer Agentrail. Check the GitHub connection in Integrations.',
        { cause: error },
      );
    throw error;
  }
}

function capabilitiesOf(
  access: Extract<GithubInstallationAccess, { kind: 'found' }>,
) {
  return {
    readCode: access.capabilities.readCode,
    openPullRequests: access.capabilities.openPullRequests,
    readDeployments: access.capabilities.readDeployments,
  };
}

/** A locked repository's full name, for a refusal's sentence. */
function nameOf(
  repositories: readonly { readonly id: string; readonly full_name: string }[],
  planRepositoryId: string,
): string {
  const repository = repositories.find((one) => one.id === planRepositoryId);
  if (repository === undefined)
    throw new InvariantViolationError(
      'A live attempt names a repository the start did not lock',
    );
  return repository.full_name;
}

/** GitHub's numeric id, which every token and read names; the contract bounds its digits. */
function repositoryIdOf(githubRepositoryId: string): number {
  const id = Number(githubRepositoryId);
  if (!Number.isSafeInteger(id))
    throw new ValidationError('This is not a GitHub repository id.');
  return id;
}

export function createSdkSetupService(input: {
  readonly database: DatabaseRuntime['db'];
  readonly setup: SdkSetupSwitch | undefined;
  /** Absent where the GitHub App is not configured; the switch on needs it. */
  readonly github: SdkSetupGithubAccess | undefined;
  readonly discovery: SdkSetupDiscoveryRequests;
  readonly starts: SdkSetupStarts;
  /** Reads the pull requests shown as open from GitHub before the page and a start read them. */
  readonly pullRequests: SdkSetupPullRequestTracking;
  readonly accessContext?: AccessContextService;
  readonly audits?: BulkAuditWriter;
  readonly now?: () => Date;
}): SdkSetupService {
  const {
    database,
    setup,
    discovery,
    starts,
    pullRequests,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  /** The workspace, when setup is available to its organization. */
  async function availableScope(
    context: OrganizationAccessContext,
    workspaceId: string,
  ): Promise<Scope> {
    const workspace = await accessContext.requireWorkspace(
      database,
      context,
      workspaceId,
    );
    if (!sdkSetupAvailable(setup, workspace.orgId))
      throw new SdkSetupUnavailableError();
    return { orgId: workspace.orgId, workspaceId: workspace.workspaceId };
  }

  function githubOf(): SdkSetupGithubAccess {
    // `loadConfig` refuses the switch on without the GitHub App.
    if (input.github === undefined)
      throw new InvariantViolationError(
        'SDK setup is available without the GitHub App',
      );
    return input.github;
  }

  async function liveConnection(scope: Scope) {
    const connection = await findLiveGithubConnection(database, scope);
    if (connection === undefined) throw new ConflictError(NOT_CONNECTED);
    return connection;
  }

  /** A plan of the workspace whose connection is still live; any other is no plan at all. */
  async function livePlan(scope: Scope, planId: string) {
    const plan = await findPlanWithConnection(database, scope, planId);
    if (plan === undefined || plan.connection_status === 'disconnected')
      throw recordNotFound('setup plan');
    return plan;
  }

  async function viewOf(scope: Scope, planId: string) {
    const rows = await readPlanRows(database, scope, planId);
    const latest = await listLatestAttempts(
      database,
      scope,
      rows.repositories.map((repository) => repository.id),
    );
    const today = await countCloudAttemptsSince(
      database,
      scope.orgId,
      startOfUtcDay(now()),
    );
    return planViewOf(planId, rows, {
      latest,
      cloudAttemptsLeftToday: Math.max(0, starts.caps.attemptsPerDay - today),
    });
  }

  /** The plan's repositories a start names, locked; any not in the plan refuses the start. */
  async function lockForStart(
    trx: DatabaseExecutor,
    scope: Scope,
    planId: string,
    ids: readonly string[],
  ) {
    const repositories = await lockStartedRepositories(trx, scope, {
      planId,
      ids,
    });
    if (repositories.length !== ids.length) throw recordNotFound('repository');
    return repositories;
  }

  /**
   * Refuses a repository the installation no longer sees, one whose pull
   * request merged, or one with a live attempt, except an unreported local
   * attempt, which gives way to the new start: Cloud or local,
   * a start supersedes it under its row lock.
   */
  async function makeRoom(
    trx: DatabaseExecutor,
    scope: Scope,
    context: OrganizationAdminContext,
    repositories: readonly StartedRepository[],
    at: Date,
  ): Promise<void> {
    // A repository the installation no longer sees cannot be cloned, and
    // its plan is stale for a local run too: refused before it uses the day
    // or wakes a job.
    const gone = repositories.find(
      (repository) => repository.discovery_failure === 'repository_gone',
    );
    if (gone !== undefined)
      throw new ConflictError(
        `Agentrail's GitHub app can no longer see ${gone.full_name}. Give the app access to it on GitHub, then scan it again.`,
      );
    const merged = await listMergedRepositories(
      trx,
      scope,
      repositories.map((repository) => repository.github_repository_id),
    );
    const mergedOne = repositories.find((repository) =>
      merged.has(repository.github_repository_id),
    );
    if (mergedOne !== undefined)
      throw new ConflictError(
        `A pull request Agentrail opened for ${mergedOne.full_name} was merged, so it cannot be set up again here.`,
      );
    const live = await listLiveAttempts(
      trx,
      scope,
      repositories.map((repository) => repository.id),
    );
    const busy = live.find(
      (attempt) => !(attempt.mode === 'local' && attempt.status === 'queued'),
    );
    if (busy !== undefined)
      throw new ConflictError(
        `${nameOf(repositories, busy.plan_repository_id)} is already being set up. Wait for its run to end, then start it again.`,
      );
    // Unreported local runs give way; their rows' locks are held.
    await supersedeLocalAttempts(trx, scope, {
      attemptIds: live.map((attempt) => attempt.id),
      change: buildStatusChange({
        status: 'superseded',
        changedBy: context.userId,
        now: at,
      }),
    });
  }

  /** Each repository's next attempt, numbered, with its snapshot frozen from the locked rows. */
  async function newAttemptsOf(
    trx: DatabaseExecutor,
    scope: Scope,
    planId: string,
    repositories: readonly StartedRepository[],
  ): Promise<NewAttempt[]> {
    const input = planInputOf(await readPlanRows(trx, scope, planId));
    const last = new Map(
      (
        await findLastAttemptNumbers(
          trx,
          scope,
          repositories.map((repository) => repository.id),
        )
      ).map((row) => [row.plan_repository_id, row.last]),
    );
    return repositories.map((repository) => {
      const built = buildPlanSnapshot({
        planId,
        planRepositoryId: repository.id,
        plan: input,
        instructionPackVersion: starts.instructionPackVersion,
      });
      switch (built.kind) {
        case 'built':
          break;
        case 'not_discovered':
          throw new ConflictError(
            `Agentrail has not found ${repository.full_name}'s services yet. Wait for its scan to finish, then start it.`,
          );
        case 'nothing_to_set_up':
          throw new ConflictError(
            `No selected service of ${repository.full_name} gets a pull request. Select one, or leave the repository out.`,
          );
        case 'plan_too_large':
          throw new ConflictError(
            `${repository.full_name} has more contracts or merge steps than one run can carry. Untick some of the plan's services, then start it again.`,
          );
      }
      return {
        planRepositoryId: repository.id,
        // A repository never started has no attempt yet.
        attemptNumber: (last.get(repository.id) ?? 0) + 1,
        snapshot: built.snapshot,
      };
    });
  }

  async function auditStarts(
    trx: DatabaseExecutor,
    scope: Scope,
    context: OrganizationAdminContext,
    planId: string,
    inserted: readonly InsertedAttempt[],
    mode: SdkSetupAttemptMode,
  ): Promise<void> {
    await audits.appendMany(
      trx,
      inserted.map((attempt) => ({
        orgId: scope.orgId,
        attribution: context.attribution,
        action: ATTEMPT_STARTED,
        resourceType: ATTEMPT_RESOURCE,
        resourceId: attempt.id,
        metadata: {
          workspaceId: scope.workspaceId,
          planId,
          planRepositoryId: attempt.plan_repository_id,
          attemptNumber: attempt.attempt_number,
          mode,
        },
        correlationId: null,
      })),
    );
  }

  /**
   * Whether the installation lets Agentrail open pull requests, read now: a start on one that may only read is refused with the code
   * the page offers the Local Runner on.
   */
  async function requireCloudAccess(installationId: string): Promise<void> {
    const access = await atGithub(() =>
      githubOf().setup.installationAccess(installationId),
    );
    if (access.kind === 'gone')
      throw new ConflictError(
        "Agentrail's app was removed from this GitHub account. Connect GitHub again in Integrations.",
      );
    if (access.paused)
      throw new ConflictError(
        "Agentrail's app is suspended on this GitHub account. Unsuspend it on GitHub, then try again.",
      );
    if (!access.capabilities.openPullRequests)
      throw new SdkSetupWriteAccessMissingError();
  }

  /** The repository as the installation sees it now, refused with what the Admin can do. */
  async function openRepository(
    installationId: string,
    repositoryId: number,
  ): Promise<GithubRepository> {
    const opening = await atGithub(() =>
      githubOf().setup.openForReading({ installationId, repositoryId }),
    );
    if (opening.kind === 'opened') return opening.repository;
    switch (opening.reason) {
      case 'repository_gone':
        throw new NotFoundError(
          "Agentrail's GitHub app cannot see this repository. Give the app access to it on GitHub, then choose it again.",
        );
      case 'installation_gone':
        throw new ConflictError(
          "Agentrail's app was removed from this GitHub account. Connect GitHub again in Integrations.",
        );
      case 'installation_paused':
        throw new ConflictError(
          "Agentrail's app is suspended on this GitHub account. Unsuspend it on GitHub, then try again.",
        );
      case 'permissions_missing':
        throw new ConflictError(
          "Agentrail's GitHub app may not read code in this account. Approve its permissions on GitHub, then try again.",
        );
      case 'other':
        throw new TerminalThirdPartyError(
          "GitHub refused to let Agentrail read this repository. Check the GitHub organization's access policies, then try again.",
          {
            cause: new SdkSetupGithubRefusedError(
              `Opening a repository to choose it failed: ${opening.message}`,
            ),
          },
        );
    }
  }

  /**
   * Asks for a repository's discovery again under a new ask, which the event
   * sent after this commit carries: only that event's run may begin it.
   */
  async function resend(
    trx: DatabaseExecutor,
    scope: Scope,
    planRepositoryId: string,
    changedBy: string,
  ): Promise<{ planRepositoryId: string; requestId: string }> {
    const requestId = randomUUID();
    await requestDiscovery(trx, scope, {
      planRepositoryId,
      requestId,
      change: buildStatusChange({ status: 'pending', changedBy, now: now() }),
    });
    return { planRepositoryId, requestId };
  }

  return {
    async availability(context, workspaceId) {
      const workspace = await accessContext.requireWorkspace(
        database,
        context,
        workspaceId,
      );
      return { available: sdkSetupAvailable(setup, workspace.orgId) };
    },

    async github(context, workspaceId) {
      const scope = await availableScope(context, workspaceId);
      const connection = await findLiveGithubConnection(database, scope);
      if (connection === undefined) return { state: 'not_connected' };
      const access = await atGithub(() =>
        githubOf().setup.installationAccess(connection.external_id),
      );
      if (access.kind === 'gone') return { state: 'removed' };
      return {
        state: 'connected',
        paused: connection.status === 'paused' || access.paused,
        settingsUrl: access.settingsUrl,
        capabilities: capabilitiesOf(access),
      };
    },

    async repositories(context, workspaceId) {
      const scope = await availableScope(context, workspaceId);
      const connection = await liveConnection(scope);
      // A paused connection reads nothing from GitHub.
      if (connection.status === 'paused') throw new ConflictError(PAUSED);
      const listed = await atGithub(async () =>
        (
          await githubOf().sources.openInstallation(connection.external_id)
        ).listRepositories(),
      );
      const plan = await findPlanOfConnection(database, scope, connection.id);
      const inPlan = new Set(
        plan === undefined
          ? []
          : (await listPlanRepositories(database, scope, plan.id)).map(
              (repository) => repository.github_repository_id,
            ),
      );
      const at = now();
      return {
        repositories: listed
          .filter((repository) => !repository.archived && !repository.fork)
          .sort(
            (a, b) =>
              byCodeUnits(b.pushedAt ?? '', a.pushedAt ?? '') ||
              byCodeUnits(
                `${a.owner}/${a.name}`.toLowerCase(),
                `${b.owner}/${b.name}`.toLowerCase(),
              ),
          )
          .map((repository, index) => {
            // Only the most recently pushed are suggested,
            // from the listing itself: no GitHub call per repository.
            const reason =
              index < SUGGESTED_AMONG ? suggestionOf(repository, at) : null;
            return {
              githubRepositoryId: String(repository.id),
              fullName: `${repository.owner}/${repository.name}`,
              private: repository.private,
              pushedAt: repository.pushedAt,
              inPlan: inPlan.has(String(repository.id)),
              suggested: reason !== null,
              suggestedReason: reason,
            };
          }),
      };
    },

    async readPlan(context, workspaceId) {
      const scope = await availableScope(context, workspaceId);
      const connection = await findLiveGithubConnection(database, scope);
      if (connection === undefined) return { plan: null };
      const plan = await findPlanOfConnection(database, scope, connection.id);
      if (plan === undefined) return { plan: null };
      // A notice GitHub never sent again cannot leave one shown open (design
      // ); a paused connection reads nothing from GitHub.
      if (connection.status === 'connected')
        await pullRequests.refreshOpen(scope, {
          installationId: connection.external_id,
          planId: plan.id,
        });
      return { plan: await viewOf(scope, plan.id) };
    },

    async addRepository(context, workspaceId, githubRepositoryId) {
      const scope = await availableScope(context, workspaceId);
      const connection = await liveConnection(scope);
      if (connection.status === 'paused') throw new ConflictError(PAUSED);
      const repository = await openRepository(
        connection.external_id,
        repositoryIdOf(githubRepositoryId),
      );
      if (repository.archived || repository.fork)
        throw new ConflictError(
          'Archived repositories and forks cannot be set up. Choose another repository.',
        );
      const fullName = `${repository.owner}/${repository.name}`;
      const at = now();
      // The ask this tick's event carries, if the tick adds the repository.
      const asked = randomUUID();
      const { planId, discover } = await database
        .transaction()
        .execute(async (trx) => {
          await insertPlan(trx, {
            ...scope,
            connectionId: connection.id,
            createdBy: context.userId,
            now: at,
          });
          // Locked, so concurrent ticks of this plan take their turn.
          const plan = await lockPlanOfConnection(trx, scope, connection.id);
          if (plan === undefined)
            throw new InvariantViolationError(
              'A setup plan inserted in this transaction is missing',
            );
          const key = { planId: plan.id, githubRepositoryId };
          const row = await lockPlanRepositoryByGithubId(trx, scope, key);
          // Ticked already: asked for again only while it waits to be
          // discovered (a send that failed after its commit).
          if (row !== undefined && row.deleted_at === null)
            return {
              planId: plan.id,
              discover:
                row.status === 'pending'
                  ? await resend(trx, scope, row.id, context.userId)
                  : null,
            };
          if (
            (await countLivePlanRepositories(trx, scope, plan.id)) >=
            SDK_SETUP_REPOSITORIES_MAX
          )
            throw new ConflictError(
              `A setup plan holds at most ${String(SDK_SETUP_REPOSITORIES_MAX)} repositories. Remove one to add another.`,
            );
          // Unticked before: the same row comes back (database design §2.2).
          const planRepositoryId =
            row === undefined
              ? await insertPlanRepository(trx, {
                  ...scope,
                  ...key,
                  fullName,
                  defaultBranch: repository.defaultBranch,
                  requestId: asked,
                  createdBy: context.userId,
                  now: at,
                })
              : (await restorePlanRepository(trx, scope, {
                    planRepositoryId: row.id,
                    fullName,
                    defaultBranch: repository.defaultBranch,
                    requestId: asked,
                    change: buildStatusChange({
                      status: 'pending',
                      changedBy: context.userId,
                      now: at,
                    }),
                  }))
                ? row.id
                : undefined;
          if (planRepositoryId === undefined)
            throw new InvariantViolationError(
              'A plan repository neither added nor restored under its plan lock',
            );
          await audits.append(trx, {
            orgId: scope.orgId,
            attribution: context.attribution,
            action: REPOSITORY_ADDED,
            resourceType: REPOSITORY_RESOURCE,
            resourceId: planRepositoryId,
            metadata: {
              workspaceId: scope.workspaceId,
              planId: plan.id,
              githubRepositoryId,
              restored: row !== undefined,
            },
            correlationId: null,
          });
          return {
            planId: plan.id,
            discover: { planRepositoryId, requestId: asked },
          };
        });
      if (discover !== null)
        await discovery.request({ schemaVersion: 1, ...scope, ...discover });
      return viewOf(scope, planId);
    },

    async removeRepository(context, params) {
      const scope = await availableScope(context, params.workspaceId);
      const plan = await livePlan(scope, params.planId);
      await database.transaction().execute(async (trx) => {
        const row = await lockLivePlanRepository(trx, scope, {
          planId: plan.id,
          planRepositoryId: params.repositoryId,
        });
        if (row === undefined) throw recordNotFound('repository');
        // A removed repository never gains a pull request.
        if (await hasLiveCloudAttempt(trx, scope, row.id))
          throw new ConflictError(
            'This repository is being set up. Remove it once its run has ended.',
          );
        await softDeletePlanRepository(trx, scope, {
          planRepositoryId: row.id,
          deletion: buildSoftDelete({ deletedBy: context.userId, now: now() }),
        });
        await audits.append(trx, {
          orgId: scope.orgId,
          attribution: context.attribution,
          action: REPOSITORY_REMOVED,
          resourceType: REPOSITORY_RESOURCE,
          resourceId: row.id,
          metadata: { workspaceId: scope.workspaceId, planId: plan.id },
          correlationId: null,
        });
      });
      return viewOf(scope, plan.id);
    },

    async scanRepository(context, params) {
      const scope = await availableScope(context, params.workspaceId);
      const plan = await livePlan(scope, params.planId);
      if (plan.connection_status === 'paused') throw new ConflictError(PAUSED);
      const asked = await database.transaction().execute(async (trx) => {
        const row = await lockLivePlanRepository(trx, scope, {
          planId: plan.id,
          planRepositoryId: params.repositoryId,
        });
        if (row === undefined) throw recordNotFound('repository');
        // From any status: a discovery still running gives way. Its run id
        // is cleared and a new ask written, so no older run begins, writes
        // or ends it.
        return resend(trx, scope, row.id, context.userId);
      });
      await discovery.request({ schemaVersion: 1, ...scope, ...asked });
      return viewOf(scope, plan.id);
    },

    async changeService(context, params, change) {
      const scope = await availableScope(context, params.workspaceId);
      const plan = await livePlan(scope, params.planId);
      await database.transaction().execute(async (trx) => {
        const service = await lockService(trx, scope, {
          planId: plan.id,
          serviceId: params.serviceId,
        });
        if (service === undefined) throw recordNotFound('service');
        const sourceId = change.journeySourceId;
        if (sourceId !== undefined && sourceId !== null) {
          if (service.kind === 'cli')
            throw new ValidationError(
              'A command-line tool sends through no journey source. Leave its source empty.',
            );
          const wanted = SOURCE_KIND_OF_SERVICE[service.kind];
          const source = (await listLiveSources(trx, scope)).find(
            (one) => one.id === sourceId,
          );
          if (source === undefined) throw recordNotFound('journey source');
          if (source.kind !== wanted)
            throw new ValidationError(
              `Choose a ${wanted === 'node' ? 'server' : wanted} journey source for this service.`,
            );
        }
        await updateService(trx, scope, {
          serviceId: service.id,
          set: {
            ...(change.selected === undefined
              ? {}
              : { selected: change.selected }),
            ...(change.serviceName === undefined
              ? {}
              : { service_name: change.serviceName }),
            // Hosts the Admin sets are theirs: a rediscovery keeps them.
            ...(change.hosts === undefined
              ? {}
              : {
                  hosts: [...new Set(change.hosts)],
                  hosts_from: change.hosts.length === 0 ? null : 'admin',
                }),
            ...(sourceId === undefined ? {} : { journey_source_id: sourceId }),
            updated_at: now(),
          },
        });
        await audits.append(trx, {
          orgId: scope.orgId,
          attribution: context.attribution,
          action: SERVICE_CHANGED,
          resourceType: SERVICE_RESOURCE,
          resourceId: service.id,
          metadata: {
            workspaceId: scope.workspaceId,
            planId: plan.id,
            changed: Object.keys(change).sort().join(','),
          },
          correlationId: null,
        });
      });
      return viewOf(scope, plan.id);
    },

    async startAttempts(context, workspaceId, request) {
      const scope = await availableScope(context, workspaceId);
      const connection = await liveConnection(scope);
      if (connection.status === 'paused') throw new ConflictError(PAUSED);
      const plan = await findPlanOfConnection(database, scope, connection.id);
      if (plan === undefined) throw recordNotFound('setup plan');
      const ids = request.planRepositoryIds;
      // Refresh tracked open pull requests on every start so a recent merge
      // can refuse either mode. Tracking failures are best-effort.
      if (connection.status === 'connected')
        await pullRequests.refreshOpen(scope, {
          installationId: connection.external_id,
          planId: plan.id,
          planRepositoryIds: ids,
        });
      if (request.mode === 'local') {
        // Local starts work with read-only installations and skip the write
        // probe, organization lock, and daily Cloud cap.
        const at = now();
        await database.transaction().execute(async (trx) => {
          const repositories = await lockForStart(trx, scope, plan.id, ids);
          await makeRoom(trx, scope, context, repositories, at);
          const attempts = await newAttemptsOf(
            trx,
            scope,
            plan.id,
            repositories,
          );
          const inserted = await insertLocalAttempts(trx, scope, {
            attempts,
            createdBy: context.userId,
            now: at,
          });
          await auditStarts(trx, scope, context, plan.id, inserted, 'local');
        });
        return viewOf(scope, plan.id);
      }
      // Probe write access before opening the Cloud transaction.
      await requireCloudAccess(connection.external_id);
      const at = now();
      await database.transaction().execute(async (trx) => {
        await lockOrganizationStarts(trx, scope.orgId);
        const repositories = await lockForStart(trx, scope, plan.id, ids);
        const today = await countCloudAttemptsSince(
          trx,
          scope.orgId,
          startOfUtcDay(at),
        );
        const left = Math.max(0, starts.caps.attemptsPerDay - today);
        if (repositories.length > left)
          throw new SdkSetupDailyLimitError({
            asked: repositories.length,
            left,
            perDay: starts.caps.attemptsPerDay,
          });
        await makeRoom(trx, scope, context, repositories, at);
        const attempts = await newAttemptsOf(trx, scope, plan.id, repositories);
        const inserted = await insertCloudAttempts(trx, scope, {
          attempts: attempts.map((attempt) => ({
            ...attempt,
            model: SDK_SETUP_MODEL,
            timeBudgetSeconds: SDK_SETUP_TIME_BUDGET_SECONDS,
          })),
          createdBy: context.userId,
          now: at,
        });
        await auditStarts(trx, scope, context, plan.id, inserted, 'cloud');
      });
      await starts.events.workAvailable();
      return viewOf(scope, plan.id);
    },
  };
}
