import type { DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import type {
  GithubPullRequestInstallation,
  GithubPullRequests,
} from '../../ports/integration-vendor.js';
import type { PrCheckWeb } from '../../ports/pr-check-web.js';
import type { SnapshotReader } from '../brand-vaults/index.js';
import { findLiveWorkspaceConnection } from '../integrations/repository.js';
import type { RecordStorage } from '../simulation-judging/record-loading.js';
import type { SimulationTestsService } from '../simulation-tests/index.js';
import { findPrCheck } from './repository.js';

/**
 * What PR checks' steps share. Each step is one Inngest step: it reads the check, does its
 * part, and answers a small JSON outcome.
 */
export interface PrCheckDependencies {
  readonly wakeRunner?: (() => Promise<void>) | undefined;
  readonly database: DatabaseRuntime['db'];
  readonly github: GithubPullRequests;
  readonly web: PrCheckWeb;
  readonly snapshots: SnapshotReader;
  /** Where recent runs' records are read from, to see what each used. */
  readonly records: RecordStorage;
  readonly tests: SimulationTestsService;
  /** The web app's origin: a check run's details link is its page there. */
  readonly webAppUrl: string;
  readonly now?: () => Date;
}

export interface PrCheckContext extends PrCheckDependencies {
  readonly now: () => Date;
}

/** The check a step works on, from its row and the workspace's installation. */
export interface PrCheckTarget {
  readonly orgId: string;
  readonly workspaceId: string;
  /** The GitHub installation: the connection's `external_id`. */
  readonly installationId: string;
  readonly owner: string;
  readonly repo: string;
  /** `owner/name`. */
  readonly repository: string;
  readonly repositoryId: number;
  readonly prNumber: number;
  readonly headSha: string;
  readonly baseRef: string;
  readonly baseSha: string;
  readonly checkId: string;
  readonly githubCheckRunId: number | null;
}

export const scopeOf = (target: {
  readonly orgId: string;
  readonly workspaceId: string;
}) => ({ orgId: target.orgId, workspaceId: target.workspaceId });

export const checkScopeOf = (target: PrCheckTarget) => ({
  ...scopeOf(target),
  checkId: target.checkId,
});

export const repositoryRefOf = (target: PrCheckTarget) => ({
  owner: target.owner,
  repo: target.repo,
});

export const pullRequestRefOf = (target: PrCheckTarget) => ({
  ...repositoryRefOf(target),
  number: target.prNumber,
});

export function openGithub(
  context: PrCheckContext,
  target: PrCheckTarget,
): Promise<GithubPullRequestInstallation> {
  return context.github.openInstallation(target.installationId);
}

/** The check's page in Agentrail: the check run's details link. */
export function checkUrlOf(context: PrCheckContext, checkId: string): string {
  return new URL(`/pr-checks/${checkId}`, context.webAppUrl).toString();
}

/** The drafted check file's page for a repository. */
export function draftUrlOf(
  context: PrCheckContext,
  repository: string,
): string {
  const url = new URL('/pr-checks/check-file', context.webAppUrl);
  url.searchParams.set('repository', repository);
  return url.toString();
}

/** A run's page in Agentrail, linked from the PR. */
export function runUrlOf(context: PrCheckContext, runId: string): string {
  return new URL(`/executions/${runId}`, context.webAppUrl).toString();
}

/** The job's check row is not there: a check is never deleted. */
export class PrCheckMissingError extends Error {
  override readonly name = 'PrCheckMissingError';
}

/** The check's row, which must exist while a step runs on it. */
export async function readCheck(
  context: PrCheckContext,
  scope: { readonly orgId: string; readonly workspaceId: string },
  checkId: string,
) {
  const row = await findPrCheck(context.database, { ...scope, checkId });
  if (row === undefined)
    throw new PrCheckMissingError(
      'Running the PR check failed: the check is gone from its workspace',
    );
  return row;
}

/**
 * The check as a target, with the workspace's GitHub installation now; null
 * when the workspace no longer holds one (the app was removed), so nothing
 * can be written to GitHub for it.
 */
export async function targetOf(
  context: PrCheckContext,
  scope: { readonly orgId: string; readonly workspaceId: string },
  checkId: string,
): Promise<PrCheckTarget | null> {
  const [row, connection] = await Promise.all([
    readCheck(context, scope, checkId),
    findLiveWorkspaceConnection(context.database, {
      ...scope,
      provider: 'github',
    }),
  ]);
  if (connection === undefined) return null;
  const [owner, repo, ...more] = row.repository.split('/');
  if (owner === undefined || repo === undefined || more.length > 0)
    throw new InvariantViolationError(
      `PR check ${checkId} names a repository that is not owner/name`,
    );
  return {
    ...scope,
    installationId: connection.external_id,
    owner,
    repo,
    repository: row.repository,
    repositoryId: Number(row.repository_id),
    prNumber: row.pr_number,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    baseSha: row.base_sha,
    checkId,
    githubCheckRunId:
      row.github_check_run_id === null ? null : Number(row.github_check_run_id),
  };
}
