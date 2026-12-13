import {
  SDK_SETUP_LOCAL_REPORT_PATH,
  type SdkSetupLocalPlan,
  type SdkSetupLocalReportRequest,
  type SdkSetupLocalReportResponse,
  sdkSetupPlanSnapshotSchema,
  sdkSetupReportSchema,
} from '@agentrail/contracts';
import type { DatabaseRuntime, SdkSetupAttemptStatus } from '@agentrail/db';
import { z } from 'zod';

import {
  accessContextService,
  type AccessContextService,
  type OrganizationAdminContext,
} from '../../access/access-context-service.js';
import { auditWriter, type AuditWriter } from '../../audit/audit-writer.js';
import { buildStatusChange } from '../../domain/lifecycle-fields.js';
import {
  ConfigurationError,
  ConflictError,
  InvariantViolationError,
  recordNotFound,
  TerminalThirdPartyError,
  ValidationError,
} from '../../errors/index.js';
import type { GithubRepository } from '../../ports/integration-vendor.js';
import {
  findAttemptOfRepository,
  findQueuedLocalAttempt,
  findWorkspaceHashKey,
  recordLocalReport,
  type ReportedPullRequest,
} from './attempt-repository.js';
import { sdkSetupAvailable, type SdkSetupSwitch } from './availability.js';
import {
  buildInstructions,
  INSTRUCTION_PACK_VERSION,
} from './domain/instructions.js';
import {
  SdkSetupGithubRefusedError,
  SdkSetupUnavailableError,
} from './errors.js';
import { attemptViewOf } from './plan-view.js';
import {
  findLivePlanRepository,
  findPlanWithConnection,
  listLivePlanRepositoriesNamed,
  type Scope,
} from './repository.js';
import { findJsonSecrets, findSetupSecrets } from './secret-scan.js';
import { atGithub, type SdkSetupGithubAccess } from './service.js';

/**
 * The Local Runner's two reads and writes: `agentrail setup apply` reads one repository's queued local attempt
 * with its frozen plan, and reports how the developer's run went. The
 * attempt is made by a local start on the setup page (`startAttempts` with
 * `mode: 'local'`); neither call here starts one. Both act for an Admin, in
 * the workspace they name, and only where setup is available.
 */

/** A plan repository by its own id, or by `owner/name` as `--repo` names it. */
export type LocalRepositoryRef =
  { readonly id: string } | { readonly fullName: string };

export interface LocalPlanParams {
  readonly workspaceId: string;
  readonly planId: string;
  readonly repository: LocalRepositoryRef;
}

export interface LocalReportParams {
  readonly workspaceId: string;
  readonly planId: string;
  readonly repositoryId: string;
  readonly attemptId: string;
}

export interface SdkSetupLocalRuns {
  /**
   * Whether setup is on for the organization: the MCP server lists the
   * `sdk` tools only where it is.
   */
  availableTo(orgId: string): boolean;
  /** The repository's queued local attempt, frozen snapshot and rendered instructions. */
  localPlan(
    context: OrganizationAdminContext,
    params: LocalPlanParams,
  ): Promise<SdkSetupLocalPlan>;
  /**
   * Ends the queued local attempt `reported`, with the report and the pull
   * request it names, checked on GitHub. A report holding a secret is
   * refused, since no column may hold one.
   */
  reportLocalRun(
    context: OrganizationAdminContext,
    params: LocalReportParams,
    request: SdkSetupLocalReportRequest,
  ): Promise<SdkSetupLocalReportResponse>;
}

const LOCAL_RUN_REPORTED = 'sdk_setup.local_run_reported';
const ATTEMPT_RESOURCE = 'sdk_setup_attempt';

/** `/<owner>/<name>/pull/<number>`, with nothing after but an optional `/`. */
const PULL_REQUEST_PATH = /^\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]{0,9})\/?$/;
/** `sdk_setup_attempts.pr_number` is an integer. */
const PULL_REQUEST_NUMBER_MAX = 2_147_483_647;

/**
 * The number of the pull request `url` links to, when it is a pull request
 * page of `repository` at the origin GitHub serves it from (scheme and host),
 * with no user name or password in it; null for anything else. Owner and
 * name compare without case, as GitHub's own links do.
 */
export function pullRequestNumberIn(
  url: string,
  repository: Pick<GithubRepository, 'owner' | 'name' | 'htmlUrl'>,
): number | null {
  const link = new URL(url);
  const page = new URL(repository.htmlUrl);
  if (link.username !== '' || link.password !== '') return null;
  if (link.origin.toLowerCase() !== page.origin.toLowerCase()) return null;
  const match = PULL_REQUEST_PATH.exec(link.pathname);
  if (match === null) return null;
  const [, owner = '', name = '', digits = ''] = match;
  const named = `${owner}/${name}`.toLowerCase();
  if (named !== `${repository.owner}/${repository.name}`.toLowerCase())
    return null;
  const number = Number(digits);
  return number <= PULL_REQUEST_NUMBER_MAX ? number : null;
}

/** What a found secret's refusal says: its kinds, never its value. */
const SECRET_NAMES = {
  found_secret: 'a value shaped like a secret',
  run_token: "an Agentrail run token's prefix",
  secret_marker: "Agentrail's masked-secret marker",
  source_secret: "a journey source's secret (ajs_)",
  hash_key: "the workspace's hash key",
} as const;

export function createSdkSetupLocalRuns(input: {
  readonly database: DatabaseRuntime['db'];
  readonly setup: SdkSetupSwitch | undefined;
  /** The API's public origin, required when SDK setup is enabled. */
  readonly collectorOrigin: string | undefined;
  /** Absent where the GitHub App is not configured; the switch on needs it. */
  readonly github: SdkSetupGithubAccess | undefined;
  readonly accessContext?: AccessContextService;
  readonly audits?: AuditWriter;
  readonly now?: () => Date;
}): SdkSetupLocalRuns {
  const {
    database,
    setup,
    collectorOrigin,
    accessContext = accessContextService,
    audits = auditWriter,
    now = () => new Date(),
  } = input;

  async function availableScope(
    context: OrganizationAdminContext,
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

  /**
   * A plan of the workspace whose connection is still live; any other is no
   * plan at all, as on the page (database design §7).
   */
  async function livePlan(scope: Scope, planId: string) {
    const plan = await findPlanWithConnection(database, scope, planId);
    if (plan === undefined || plan.connection_status === 'disconnected')
      throw recordNotFound('setup plan');
    return plan;
  }

  async function liveRepository(
    scope: Scope,
    planId: string,
    ref: LocalRepositoryRef,
  ) {
    if ('id' in ref) {
      const repository = await findLivePlanRepository(database, scope, {
        planId,
        planRepositoryId: ref.id,
      });
      if (repository === undefined) throw recordNotFound('repository');
      return repository;
    }
    const named = await listLivePlanRepositoriesNamed(database, scope, {
      planId,
      fullName: ref.fullName,
    });
    const [repository] = named;
    // The client's own text is never repeated back: they have it, and the
    // message is logged.
    if (repository === undefined) throw recordNotFound('repository');
    if (named.length > 1)
      throw new ConflictError(
        'Two repositories of this setup plan share that name, because one was renamed on GitHub. Scan them again on the setup page, then run this again.',
      );
    return repository;
  }

  /** The pull request a link names, read on GitHub with a contents-read token. */
  async function pullRequestAt(
    installationId: string,
    githubRepositoryId: string,
    url: string,
  ): Promise<ReportedPullRequest> {
    if (input.github === undefined)
      throw new InvariantViolationError(
        'SDK setup is available without the GitHub App',
      );
    const repositoryId = Number(githubRepositoryId);
    if (!Number.isSafeInteger(repositoryId))
      throw new InvariantViolationError(
        'A plan repository holds a GitHub id past a safe integer',
      );
    const { setup: github } = input.github;
    const opening = await atGithub(() =>
      github.openForReading({ installationId, repositoryId }),
    );
    if (opening.kind === 'refused') {
      switch (opening.reason) {
        case 'repository_gone':
          throw new ConflictError(
            "Agentrail's GitHub app can no longer see this repository, so it cannot check the pull request. Give the app access to it on GitHub, or report without the link.",
          );
        case 'installation_gone':
          throw new ConflictError(
            "Agentrail's app was removed from this GitHub account. Connect GitHub again in Integrations, or report without the link.",
          );
        case 'installation_paused':
          throw new ConflictError(
            "Agentrail's app is suspended on this GitHub account. Unsuspend it on GitHub, or report without the link.",
          );
        case 'permissions_missing':
          throw new ConflictError(
            "Agentrail's GitHub app may not read this repository. Approve its permissions on GitHub, or report without the link.",
          );
        case 'other':
          throw new TerminalThirdPartyError(
            "GitHub refused to let Agentrail read this repository. Check the GitHub organization's access policies, or report without the link.",
            {
              cause: new SdkSetupGithubRefusedError(
                `Opening a repository to check a reported pull request failed: ${opening.message}`,
              ),
            },
          );
      }
    }
    // The repository's name now, from GitHub: a rename since the plan was
    // made does not refuse a good link.
    const { repository, api } = opening;
    const fullName = `${repository.owner}/${repository.name}`;
    const number = pullRequestNumberIn(url, repository);
    if (number === null)
      throw new ValidationError(
        `That link is not a pull request of ${fullName}. Give the link of the pull request you opened in it, or report without one.`,
      );
    const found = await atGithub(() => api.readPullRequest(number));
    if (found === null)
      throw new ValidationError(
        `${fullName} has no pull request #${String(number)}. Check the link, or report without one.`,
      );
    return {
      number: found.number,
      url: found.url,
      state: found.state,
      stateAt: new Date(found.updatedAt),
    };
  }

  return {
    availableTo: (orgId) => sdkSetupAvailable(setup, orgId),

    async localPlan(context, params) {
      const scope = await availableScope(context, params.workspaceId);
      await livePlan(scope, params.planId);
      const repository = await liveRepository(
        scope,
        params.planId,
        params.repository,
      );
      const attempt = await findQueuedLocalAttempt(
        database,
        scope,
        repository.id,
      );
      if (attempt === undefined)
        throw new ConflictError(
          `No local run of ${repository.full_name} is waiting. Choose Run locally for it on Agentrail's setup page, then run this again.`,
        );
      if (collectorOrigin === undefined)
        throw new ConfigurationError('SDK setup requires API_PUBLIC_URL');
      // Written by the start from this schema; a row it refuses is ours to fix.
      const snapshot = sdkSetupPlanSnapshotSchema.parse(attempt.plan_snapshot);
      return {
        attemptId: attempt.id,
        attemptNumber: attempt.attempt_number,
        snapshot,
        instructionPackVersion: INSTRUCTION_PACK_VERSION,
        instructions: buildInstructions({
          mode: 'local',
          snapshot,
          collectorOrigin,
          reportPath: SDK_SETUP_LOCAL_REPORT_PATH,
        }),
        reportPath: SDK_SETUP_LOCAL_REPORT_PATH,
      };
    },

    async reportLocalRun(context, params, request) {
      const scope = await availableScope(context, params.workspaceId);
      const plan = await livePlan(scope, params.planId);
      const repository = await liveRepository(scope, params.planId, {
        id: params.repositoryId,
      });
      // Scan raw and decoded JSON before schema validation drops unknown keys.
      const known = { hashKey: await findWorkspaceHashKey(database, scope) };
      const secrets = new Set(await findJsonSecrets(request.report, known));
      if (request.pullRequestUrl !== undefined)
        for (const kind of await findSetupSecrets(
          request.pullRequestUrl,
          known,
        ))
          secrets.add(kind);
      if (secrets.size > 0)
        throw new ValidationError(
          `The report holds ${[...secrets].map((kind) => SECRET_NAMES[kind]).join(', ')}. Agentrail keeps no secret: take it out of the report and send it again.`,
        );
      const report = parsedReport(request.report);
      const attempt = await findAttemptOfRepository(database, scope, {
        planRepositoryId: repository.id,
        attemptId: params.attemptId,
      });
      if (attempt?.mode !== 'local') throw recordNotFound('local run');
      refuseEnded(attempt.status, repository.full_name);
      // A paused connection reads nothing from GitHub, so a link cannot be checked.
      if (
        request.pullRequestUrl !== undefined &&
        plan.connection_status === 'paused'
      )
        throw new ConflictError(
          'The GitHub connection is paused, so Agentrail cannot check the pull request. Resume it in Integrations, or report without the link.',
        );
      // GitHub is read with no transaction open.
      const pullRequest =
        request.pullRequestUrl === undefined
          ? null
          : await pullRequestAt(
              plan.installation_id,
              repository.github_repository_id,
              request.pullRequestUrl,
            );
      const at = now();
      const recorded = await database.transaction().execute(async (trx) => {
        const row = await recordLocalReport(trx, scope, {
          planRepositoryId: repository.id,
          attemptId: attempt.id,
          change: buildStatusChange({
            status: 'reported',
            changedBy: context.userId,
            now: at,
          }),
          report,
          pullRequest,
        });
        if (row === undefined) return undefined;
        await audits.append(trx, {
          orgId: scope.orgId,
          attribution: context.attribution,
          action: LOCAL_RUN_REPORTED,
          resourceType: ATTEMPT_RESOURCE,
          resourceId: row.id,
          metadata: {
            workspaceId: scope.workspaceId,
            planId: plan.id,
            planRepositoryId: repository.id,
            attemptNumber: row.attempt_number,
            pullRequestNumber: pullRequest?.number ?? null,
          },
          correlationId: null,
        });
        return row;
      });
      if (recorded === undefined) {
        // Another report or a new start ended it while GitHub was read.
        const current = await findAttemptOfRepository(database, scope, {
          planRepositoryId: repository.id,
          attemptId: attempt.id,
        });
        if (current === undefined)
          throw new InvariantViolationError(
            'A local setup attempt disappeared while its report was recorded',
          );
        refuseEnded(current.status, repository.full_name);
        throw new InvariantViolationError(
          'A queued local attempt was not recorded and is still queued',
        );
      }
      return { attempt: attemptViewOf(recorded) };
    },
  };
}

/** The report's text as `sdkSetupReportSchema` reads it, or a refusal that says why. */
function parsedReport(text: string) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (failure: unknown) {
    if (failure instanceof SyntaxError)
      throw new ValidationError(
        'The report is not JSON. Send the report as its JSON text.',
        { cause: failure },
      );
    throw failure;
  }
  const parsed = sdkSetupReportSchema.safeParse(json);
  if (!parsed.success) {
    // Each problem on its own line, naming the field, as `bodyOf` refuses a write.
    const problems = z.prettifyError(parsed.error);
    throw new ValidationError(problems);
  }
  return parsed.data;
}

/** Refuses a report on a local attempt that already ended, saying how. */
function refuseEnded(status: SdkSetupAttemptStatus, fullName: string): void {
  if (status === 'superseded')
    throw new ConflictError(
      `This run of ${fullName} was replaced by a newer start. Run agentrail setup apply again to read the new plan.`,
    );
  if (status === 'reported')
    throw new ConflictError(
      `This run of ${fullName} was reported already. Start it again on the setup page to report another run.`,
    );
}
