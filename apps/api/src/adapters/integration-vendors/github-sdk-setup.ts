import { z } from 'zod';

import { mapInBatches } from '../../domain/in-batches.js';
import {
  isSkippedSetupFolder,
  setupManifestFile,
} from '../../domain/sdk-setup-manifests.js';
import type {
  GithubDeployment,
  GithubInstallationAccess,
  GithubRefusalReason,
  GithubRepositoryOpening,
  GithubSdkSetup,
  GithubSetupCapabilities,
  GithubSetupPublisher,
  GithubSetupPullRequest,
  GithubSetupReader,
  GithubSetupRepositoryRef,
  GithubTokenRefused,
} from '../../ports/integration-vendor.js';
import {
  GithubRateLimitedError,
  GithubTreeTooLargeError,
} from '../../ports/integration-vendor.js';
import {
  apiUrl,
  deploymentsSchema,
  environmentsOf,
  failureOf,
  installationApi,
  installationContext,
  latestStatusOf,
  newestLiveDeploymentOf,
  PAGE_SIZE,
  readContents,
  readInstallation,
  repoPath,
  repositorySchema,
  requestInstallationToken,
  STATUS_READS_AT_ONCE,
  toRepository,
  treeSchema,
  type InstallationApi,
  type InstallationApiConfig,
  type TokenScope,
} from './github-installation.js';
import {
  parseVendorAnswer,
  parseVendorJson,
  readVendorBody,
  vendorFailure,
} from './vendor-http.js';

/** A repository as GitHub lists one for a token, with its clone address. */
const tokenRepositorySchema = repositorySchema.extend({
  clone_url: z.string().min(1),
});
/**
 * A token scoped to repositories. GitHub's `installation-token` schema
 * lists `repositories` as full repository objects, `clone_url` and
 * `default_branch` among their required fields, but marks only `token` and
 * `expires_at` required itself
 * (https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app),
 * so an answer without `repositories` is read from the token's own list.
 */
const scopedTokenSchema = z.looseObject({
  token: z.string().min(1),
  expires_at: z.string().min(1),
  repositories: z.array(tokenRepositorySchema).optional(),
});
/**
 * `GET /installation/repositories`, whose 200 marks `repositories`
 * required
 * (https://docs.github.com/en/rest/apps/installations#list-repositories-accessible-to-the-app-installation).
 */
const tokenRepositoriesSchema = z.looseObject({
  repositories: z.array(tokenRepositorySchema),
});
const refSchema = z.looseObject({
  object: z.looseObject({ sha: z.string().min(1) }),
});
const shaAnswerSchema = z.looseObject({ sha: z.string().min(1) });
const commitTreeSchema = z.looseObject({
  tree: z.looseObject({ sha: z.string().min(1) }),
});
const setupPullRequestSchema = z.looseObject({
  number: z.number().int().positive(),
  html_url: z.string().min(1),
  state: z.enum(['open', 'closed']),
  merged_at: z.string().nullable(),
  updated_at: z.string().min(1),
  head: z.looseObject({ ref: z.string().min(1), sha: z.string().min(1) }),
});

/**
 * The access each SDK setup step asks for, and nothing more. Metadata read is named
 * although every app holds it: GitHub's repository reads need it. None asks
 * for `workflows`.
 */
const READ_CODE = { metadata: 'read', contents: 'read' } as const;
const PUBLISH = {
  metadata: 'read',
  contents: 'write',
  pull_requests: 'write',
} as const;
const DEPLOYMENTS = { metadata: 'read', deployments: 'read' } as const;
const ENVIRONMENTS = {
  metadata: 'read',
  deployments: 'read',
  actions: 'read',
} as const;

/**
 * The most tree reads one discovery walk makes. GitHub gives an
 * installation at least 5,000 requests an hour, shared by every repository
 * and feature using it, so one walk takes at most a fifth of the smallest
 * budget. A walk reads each folder whole and goes a level down only where
 * GitHub truncates (over 100,000 entries or 7 MB), so a monorepo needs
 * about one read per folder under a truncated one: 1,000 still covers one
 * with several hundred packages.
 */
const MOST_TREE_READS = 1_000;
/**
 * Whole-folder tree reads in flight at once: each answer can be up to
 * GitHub's 7 MB, so four bound the memory a walk holds.
 */
const TREE_READS_AT_ONCE = 4;

type ScopedOpening =
  | {
      readonly kind: 'opened';
      readonly api: InstallationApi;
      readonly token: string;
      readonly expiresAt: string;
      readonly repository: z.infer<typeof tokenRepositorySchema>;
    }
  | GithubTokenRefused;

interface RepositoryName {
  readonly owner: string;
  readonly repo: string;
}

/**
 * SDK setup on a customer's GitHub, ported from #514's `github-repositories.ts`
 * (`d67be476d`) onto the shared installation calls. Every token is scoped
 * to one repository and the access its step needs. Unlike PR checks' and
 * the Brand Vault's calls, an answer asking Agentrail to wait is a
 * `GithubRateLimitedError`, so the publish's writes wait out GitHub's limit
 * instead of failing.
 */
export function createGithubSdkSetup(
  config: InstallationApiConfig,
): GithubSdkSetup {
  /** A token for one repository and `permissions`, with that repository as the answer lists it. */
  async function openScoped(
    ref: GithubSetupRepositoryRef,
    permissions: TokenScope['permissions'],
  ): Promise<ScopedOpening> {
    const mint = installationContext(
      config,
      'Minting a GitHub token for one repository',
    );
    const minted = await requestInstallationToken(
      config,
      ref.installationId,
      mint,
      { repositoryIds: [ref.repositoryId], permissions },
    );
    if (!minted.ok) {
      const failure = await failureOf(mint, minted, 'wait');
      if (
        !(failure instanceof GithubRateLimitedError) &&
        isTokenRefusal(minted.status)
      ) {
        return {
          kind: 'refused',
          reason: await refusalReason(ref, permissions, minted.status),
          status: minted.status,
          message: failure.message,
        };
      }
      throw failure;
    }
    const answer = parseVendorAnswer(
      mint,
      minted,
      scopedTokenSchema,
      parseVendorJson(await readVendorBody(mint, minted)),
    );
    const api = installationApi(config, answer.token, 'wait');
    const listed = answer.repositories ?? (await tokenRepositories(api));
    const repository = listed.find((one) => one.id === ref.repositoryId);
    // GitHub mints a token for named repositories only when it can see
    // each; a token that cannot see this one is not an answer we read.
    if (repository === undefined) {
      throw vendorFailure(mint, minted, 'a token without the repository');
    }
    return {
      kind: 'opened',
      api,
      token: answer.token,
      expiresAt: answer.expires_at,
      repository,
    };
  }

  /**
   * Why GitHub refused a token, read from the installation itself: only on
   * this path, so an open that works costs no extra request. Each
   * permission asked for is compared with what the installation holds,
   * `write` satisfying `read`. GitHub's documentation names no status for a
   * repository the installation does not hold (it lists 404 "Resource not
   * found" and 422 "Validation failed"), so only a 422 from an installation
   * that is live and holds every permission asked for reads as the
   * repository gone; any other refusal, a 403 from an organization's IP
   * allowlist or SAML policy among them, is `other`.
   */
  async function refusalReason(
    ref: GithubSetupRepositoryRef,
    permissions: TokenScope['permissions'],
    status: 403 | 404 | 422,
  ): Promise<GithubRefusalReason> {
    const read = await readInstallation(config, ref.installationId, 'wait');
    if (read.kind === 'gone') return 'installation_gone';
    if (read.installation.suspended_at !== null) return 'installation_paused';
    const held = read.installation.permissions;
    const missing = Object.entries(permissions).some(
      ([name, level]) => permissionLevel(held[name]) < permissionLevel(level),
    );
    if (missing) return 'permissions_missing';
    return status === 422 ? 'repository_gone' : 'other';
  }

  async function open<Api>(
    ref: GithubSetupRepositoryRef,
    permissions: TokenScope['permissions'],
    build: (api: InstallationApi, repository: RepositoryName) => Api,
  ): Promise<GithubRepositoryOpening<Api>> {
    const opened = await openScoped(ref, permissions);
    if (opened.kind !== 'opened') return opened;
    return {
      kind: 'opened',
      repository: toRepository(opened.repository),
      api: build(opened.api, {
        owner: opened.repository.owner.login,
        repo: opened.repository.name,
      }),
    };
  }

  return {
    async installationAccess(installationId) {
      const read = await readInstallation(config, installationId, 'wait');
      if (read.kind === 'gone') return { kind: 'gone' };
      const { installation } = read;
      const access: GithubInstallationAccess = {
        kind: 'found',
        paused: installation.suspended_at !== null,
        settingsUrl: installation.html_url,
        permissions: installation.permissions,
        events: installation.events,
        capabilities: setupCapabilities(installation.permissions),
      };
      return access;
    },

    openForReading(ref) {
      return open(ref, READ_CODE, setupReader);
    },

    openForDeployments(ref) {
      return open(ref, DEPLOYMENTS, (api, repository) => ({
        newestLiveDeployments: (keep) =>
          newestLiveDeploymentsOf(api, repository, keep),
      }));
    },

    openForEnvironments(ref) {
      return open(ref, ENVIRONMENTS, (api, repository) => ({
        newestLiveDeployments: (keep) =>
          newestLiveDeploymentsOf(api, repository, keep),
        listEnvironments: () => environmentsOf(api, repository),
        newestLiveDeployment: (environment) =>
          newestLiveDeploymentOf(api, repository, environment),
      }));
    },

    openForPublishing(ref) {
      return open(ref, PUBLISH, setupPublisher);
    },

    async mintCloneToken(ref) {
      const opened = await openScoped(ref, READ_CODE);
      if (opened.kind !== 'opened') return opened;
      return {
        kind: 'minted',
        token: opened.token,
        expiresAt: opened.expiresAt,
        repository: toRepository(opened.repository),
        cloneUrl: opened.repository.clone_url,
        revokeUrl: apiUrl(config, 'installation/token').toString(),
      };
    },
  };
}

/**
 * The repositories a scoped token can see, every page: only when the mint's
 * answer did not list them.
 */
function tokenRepositories(
  api: InstallationApi,
): Promise<z.infer<typeof tokenRepositorySchema>[]> {
  const call = api.context("Listing the GitHub token's repositories");
  return api.allPages(
    call,
    'installation/repositories',
    (response, body) =>
      parseVendorAnswer(call, response, tokenRepositoriesSchema, body)
        .repositories,
  );
}

/** GitHub's answers to a token it will not mint (`GithubTokenRefused`). */
function isTokenRefusal(status: number): status is 403 | 404 | 422 {
  return status === 403 || status === 404 || status === 422;
}

/** `read` < `write` < `admin`, GitHub's levels; anything else holds nothing. */
function permissionLevel(held: string | undefined): number {
  if (held === 'admin') return 3;
  if (held === 'write') return 2;
  return held === 'read' ? 1 : 0;
}

/** Each capability from its own permissions. */
function setupCapabilities(
  permissions: Readonly<Record<string, string>>,
): GithubSetupCapabilities {
  const holds = (name: string, level: 'read' | 'write') =>
    permissionLevel(permissions[name]) >= permissionLevel(level);
  return {
    readCode: holds('contents', 'read'),
    openPullRequests:
      holds('contents', 'write') && holds('pull_requests', 'write'),
    readDeployments: holds('deployments', 'read'),
    listEnvironments: holds('deployments', 'read') && holds('actions', 'read'),
  };
}

/**
 * The newest live deployment of each environment `keep` accepts, among the
 * latest page of the repository's deployments, which needs no environment
 * filter and so no environment list (Actions read). Each environment's
 * statuses are read newest first, until a live one.
 */
async function newestLiveDeploymentsOf(
  api: InstallationApi,
  repository: RepositoryName,
  keep: (environment: string) => boolean,
): Promise<GithubDeployment[]> {
  const { owner, repo } = repository;
  const call = api.context(
    `Listing the latest deployments of ${owner}/${repo}`,
  );
  const deployments = await api.get(
    call,
    `${repoPath(owner, repo)}/deployments`,
    deploymentsSchema,
    { per_page: String(PAGE_SIZE) },
  );
  const byEnvironment = Map.groupBy(
    deployments.filter((deployment) => keep(deployment.environment)),
    (deployment) => deployment.environment,
  );
  const live = await mapInBatches(
    [...byEnvironment.values()],
    STATUS_READS_AT_ONCE,
    async (newestFirst) => {
      for (const deployment of newestFirst) {
        // eslint-disable-next-line no-await-in-loop -- an older deployment's status is read only when the newer one is not live
        const read = await latestStatusOf(api, repository, deployment);
        if (read.state === 'success' && read.environmentUrl !== null) {
          return read;
        }
      }
      return null;
    },
  );
  return live.filter((deployment) => deployment !== null);
}

/**
 * Every file discovery looks for at the commit, outside skipped folders. Each folder is read whole (`recursive`) first; only a
 * folder GitHub truncates is read one level down, and each folder under it
 * whole again, a few at a time. Past `MOST_TREE_READS`, or at a single
 * folder too large for GitHub to list, the walk throws rather than answer
 * part of the tree.
 */
async function setupTreePathsAt(
  api: InstallationApi,
  { owner, repo, sha }: RepositoryName & { sha: string },
): Promise<string[]> {
  const call = api.context(`Listing the files of ${owner}/${repo}@${sha}`);
  let reads = 0;
  const readTree = (tree: string, recursive: boolean) => {
    reads += 1;
    if (reads > MOST_TREE_READS) {
      throw new GithubTreeTooLargeError(
        `Listing the files of ${owner}/${repo} failed: its tree needs more than ${String(MOST_TREE_READS)} reads`,
      );
    }
    return api.get(
      call,
      `${repoPath(owner, repo)}/git/trees/${encodeURIComponent(tree)}`,
      treeSchema,
      recursive ? { recursive: '1' } : {},
    );
  };
  const wanted = (path: string) => setupManifestFile(path) !== null;
  const paths: string[] = [];

  let pending: { prefix: string; tree: string }[] = [{ prefix: '', tree: sha }];
  while (pending.length > 0) {
    // eslint-disable-next-line no-await-in-loop -- each level names the folders under it
    const below = await mapInBatches(
      pending,
      TREE_READS_AT_ONCE,
      async (folder) => {
        const whole = await readTree(folder.tree, true);
        if (!whole.truncated) {
          for (const entry of whole.tree) {
            const inSkipped = entry.path
              .split('/')
              .slice(0, -1)
              .some(isSkippedSetupFolder);
            const path = `${folder.prefix}${entry.path}`;
            if (entry.type === 'blob' && !inSkipped && wanted(path)) {
              paths.push(path);
            }
          }
          return [];
        }
        const level = await readTree(folder.tree, false);
        if (level.truncated) {
          throw new GithubTreeTooLargeError(
            `Listing the files of ${owner}/${repo} failed: one of its folders is too large for GitHub to list`,
          );
        }
        const folders: { prefix: string; tree: string }[] = [];
        for (const entry of level.tree) {
          const path = `${folder.prefix}${entry.path}`;
          if (entry.type === 'tree' && !isSkippedSetupFolder(entry.path)) {
            folders.push({ prefix: `${path}/`, tree: entry.sha });
          } else if (entry.type === 'blob' && wanted(path)) {
            paths.push(path);
          }
        }
        return folders;
      },
    );
    pending = below.flat();
  }
  return paths.toSorted();
}

/** A branch name in a ref path: each segment encoded, the slashes kept. */
function refPath(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

function toSetupPullRequest(
  pull: z.infer<typeof setupPullRequestSchema>,
): GithubSetupPullRequest {
  let state: GithubSetupPullRequest['state'] = 'closed';
  if (pull.state === 'open') state = 'open';
  else if (pull.merged_at !== null) state = 'merged';
  return {
    number: pull.number,
    url: pull.html_url,
    state,
    updatedAt: pull.updated_at,
    headRef: pull.head.ref,
    headSha: pull.head.sha,
  };
}

/** What a contents-read token reads for SDK setup, in one repository. */
function setupReader(
  api: InstallationApi,
  { owner, repo }: RepositoryName,
): GithubSetupReader {
  const base = repoPath(owner, repo);
  return {
    async branchHead(branch) {
      const call = api.context(
        `Reading the branch ${branch} of ${owner}/${repo}`,
      );
      const response = await api.fetch(
        `${base}/git/ref/heads/${refPath(branch)}`,
        call,
      );
      // 404: no such branch. 409: GitHub's answer for a repository with no
      // commits yet, which has no branch either.
      if (response.status === 404 || response.status === 409) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) throw await api.fail(call, response);
      return parseVendorAnswer(
        call,
        response,
        refSchema,
        parseVendorJson(await readVendorBody(call, response)),
      ).object.sha;
    },

    manifestPathsAt(sha) {
      return setupTreePathsAt(api, { owner, repo, sha });
    },

    readFileAt({ path, ref }) {
      return readContents(api, { owner, repo, path, ref });
    },

    async readPullRequest(number) {
      const call = api.context(`Reading ${owner}/${repo}#${String(number)}`);
      const response = await api.fetch(`${base}/pulls/${String(number)}`, call);
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) throw await api.fail(call, response);
      return toSetupPullRequest(
        parseVendorAnswer(
          call,
          response,
          setupPullRequestSchema,
          parseVendorJson(await readVendorBody(call, response)),
        ),
      );
    },
  };
}

/**
 * What the publish step reads and writes with a contents and pull requests
 * write token, through GitHub's Git Database API.
 */
function setupPublisher(
  api: InstallationApi,
  repository: RepositoryName,
): GithubSetupPublisher {
  const { owner, repo } = repository;
  const base = repoPath(owner, repo);
  const reader = setupReader(api, repository);

  return {
    ...reader,

    async findOpenPullRequest(branch) {
      const call = api.context(
        `Looking for the open pull request from ${branch} in ${owner}/${repo}`,
      );
      // `owner:branch` names a branch of this repository, never a fork's.
      const [found] = await api.get(
        call,
        `${base}/pulls`,
        z.array(setupPullRequestSchema),
        { state: 'open', head: `${owner}:${branch}` },
      );
      return found === undefined ? null : toSetupPullRequest(found);
    },

    async treeOf(commit) {
      const call = api.context(`Reading a commit of ${owner}/${repo}`);
      const read = await api.get(
        call,
        `${base}/git/commits/${encodeURIComponent(commit)}`,
        commitTreeSchema,
      );
      return read.tree.sha;
    },

    async createBlob(bytes) {
      const call = api.context(`Storing a file in ${owner}/${repo}`);
      // Base64, so a binary file arrives as it was.
      const { sha } = await api.write(
        call,
        'POST',
        `${base}/git/blobs`,
        { content: bytes.toString('base64'), encoding: 'base64' },
        shaAnswerSchema,
      );
      return sha;
    },

    async createTree({ baseTree, changes }) {
      const call = api.context(`Writing a tree in ${owner}/${repo}`);
      const { sha } = await api.write(
        call,
        'POST',
        `${base}/git/trees`,
        {
          base_tree: baseTree,
          // A null blob deletes the path from the base tree.
          tree: changes.map((change) =>
            'deleted' in change
              ? { path: change.path, mode: '100644', type: 'blob', sha: null }
              : {
                  path: change.path,
                  mode: change.mode,
                  type: 'blob',
                  sha: change.blob,
                },
          ),
        },
        shaAnswerSchema,
      );
      return sha;
    },

    async createCommit({ message, tree, parent }) {
      const call = api.context(`Writing a commit in ${owner}/${repo}`);
      const { sha } = await api.write(
        call,
        'POST',
        `${base}/git/commits`,
        { message, tree, parents: [parent] },
        shaAnswerSchema,
      );
      return sha;
    },

    async setBranch({ branch, commit, from }) {
      const call = api.context(
        `Moving the branch ${branch} of ${owner}/${repo}`,
      );
      if (from === null) {
        const response = await api.request(call, 'POST', `${base}/git/refs`, {
          ref: `refs/heads/${branch}`,
          sha: commit,
        });
        if (response.ok) {
          await response.body?.cancel();
          return { kind: 'set' };
        }
        const failure = await api.fail(call, response);
        // 422: the branch is there already, made by someone else, or by an
        // earlier try of this same write whose answer was lost.
        if (response.status !== 422) throw failure;
        const head = await reader.branchHead(branch);
        if (head === null) throw failure;
        return head === commit
          ? { kind: 'set' }
          : { kind: 'head_changed', head };
      }
      // Read again just before the move, so a push since the caller's read
      // is not overwritten; only one in the instant between this read and
      // the move can be.
      const head = await reader.branchHead(branch);
      if (head === commit) return { kind: 'set' };
      if (head !== from) return { kind: 'head_changed', head };
      const response = await api.request(
        call,
        'PATCH',
        `${base}/git/refs/heads/${refPath(branch)}`,
        // Force: the new commits start from the default branch, not from
        // the branch's old head.
        { sha: commit, force: true },
      );
      if (!response.ok) throw await api.fail(call, response);
      await response.body?.cancel();
      return { kind: 'set' };
    },

    async openPullRequest({ title, body, head, base: into }) {
      const call = api.context(`Opening a pull request in ${owner}/${repo}`);
      return toSetupPullRequest(
        await api.write(
          call,
          'POST',
          `${base}/pulls`,
          // Ready for review: never a draft.
          { title, body, head, base: into, draft: false },
          setupPullRequestSchema,
        ),
      );
    },

    async updatePullRequestBody({ number, body }) {
      const call = api.context(
        `Rewriting the description of ${owner}/${repo}#${String(number)}`,
      );
      await api.send(call, 'PATCH', `${base}/pulls/${String(number)}`, {
        body,
      });
    },
  };
}
