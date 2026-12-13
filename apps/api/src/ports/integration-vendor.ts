import type { IntegrationProvider } from '@agentrail/db';
import { NonRetriableError, RetryAfterError } from 'inngest';

/**
 * One vendor an organization can connect: Slack, Linear or GitHub. Each adapter implements this
 * port; the service never knows which vendor it is talking to.
 *
 * Retries belong to the caller, so an adapter never retries. Every failure is
 * one of the errors below, named for the operation that failed and carrying
 * the vendor as `provider`; a refusal the vendor gave about this request is
 * an outcome, not an error. No error carries a token, a code or a state.
 */

/** What the vendor put on the callback address, as the web read it. */
export interface VendorCallback {
  readonly code?: string;
  readonly installationId?: string;
  readonly setupAction?: 'install' | 'request' | 'update';
  readonly redirectUri: string;
}

/** What is stored for a connection; GitHub's is empty. */
export interface VendorCredentials {
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly accessTokenExpiresAt?: Date;
}

export type VendorConnectOutcome =
  | {
      readonly kind: 'connected';
      readonly externalId: string;
      readonly externalName: string;
      /** GitHub only: the installation was already suspended. */
      readonly paused: boolean;
      readonly credentials: VendorCredentials;
    }
  /** A non-owner's GitHub install became a request for an owner. */
  | { readonly kind: 'awaiting_owner_approval' }
  /** The vendor refused the code: used, expired, or not ours. */
  | { readonly kind: 'code_refused' }
  /** GitHub does not list the installation for this person. */
  | { readonly kind: 'installation_not_accessible' };

export interface StoredVendorConnection {
  readonly externalId: string;
  readonly credentials: VendorCredentials;
}

export interface RawWebhook {
  readonly body: Buffer;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly now: Date;
}

/**
 * A signed notice that something changed for one vendor account. It is only
 * a prompt to look: what the notice says is never applied as it is, because
 * notices arrive late, twice and out of order. The account's state is asked
 * of the vendor (`checkAccess`) and that answer is applied.
 */
export type VerifiedWebhook =
  | { readonly kind: 'invalid' }
  | { readonly kind: 'url_verification'; readonly challenge: string }
  | { readonly kind: 'ignored' }
  | GithubHostingWebhook
  | {
      readonly kind: 'notice';
      readonly deliveryId: string;
      readonly externalId: string;
    }
  /**
   * GitHub only: a release was published in a repository of the installation
   * `externalId`. A prompt to refresh the Brand Vault's GitHub sources; the
   * release itself is read back through `GithubSourceReader`.
   */
  | {
      readonly kind: 'release';
      readonly deliveryId: string;
      readonly externalId: string;
    }
  /**
   * GitHub only: a pull request into the repository's default branch that
   * is not a draft and not from a fork, in a repository of the
   * installation `externalId`, was opened, reopened, pushed to or marked
   * ready for review. `action` decides whether its check tests or is a push
   * check.
   */
  | {
      readonly kind: 'pull_request';
      readonly deliveryId: string;
      readonly externalId: string;
      readonly action: GithubPullRequestAction;
      readonly repository: GithubWebhookRepository;
      readonly pullRequest: GithubWebhookPullRequest & {
        readonly title: string;
      };
      /** SDK setup's reading of a `reopened` delivery (see `pull_request_state`). */
      readonly prState?: GithubPullRequestState;
    }
  /**
   * GitHub only: a pull request into the default branch, not from a fork,
   * was closed or merged: its open check ends and its test's queued runs are
   * cancelled.
   */
  | {
      readonly kind: 'pull_request_closed';
      readonly deliveryId: string;
      readonly externalId: string;
      readonly repository: GithubWebhookRepository;
      readonly pullRequest: GithubWebhookPullRequest;
      /** SDK setup's reading of the same delivery (see `pull_request_state`). */
      readonly prState?: GithubPullRequestState;
    }
  /**
   * GitHub only: a pull request was closed, merged or reopened, and PR checks
   * ignores the delivery: a fork, another base, a draft. Its state is read apart from
   * PR checks' rules, so SDK setup tracks its pull requests whatever PR
   * checks makes of them. Only `closed` and `reopened` carry a state, here
   * or as `prState` on the two variants above; other actions change none.
   */
  | {
      readonly kind: 'pull_request_state';
      readonly deliveryId: string;
      readonly externalId: string;
      readonly prState: GithubPullRequestState;
    }
  /**
   * GitHub only: someone pressed Re-run on a check run the Agentrail app
   * created. The check run event carries no PR title, so none is here:
   * `checkRunId`, the re-run check run, finds the check that has it.
   */
  | {
      readonly kind: 'check_rerun';
      readonly deliveryId: string;
      readonly externalId: string;
      readonly checkRunId: number;
      readonly repository: GithubWebhookRepository;
      readonly pullRequest: GithubWebhookPullRequest;
    }
  /**
   * GitHub only: a deployment status or a completed workflow run for the
   * commit `headSha`, either of which can make a PR or base build appear.
   */
  | {
      readonly kind: 'build_signal';
      readonly deliveryId: string;
      readonly externalId: string;
      readonly repositoryId: number;
      readonly headSha: string;
    };

export type GithubHostingWebhook = {
  readonly deliveryId: string;
  readonly externalId: string;
} & (
  | {
      readonly kind: 'push';
      readonly repositoryId: number;
      readonly ref: string;
      readonly after: string;
      readonly deleted: boolean;
      readonly forced: boolean;
    }
  | {
      readonly kind: 'branch_changed';
      readonly repositoryId: number;
      readonly pullRequestNumber: number;
      readonly headRef: string;
    }
  | {
      readonly kind: 'hosting_rerun';
      readonly repositoryId: number;
      readonly deploymentId: string;
      readonly checkRunId: number;
      readonly headSha: string;
    }
  | {
      readonly kind: 'repositories_removed';
      readonly repositoryIds: readonly number[];
    }
);

/** The repository a GitHub pull request event names. */
export interface GithubWebhookRepository {
  /** GitHub's repository id, stable across renames. */
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  /** `owner/name`. */
  readonly fullName: string;
  readonly defaultBranch: string;
}

export interface GithubWebhookPullRequest {
  readonly number: number;
  readonly headSha: string;
  readonly baseRef: string;
}

/**
 * Where a pull request stands on GitHub. A local closed set until the SDK
 * setup contracts carry it (`sdk_setup_pr_state`, database design §3).
 */
export type GithubPullRequestStatus = 'open' | 'closed' | 'merged';

/**
 * A pull request's state from a `pull_request` notice, as SDK setup tracks
 * it: by the repository's id and the pull request's number, never its branch.
 */
export interface GithubPullRequestState {
  readonly repository: {
    /** GitHub's repository id, stable across renames. */
    readonly id: number;
    /** `owner/name` now: a renamed repository's new name. */
    readonly fullName: string;
  };
  readonly number: number;
  /** The pull request's page, refreshed from each notice. */
  readonly url: string;
  readonly state: GithubPullRequestStatus;
  /** GitHub's `updated_at`: a notice older than the last one applied changes nothing. */
  readonly updatedAt: string;
}

/** What the vendor says of Agentrail's access to one account, now. */
export type VendorAccess =
  /** Working. `renewed` is a new token pair the check had to obtain. */
  | { readonly state: 'live'; readonly renewed?: VendorCredentials }
  /** GitHub only: the installation is suspended. */
  | { readonly state: 'paused' }
  /** The app was removed or its authorization revoked. */
  | { readonly state: 'gone' };

export interface IntegrationVendor {
  readonly provider: IntegrationProvider;
  /** The vendor page that asks the person to approve Agentrail's app. */
  connectLink(input: { state: string; redirectUri: string }): string;
  completeConnect(callback: VendorCallback): Promise<VendorConnectOutcome>;
  /** Removes Agentrail's app from the vendor account. */
  remove(
    connection: StoredVendorConnection,
  ): Promise<'removed' | 'already_gone'>;
  /** Whether Agentrail's access to the account still works, asked now. */
  checkAccess(connection: StoredVendorConnection): Promise<VendorAccess>;
  verifyWebhook(webhook: RawWebhook): VerifiedWebhook | VerifiedWebhook[];
}

/**
 * A workspace's private GitHub documents, read in the API with the
 * installation's own token. The
 * token is minted when an installation is opened and never leaves the
 * adapter, so nothing a caller keeps (an Inngest step's result) holds it.
 */
export interface GithubSourceReader {
  /** Mints a one-hour installation token for `installationId` (the connection's `external_id`). */
  openInstallation(installationId: string): Promise<GithubInstallationReader>;
}

/** The pull request actions that open a check. */
export const GITHUB_PULL_REQUEST_ACTIONS = [
  'opened',
  'reopened',
  'synchronize',
  'ready_for_review',
] as const;
export type GithubPullRequestAction =
  (typeof GITHUB_PULL_REQUEST_ACTIONS)[number];

export interface GithubInstallationReader {
  /** Every repository the installation was granted, all pages. */
  listRepositories(): Promise<GithubRepository[]>;
  /** One file's bytes as text, from the repository's default branch. */
  readFile(file: {
    owner: string;
    repo: string;
    path: string;
  }): Promise<GithubFileRead>;
  /** Every release of a repository, newest first, all pages. */
  listReleases(repository: {
    owner: string;
    repo: string;
  }): Promise<GithubRelease[]>;
}

export interface GithubRepository {
  /** GitHub's repository id, stable across renames. */
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly private: boolean;
  readonly defaultBranch: string;
  readonly htmlUrl: string;
  readonly archived: boolean;
  readonly fork: boolean;
  /** When something was last pushed; null for a repository with no commits. */
  readonly pushedAt: string | null;
  /**
   * GitHub's guess of its main language ("TypeScript"); null when it has
   * none, absent where an answer leaves the field out.
   */
  readonly language?: string | null;
}

export type GithubFileRead =
  | { readonly kind: 'read'; readonly text: string }
  /** GitHub answered 404: no such file, or no access to it. */
  | { readonly kind: 'not_found' };

export interface GithubRelease {
  readonly tagName: string;
  readonly name: string | null;
  readonly body: string | null;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly publishedAt: string | null;
  readonly htmlUrl: string;
}

/**
 * What a PR check reads and writes on GitHub, with the installation's own
 * token. As with
 * `GithubSourceReader`, the token is minted when an installation is opened
 * and never leaves the adapter.
 */
export interface GithubPullRequests {
  /** Mints a one-hour installation token for `installationId` (the connection's `external_id`). */
  openInstallation(
    installationId: string,
  ): Promise<GithubPullRequestInstallation>;
}

export interface GithubRepositoryRef {
  readonly owner: string;
  readonly repo: string;
}

export interface GithubPullRequestRef extends GithubRepositoryRef {
  readonly number: number;
}

/** The check run conclusions a PR check ends with. */
/** The PR checks use the first four; hosting's check run also ends `cancelled` or `action_required`. */
export type GithubCheckConclusion =
  | 'success'
  | 'failure'
  | 'neutral'
  | 'skipped'
  | 'cancelled'
  | 'action_required';

export interface GithubPullRequestInstallation {
  /**
   * Whether the installation grants Checks write: without it PR checks does
   * nothing, since no check run could be written. Read from the token's own mint
   * at no extra call, or from the installation when the mint's answer left
   * its permissions out.
   */
  grantsChecksWrite(): Promise<boolean>;
  /** One file's bytes as text, at the commit or branch `ref`. */
  readFileAt(
    file: GithubRepositoryRef & { path: string; ref: string },
  ): Promise<GithubFileRead>;
  /** Creates the "Agentrail" check run, in progress, and answers its id. */
  createCheckRun(
    input: GithubRepositoryRef & {
      headSha: string;
      detailsUrl: string;
      title: string;
      summary: string;
    },
  ): Promise<{ id: number }>;
  /**
   * The "Agentrail" check run this app made on the commit whose details link
   * is `detailsUrl` (each check's page has its own), or null when there is
   * none: how a create whose answer was lost is found again.
   */
  findCheckRun(
    input: GithubRepositoryRef & { headSha: string; detailsUrl: string },
  ): Promise<{ id: number } | null>;
  /**
   * Rewrites the check run's title and summary. With `conclusion`, the run
   * also completes with it.
   */
  updateCheckRun(
    input: GithubRepositoryRef & {
      checkRunId: number;
      conclusion?: GithubCheckConclusion;
      title: string;
      summary: string;
    },
  ): Promise<void>;
  /**
   * The PR as GitHub has it now: its head commit (a delayed or older event
   * names another one) and whether it is still open (a closed event can
   * arrive before the push's), design step 5.
   */
  readPullRequest(
    pr: GithubPullRequestRef,
  ): Promise<{ headSha: string; open: boolean }>;
  /** The repository's default branch: the drafted check file reads it. */
  defaultBranch(repository: GithubRepositoryRef): Promise<string>;
  /**
   * The merge base of the base branch and the head commit:
   * the commit the PR branched from, and how many commits the base branch
   * has moved on since.
   */
  mergeBase(
    input: GithubRepositoryRef & { baseRef: string; headSha: string },
  ): Promise<{ sha: string; behindBy: number }>;
  /**
   * Whether this app already left a review on the PR whose body holds
   * `marker`: one check's review, so a Re-run on the same commit posts its
   * own.
   */
  appReviewedWith(
    input: GithubPullRequestRef & { marker: string },
  ): Promise<boolean>;
  /** Every file the PR changes, with its patch when GitHub gives one. */
  pullRequestFiles(pr: GithubPullRequestRef): Promise<GithubPullRequestFile[]>;
  /**
   * One review on the head commit, `event: COMMENT`, holding a comment on
   * each given added line.
   */
  createReview(
    input: GithubPullRequestRef & {
      commitId: string;
      /** The review's own body: it carries the check's marker. */
      body: string;
      comments: readonly {
        readonly path: string;
        readonly line: number;
        readonly body: string;
      }[];
    },
  ): Promise<void>;
  /** Every comment on the PR's conversation, oldest first, all pages. */
  listIssueComments(pr: GithubPullRequestRef): Promise<GithubIssueComment[]>;
  createIssueComment(
    input: GithubPullRequestRef & { body: string },
  ): Promise<{ id: number }>;
  updateIssueComment(
    input: GithubRepositoryRef & { commentId: number; body: string },
  ): Promise<void>;
  /**
   * Whether CI on the commit is still going, in GitHub's own answer: another app's check suite with runs not yet completed, or a GitHub
   * Actions workflow run of the commit not yet completed.
   */
  ciRunning(commit: GithubRepositoryRef & { sha: string }): Promise<boolean>;
  /**
   * The path of every `package.json` at the commit, outside `node_modules`:
   * a monorepo has one per package. When GitHub's recursive tree
   * answer is truncated, the tree is read one level at a time, so none is
   * missed.
   */
  packageJsonPathsAt(
    commit: GithubRepositoryRef & { sha: string },
  ): Promise<string[]>;
  /** The name of every deployment environment of the repository. */
  listEnvironments(repository: GithubRepositoryRef): Promise<string[]>;
  /**
   * The newest deployment of `environment` whose latest status is `success`
   * with an `environment_url`: that environment's live host; null when there
   * is none.
   */
  newestLiveDeployment(
    input: GithubRepositoryRef & { environment: string },
  ): Promise<GithubDeployment | null>;
  /** Every deployment of the commit to `environment`, newest first, each with its latest status. */
  latestDeployments(
    commit: GithubRepositoryRef & { sha: string; environment: string },
  ): Promise<GithubDeployment[]>;
}

export interface GithubPullRequestFile {
  readonly filename: string;
  /** The unified diff; null for a binary or too-large file. */
  readonly patch: string | null;
}

export interface GithubIssueComment {
  readonly id: number;
  readonly body: string;
  /** Written by the Agentrail app. */
  readonly byApp: boolean;
}

export interface GithubDeployment {
  readonly id: number;
  /** The commit deployed. */
  readonly sha: string;
  readonly environment: string;
  /** The latest status's state; null when the deployment has no status yet. */
  readonly state: string | null;
  readonly environmentUrl: string | null;
}

/**
 * What SDK setup does on a customer's GitHub through Agentrail's app. Each call asks for
 * a token scoped to one repository and the least access its step needs, so
 * a step can never touch another repository, and GitHub refuses a token for
 * more than the installation was granted. Every token stays inside the
 * adapter except the clone's, which the runner holds until it revokes it
 * after the clone. No token ever asks for `workflows`.
 *
 * Retries belong to the caller, and each write is safe to repeat: a branch
 * moves only from the head the caller read, read again just before the
 * move, and what opens a pull request can look for one first.
 */
export interface GithubSdkSetup {
  /**
   * What the installation was granted, read now with the app's own token. Never stored: an owner's approval on GitHub shows at the
   * next read.
   */
  installationAccess(installationId: string): Promise<GithubInstallationAccess>;
  /** Contents read: discovery, and reading a pull request. */
  openForReading(
    repository: GithubSetupRepositoryRef,
  ): Promise<GithubRepositoryOpening<GithubSetupReader>>;
  /**
   * Deployments read: hosts from the repository's latest deployments, with
   * no environment list.
   */
  openForDeployments(
    repository: GithubSetupRepositoryRef,
  ): Promise<GithubRepositoryOpening<GithubDeploymentsReader>>;
  /**
   * Deployments read and Actions read: as `openForDeployments`, and every
   * environment can be listed. Only for an installation granted both.
   */
  openForEnvironments(
    repository: GithubSetupRepositoryRef,
  ): Promise<GithubRepositoryOpening<GithubEnvironmentsReader>>;
  /**
   * Contents write and pull requests write: the publish step only, in the
   * API.
   */
  openForPublishing(
    repository: GithubSetupRepositoryRef,
  ): Promise<GithubRepositoryOpening<GithubSetupPublisher>>;
  /**
   * A contents-read token for the runner's clone of one repository. It is handed out, unlike every other token here, and the runner
   * gives it up at `revokeUrl` once the clone ends; GitHub ends it within
   * the hour regardless.
   */
  mintCloneToken(
    repository: GithubSetupRepositoryRef,
  ): Promise<GithubCloneTokenMinting>;
}

export interface GithubSetupRepositoryRef {
  /** The connection's `external_id`. */
  readonly installationId: string;
  /** GitHub's repository id, stable across renames. */
  readonly repositoryId: number;
}

/** What GitHub says an installation may do now. */
export type GithubInstallationAccess =
  /** The app was removed from the account. */
  | { readonly kind: 'gone' }
  | {
      readonly kind: 'found';
      readonly paused: boolean;
      /**
       * The installation's settings page on GitHub: where an owner of the
       * account approves the permissions it has not granted yet.
       */
      readonly settingsUrl: string;
      /** GitHub's own map, permission name to `read`, `write` or `admin`. */
      readonly permissions: Readonly<Record<string, string>>;
      /** The webhook events the installation receives. */
      readonly events: readonly string[];
      readonly capabilities: GithubSetupCapabilities;
    };

/** Each read from its own permission, never inferred from another. */
export interface GithubSetupCapabilities {
  /** Contents read or more: discovery, the Local Runner, reading a pull request. */
  readonly readCode: boolean;
  /** Contents write and pull requests write: Cloud pull requests. */
  readonly openPullRequests: boolean;
  /** Deployments read: hosts from production deployments (`openForDeployments`). */
  readonly readDeployments: boolean;
  /** Deployments read and Actions read: `openForEnvironments` too. */
  readonly listEnvironments: boolean;
}

export type GithubRepositoryOpening<Api> =
  | {
      readonly kind: 'opened';
      /**
       * The repository now, as the token's answer lists it by its id, so a
       * rename is followed.
       */
      readonly repository: GithubRepository;
      readonly api: Api;
    }
  | GithubTokenRefused;

/**
 * GitHub would not mint a token for one repository (403, 404 or 422). The
 * adapter reads the installation itself to say why (`reason`), so no caller
 * repeats the check.
 */
export interface GithubTokenRefused {
  readonly kind: 'refused';
  readonly reason: GithubRefusalReason;
  readonly status: 403 | 404 | 422;
  /** GitHub's words and request id, for the log; never shown to a customer. */
  readonly message: string;
}

/**
 * Why a token was refused, from `GET /app/installations/{id}` read just
 * after the refusal, and the SDK setup failure each maps to:
 *
 * - `installation_gone`: the installation read answers 404; the app was
 *   removed. Discovery records `github_refused`; an attempt ends
 *   `connection_ended`. The connection's own check ends the row.
 * - `installation_paused`: the installation is suspended. A start is
 *   refused as for a paused connection; discovery and an
 *   attempt in flight record `github_refused`.
 * - `permissions_missing`: the installation lacks a permission this open
 *   asked for (`write` satisfies `read`). Publish ends
 *   `write_access_missing`, and the repository can run locally; discovery
 *   and the clone, which ask only to read code, record `github_refused`; a
 *   host lookup is skipped, which `installationAccess`'s capabilities
 *   should have said first.
 * - `repository_gone`: a 422 from an installation that is live and holds
 *   every permission asked for: it no longer has the repository, deleted
 *   or taken out of it. Discovery records `repository_gone`; a Cloud start
 *   is refused; an attempt in flight ends `github_refused`.
 * - `other`: any other refusal, such as a 403 from an organization's IP
 *   allowlist or SAML policy with the installation's permissions intact.
 *   Always `github_refused`, never `repository_gone`; `status` and
 *   `message` say what GitHub answered.
 */
export type GithubRefusalReason =
  | 'installation_gone'
  | 'installation_paused'
  | 'permissions_missing'
  | 'repository_gone'
  | 'other';

export type GithubCloneTokenMinting =
  | {
      readonly kind: 'minted';
      readonly token: string;
      /** When GitHub ends the token, an hour after it was minted. */
      readonly expiresAt: string;
      readonly repository: GithubRepository;
      /** The repository's HTTPS clone address, holding no credential. */
      readonly cloneUrl: string;
      /** Where the runner gives the token up: `DELETE /installation/token`. */
      readonly revokeUrl: string;
    }
  | GithubTokenRefused;

export interface GithubSetupReader {
  /**
   * The commit the branch is at; null when there is no such branch, or the
   * repository has no commits yet.
   */
  branchHead(branch: string): Promise<string | null>;
  /**
   * The path of every file discovery looks for at the commit
   * (`setupManifestFile` in `domain/sdk-setup-manifests.ts`), outside the
   * folders it skips, sorted. Each folder is read whole first; only one
   * GitHub truncates is read a level down, so a large monorepo loses no
   * nested app. A tree that needs more reads than one walk may make
   * throws `GithubTreeTooLargeError` rather than answer part of it.
   */
  manifestPathsAt(sha: string): Promise<string[]>;
  /** One file's bytes as text, at the commit or branch `ref`. */
  readFileAt(file: { path: string; ref: string }): Promise<GithubFileRead>;
  /**
   * The pull request as GitHub has it now; null when the repository has
   * none with that number. Contents read is enough for this one: GitHub's
   * "Repository permissions for Contents" lists
   * `GET /repos/{owner}/{repo}/pulls/{pull_number}` as read, with the
   * checkmark for an endpoint any one of a set of permissions allows
   * (https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps).
   */
  readPullRequest(number: number): Promise<GithubSetupPullRequest | null>;
}

export interface GithubSetupPublisher extends GithubSetupReader {
  /**
   * The open pull request from `branch` of this repository itself, or null.
   * Listing pull requests needs Pull requests read, which only this token
   * holds.
   */
  findOpenPullRequest(branch: string): Promise<GithubSetupPullRequest | null>;
  /** The tree of a commit: what the new tree is written on. */
  treeOf(commit: string): Promise<string>;
  /** Stores one file's bytes and answers the blob's id. */
  createBlob(bytes: Buffer): Promise<string>;
  /** A tree on `baseTree` with each change applied; answers the tree's id. */
  createTree(input: {
    readonly baseTree: string;
    readonly changes: readonly GithubTreeChange[];
  }): Promise<string>;
  createCommit(input: {
    readonly message: string;
    readonly tree: string;
    readonly parent: string;
  }): Promise<string>;
  /**
   * Points `branch` at `commit`. With `from` null it creates the branch;
   * otherwise it moves it with force, but only when the branch, read again
   * just before the move, is still at `from`. GitHub's ref
   * update has no compare-and-swap, so a push in the moment between that
   * read and the move can still be overwritten.
   */
  setBranch(input: {
    readonly branch: string;
    readonly commit: string;
    readonly from: string | null;
  }): Promise<GithubBranchSet>;
  /** Opens a pull request, ready for review, never a draft. */
  openPullRequest(input: {
    readonly title: string;
    readonly body: string;
    /** The branch in this repository. */
    readonly head: string;
    readonly base: string;
  }): Promise<GithubSetupPullRequest>;
  updatePullRequestBody(input: {
    readonly number: number;
    readonly body: string;
  }): Promise<void>;
}

/** A file written with its blob, or deleted. */
export type GithubTreeChange =
  | {
      readonly path: string;
      readonly mode: '100644' | '100755';
      readonly blob: string;
    }
  | { readonly path: string; readonly deleted: true };

export type GithubBranchSet =
  /** The branch is at the commit, now or already. */
  | { readonly kind: 'set' }
  /**
   * Someone moved, made or deleted the branch since the caller read it;
   * nothing was written. `head` is where it is now, null when it is gone.
   */
  | { readonly kind: 'head_changed'; readonly head: string | null };

export interface GithubSetupPullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: GithubPullRequestStatus;
  /** GitHub's `updated_at`, which fills `pr_state_at`. */
  readonly updatedAt: string;
  readonly headRef: string;
  readonly headSha: string;
}

export interface GithubDeploymentsReader {
  /**
   * Among the repository's latest deployments (one page of 100, newest
   * first, any environment), the newest live one of each environment `keep`
   * accepts: its latest status is `success` with an `environment_url`.
   * Deployments read alone answers it, with no environment list; the caller
   * names production (`isProductionEnvironment`). An environment whose
   * deployments all fell outside that page is not found.
   */
  newestLiveDeployments(
    keep: (environment: string) => boolean,
  ): Promise<GithubDeployment[]>;
}

/** As main's PR checks read hosts, with Actions read beside Deployments read. */
export interface GithubEnvironmentsReader extends GithubDeploymentsReader {
  /** The name of every deployment environment of the repository. */
  listEnvironments(): Promise<string[]>;
  /**
   * The newest deployment of `environment` whose latest status is `success`
   * with an `environment_url`; null when there is none.
   */
  newestLiveDeployment(environment: string): Promise<GithubDeployment | null>;
}

/**
 * Posting journey alerts to the channel an Admin picked, with the Slack
 * connection's bot token. The
 * message is plain data; how it looks in Slack is the adapter's.
 */
export interface SlackMessenger {
  /** Posts a message, or a reply in a thread when `threadTs` is given. */
  postMessage(input: {
    readonly token: string;
    readonly channel: string;
    readonly message: SlackMessage;
    readonly threadTs?: string;
  }): Promise<SlackPostOutcome>;
  /** The Slack workspace's public channels, every page. */
  listChannels(token: string): Promise<SlackChannelEntry[]>;
}

export interface SlackMessage {
  /**
   * `alert` for a first alert, `summary` for the daily summary, `reply` for
   * a reply in an alert's thread, which carries no emoji.
   */
  readonly tone: 'alert' | 'summary' | 'reply';
  readonly heading: string;
  /** Each line, with an optional lead shown strong before its text. */
  readonly lines: readonly {
    readonly lead: string | null;
    readonly text: string;
  }[];
  readonly links: readonly { readonly label: string; readonly url: string }[];
}

export type SlackPostOutcome =
  | { readonly kind: 'posted'; readonly ts: string }
  /**
   * Slack said `channel_not_found` or `not_in_channel`: the channel is gone,
   * archived or private. No retry changes that.
   */
  | { readonly kind: 'channel_unavailable'; readonly code: string };

export interface SlackChannelEntry {
  readonly id: string;
  readonly name: string;
}

interface VendorErrorOptions extends ErrorOptions {
  /** The vendor's HTTP status, when it answered with one. */
  readonly status?: number;
}

/** Connecting failed in a way another attempt may fix: busy, down, or no answer. */
export class IntegrationConnectUnavailableError extends Error {
  override readonly name = 'IntegrationConnectUnavailableError';
  readonly retriable = true;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The vendor refused this connect for a reason no retry changes. */
export class IntegrationConnectRejectedError extends NonRetriableError {
  override readonly name = 'IntegrationConnectRejectedError';
  readonly retriable = false;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** Removing Agentrail's app failed in a way another attempt may fix. */
export class IntegrationRemoveUnavailableError extends Error {
  override readonly name = 'IntegrationRemoveUnavailableError';
  readonly retriable = true;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The vendor refused to remove Agentrail's app for a reason no retry changes. */
export class IntegrationRemoveRejectedError extends NonRetriableError {
  override readonly name = 'IntegrationRemoveRejectedError';
  readonly retriable = false;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** Checking an account's access failed in a way another attempt may fix. */
export class IntegrationCheckUnavailableError extends Error {
  override readonly name = 'IntegrationCheckUnavailableError';
  readonly retriable = true;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The vendor refused the check for a reason no retry changes. */
export class IntegrationCheckRejectedError extends NonRetriableError {
  override readonly name = 'IntegrationCheckRejectedError';
  readonly retriable = false;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** Reading a connected account's documents failed in a way another attempt may fix. */
export class IntegrationReadUnavailableError extends Error {
  override readonly name = 'IntegrationReadUnavailableError';
  readonly retriable = true;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The vendor refused a read for a reason no retry changes. */
export class IntegrationReadRejectedError extends NonRetriableError {
  override readonly name = 'IntegrationReadRejectedError';
  readonly retriable = false;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** Posting to a vendor failed in a way another attempt may fix. */
export class IntegrationPostUnavailableError extends Error {
  override readonly name = 'IntegrationPostUnavailableError';
  readonly retriable = true;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/** The vendor refused a post for a reason no retry changes. */
export class IntegrationPostRejectedError extends NonRetriableError {
  override readonly name = 'IntegrationPostRejectedError';
  readonly retriable = false;
  readonly status: number | null;

  constructor(
    readonly provider: IntegrationProvider,
    message: string,
    options?: VendorErrorOptions,
  ) {
    super(message, options);
    this.status = options?.status ?? null;
  }
}

/**
 * GitHub asked Agentrail to wait before its next request: a primary rate
 * limit spent (`x-ratelimit-remaining: 0`, until `x-ratelimit-reset`), or a
 * secondary limit with `retry-after`, such as the 80 content-creating
 * requests a minute SDK setup's publish can reach. Inngest waits
 * `retryAfter` before running the step again. Only the SDK setup calls
 * raise it; the others' answers are unchanged.
 */
export class GithubRateLimitedError extends RetryAfterError {
  override readonly name = 'GithubRateLimitedError';
  readonly provider = 'github';
  readonly retriable = true;
  readonly status: number;

  constructor(
    message: string,
    retryAfter: number | Date,
    options: { readonly cause: Error; readonly status: number },
  ) {
    super(message, retryAfter, { cause: options.cause });
    this.status = options.status;
  }
}

/**
 * A repository's tree needs more reads than one SDK setup walk may make, or
 * one of its folders is too large for GitHub to list whole.
 * Discovery fails with a recorded reason rather than answer part of the
 * tree: a nested app silently missed would hide the failure. No retry
 * changes it.
 */
export class GithubTreeTooLargeError extends NonRetriableError {
  override readonly name = 'GithubTreeTooLargeError';
  readonly provider = 'github';
  readonly retriable = false;
}
