import type { DatabaseRuntime } from '@agentrail/db';

import {
  GithubRateLimitedError,
  type GithubSdkSetup,
  IntegrationReadRejectedError,
  IntegrationReadUnavailableError,
} from '../../ports/integration-vendor.js';
import { mapInBatches } from '../../domain/in-batches.js';
import {
  applyPullRequestState,
  claimOpenPullRequestChecks,
  isTrackedPullRequest,
  listOpenPullRequests,
  renameRepository,
} from './publish-repository.js';

/** Repositories whose pull requests are read at once. */
const REPOSITORIES_AT_ONCE = 4;
import type { Scope } from './repository.js';

/**
 * Where each tracked pull request stands: GitHub's notices, and a read of each one shown as open when
 * the page loads and at every start, since GitHub never sends a notice
 * again once it is missed. Both match a pull request by GitHub's repository
 * id and its number in the workspace, never by branch or address, and apply
 * a state only over an older one. Neither asks whether setup is available:
 * pull requests that exist stay true after a rollback.
 */

/** GitHub's notice of one pull request, as `github/pr.state` carries it. */
export interface PullRequestNotice {
  readonly orgId: string;
  readonly workspaceId: string;
  readonly repository: { readonly id: number; readonly fullName: string };
  readonly pullRequest: {
    readonly number: number;
    readonly url: string;
    readonly state: 'open' | 'closed' | 'merged';
    readonly updatedAt: string;
  };
}

/** GitHub would not let Agentrail read a repository's pull requests. */
export class SdkSetupPullRequestReadError extends Error {
  override readonly name = 'SdkSetupPullRequestReadError';
}

/** A pull request read that did not answer: the stored state stands. */
export interface TrackingProblem {
  readonly error: Error;
  readonly githubRepositoryId: string;
}

export interface SdkSetupPullRequestTracking {
  /** Applies a notice; answers how many attempts it changed (0 for one it does not track). */
  applyNotice(notice: PullRequestNotice): Promise<number>;
  /**
   * Reads from GitHub each pull request the plan shows as open: each live
   * repository's latest attempt's for the page, at most once a minute each,
   * or, never throttled, every attempt's of the repositories a start names.
   * Best-effort: one GitHub cannot read now keeps the state its notices
   * left, and is noted.
   */
  refreshOpen(
    scope: Scope,
    input: {
      readonly installationId: string;
      readonly planId: string;
      readonly planRepositoryIds?: readonly string[];
    },
  ): Promise<void>;
}

export function createSdkSetupPullRequestTracking(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Absent where the GitHub App is not configured: nothing is read, notices still apply. */
  readonly github: GithubSdkSetup | undefined;
  readonly report: (problem: TrackingProblem) => void;
  readonly now?: () => Date;
}): SdkSetupPullRequestTracking {
  const { database } = deps;
  const now = deps.now ?? (() => new Date());

  async function apply(
    scope: Scope,
    input: {
      readonly githubRepositoryId: string;
      readonly fullName: string;
      readonly number: number;
      readonly url: string;
      readonly state: 'open' | 'closed' | 'merged';
      readonly updatedAt: string;
    },
  ): Promise<number> {
    const at = now();
    const applied = await applyPullRequestState(database, scope, {
      githubRepositoryId: input.githubRepositoryId,
      number: input.number,
      url: input.url,
      state: input.state,
      updatedAt: new Date(input.updatedAt),
      now: at,
    });
    // A pull request Agentrail does not track changes nothing;
    // one it tracks takes the repository's name, which writes only a new one.
    if (
      applied > 0 ||
      (await isTrackedPullRequest(database, scope, {
        githubRepositoryId: input.githubRepositoryId,
        number: input.number,
      }))
    )
      await renameRepository(database, scope, {
        githubRepositoryId: input.githubRepositoryId,
        fullName: input.fullName,
        now: at,
      });
    return applied;
  }

  /** Reads one repository's pull requests from GitHub and applies each; best-effort. */
  async function readRepository(
    scope: Scope,
    installationId: string,
    githubRepositoryId: string,
    numbers: readonly number[],
  ): Promise<void> {
    const { github } = deps;
    if (github === undefined) return;
    try {
      const opening = await github.openForReading({
        installationId,
        repositoryId: Number(githubRepositoryId),
      });
      // The repository is gone or refused: its notices are all there is.
      if (opening.kind === 'refused') {
        deps.report({
          error: new SdkSetupPullRequestReadError(
            `Minting a token to read SDK setup pull requests was refused (${opening.reason}): ${opening.message}`,
          ),
          githubRepositoryId,
        });
        return;
      }
      const fullName = `${opening.repository.owner}/${opening.repository.name}`;
      // One pull request after another on the repository's one token.
      /* eslint-disable no-await-in-loop */
      for (const number of numbers) {
        const read = await opening.api.readPullRequest(number);
        if (read !== null)
          await apply(scope, {
            githubRepositoryId,
            fullName,
            number: read.number,
            url: read.url,
            state: read.state,
            updatedAt: read.updatedAt,
          });
      }
      /* eslint-enable no-await-in-loop */
    } catch (error: unknown) {
      // Best-effort: the page shows what the notices left, and the
      // publish reads the repository's open pull requests again before it
      // writes. A rate limit is waited out by the next read, not here.
      if (
        !(error instanceof IntegrationReadUnavailableError) &&
        !(error instanceof IntegrationReadRejectedError) &&
        !(error instanceof GithubRateLimitedError)
      )
        throw error;
      deps.report({ error, githubRepositoryId });
    }
  }

  return {
    applyNotice(notice) {
      return apply(
        { orgId: notice.orgId, workspaceId: notice.workspaceId },
        {
          githubRepositoryId: String(notice.repository.id),
          fullName: notice.repository.fullName,
          ...notice.pullRequest,
        },
      );
    },

    async refreshOpen(scope, input) {
      if (deps.github === undefined) return;
      // The page's read is claimed, at most once a minute per pull request
      // across every API task; a start's is not, since it must refuse a pull
      // request merged a moment ago.
      const open =
        input.planRepositoryIds === undefined
          ? await claimOpenPullRequestChecks(database, scope, {
              planId: input.planId,
            })
          : await listOpenPullRequests(database, scope, {
              planId: input.planId,
              planRepositoryIds: input.planRepositoryIds,
            });
      const byRepository = new Map<string, number[]>();
      for (const row of open)
        if (row.pr_number !== null)
          byRepository.set(row.github_repository_id, [
            ...(byRepository.get(row.github_repository_id) ?? []),
            row.pr_number,
          ]);
      // Four repositories at a time: each is a token and a read per pull request.
      await mapInBatches(
        [...byRepository],
        REPOSITORIES_AT_ONCE,
        ([id, numbers]) =>
          readRepository(scope, input.installationId, id, numbers),
      );
    },
  };
}
