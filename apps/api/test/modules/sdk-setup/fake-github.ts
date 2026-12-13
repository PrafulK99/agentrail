import type { SdkSetupGithubAccess } from '../../../src/modules/sdk-setup/index.js';
import type {
  GithubDeployment,
  GithubRefusalReason,
  GithubRepository,
  GithubSetupCapabilities,
  GithubSetupPullRequest,
  GithubSetupReader,
} from '../../../src/ports/integration-vendor.js';

/**
 * A GitHub installation as SDK setup's port sees it, for the setup
 * module's tests: what each repository holds, what the installation was
 * granted, and every call made, so a test can say what was asked for. The
 * adapter's own HTTP is proven by its tests (`github-sdk-setup.integration.test.ts`).
 */

export interface FakeRepository {
  readonly repository: GithubRepository;
  /** The default branch's head; null for no commit. */
  head: string | null;
  /** Every file at the head, path to text; a named-only file's text is ''. */
  files: Record<string, string>;
  /** A reader that throws instead of answering, for the failure endings. */
  failWith?: Error;
  /** Refuses the token for this repository, for this reason. */
  refuse?: GithubRefusalReason;
  deployments?: readonly GithubDeployment[];
  /** Its pull requests, by number, as `readPullRequest` answers them. */
  pullRequests?: Record<number, GithubSetupPullRequest>;
}

export interface FakeGithub extends SdkSetupGithubAccess {
  readonly repositories: Map<number, FakeRepository>;
  /** Each call made, by name: `openForReading`, `openForDeployments` and the rest. */
  readonly calls: string[];
  /** Each repository `openForReading` opened or refused, by GitHub's id. */
  readonly opened: number[];
  permissions: Record<string, string>;
  gone: boolean;
}

export const READ_ONLY = { contents: 'read', metadata: 'read' };
/** What Cloud needs: contents and pull requests write (HLD §4.1). */
export const WRITE = {
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
};
/** The fake clone token's text, so a test can look for it where it must not be. */
export const CLONE_TOKEN_PREFIX = 'fake-clone-token-';

function capabilitiesOf(
  permissions: Record<string, string>,
): GithubSetupCapabilities {
  const holds = (name: string) =>
    permissions[name] === 'read' || permissions[name] === 'write';
  return {
    readCode: holds('contents'),
    openPullRequests:
      permissions.contents === 'write' && permissions.pull_requests === 'write',
    readDeployments: holds('deployments'),
    listEnvironments: holds('deployments') && holds('actions'),
  };
}

export function githubRepository(
  id: number,
  fullName: string,
  extra: Partial<GithubRepository> = {},
): GithubRepository {
  const [owner = 'example-org', name = 'repository'] = fullName.split('/');
  return {
    id,
    owner,
    name,
    private: true,
    defaultBranch: 'main',
    htmlUrl: `https://github.example.com/${fullName}`,
    archived: false,
    fork: false,
    pushedAt: '2026-11-27T10:00:00Z',
    ...extra,
  };
}

export function fakeGithub(): FakeGithub {
  const repositories = new Map<number, FakeRepository>();
  const calls: string[] = [];
  const opened: number[] = [];
  const fake: FakeGithub = {
    repositories,
    calls,
    opened,
    permissions: { ...READ_ONLY },
    gone: false,
    sources: {
      openInstallation: () => {
        calls.push('openInstallation');
        return Promise.resolve({
          listRepositories: () => {
            calls.push('listRepositories');
            return Promise.resolve(
              [...repositories.values()].map((one) => one.repository),
            );
          },
          readFile: () => {
            calls.push('readFile');
            return Promise.resolve({ kind: 'not_found' });
          },
          listReleases: () => {
            calls.push('listReleases');
            return Promise.resolve([]);
          },
        });
      },
    },
    setup: {
      installationAccess: () => {
        calls.push('installationAccess');
        return Promise.resolve(
          fake.gone
            ? { kind: 'gone' }
            : {
                kind: 'found',
                paused: false,
                settingsUrl:
                  'https://github.example.com/organizations/example-org/settings/installations/1',
                permissions: fake.permissions,
                events: [],
                capabilities: capabilitiesOf(fake.permissions),
              },
        );
      },
      openForReading: (ref) => {
        calls.push('openForReading');
        opened.push(ref.repositoryId);
        return Promise.resolve(opening(ref.repositoryId, reader));
      },
      openForDeployments: (ref) => {
        calls.push('openForDeployments');
        return Promise.resolve(
          opening(ref.repositoryId, (one) => ({
            newestLiveDeployments: (keep: (environment: string) => boolean) =>
              Promise.resolve(
                (one.deployments ?? []).filter((deployment) =>
                  keep(deployment.environment),
                ),
              ),
          })),
        );
      },
      openForEnvironments: (ref) => {
        calls.push('openForEnvironments');
        return Promise.resolve(
          opening(ref.repositoryId, (one) => ({
            newestLiveDeployments: () =>
              Promise.resolve([...(one.deployments ?? [])]),
            listEnvironments: () =>
              Promise.resolve(
                (one.deployments ?? []).map(
                  (deployment) => deployment.environment,
                ),
              ),
            newestLiveDeployment: (environment: string) =>
              Promise.resolve(
                (one.deployments ?? []).find(
                  (deployment) => deployment.environment === environment,
                ) ?? null,
              ),
          })),
        );
      },
      openForPublishing: () => {
        throw new Error('discovery never publishes');
      },
      mintCloneToken: (ref) => {
        calls.push('mintCloneToken');
        const failWith = repositories.get(ref.repositoryId)?.failWith;
        if (failWith !== undefined) return Promise.reject(failWith);
        const opened = opening(ref.repositoryId, () => null);
        if (opened.kind !== 'opened') return Promise.resolve(opened);
        const fullName = `${opened.repository.owner}/${opened.repository.name}`;
        return Promise.resolve({
          kind: 'minted' as const,
          token: `${CLONE_TOKEN_PREFIX}${String(ref.repositoryId)}`,
          expiresAt: '2026-11-29T13:00:00Z',
          repository: opened.repository,
          cloneUrl: `https://github.example.com/${fullName}.git`,
          revokeUrl: 'https://api.github.example.com/installation/token',
        });
      },
    },
  };

  function opening<Api>(
    repositoryId: number,
    api: (one: FakeRepository) => Api,
  ) {
    const one = repositories.get(repositoryId);
    if (one === undefined || one.refuse !== undefined)
      return {
        kind: 'refused' as const,
        reason: one?.refuse ?? ('repository_gone' as const),
        status: 422 as const,
        message: 'GitHub answered 422 synthetic refusal',
      };
    return {
      kind: 'opened' as const,
      repository: one.repository,
      api: api(one),
    };
  }

  function reader(one: FakeRepository): GithubSetupReader {
    const failing = <T>(answer: () => T): Promise<T> =>
      one.failWith === undefined
        ? Promise.resolve(answer())
        : Promise.reject(one.failWith);
    return {
      branchHead: () => Promise.resolve(one.head),
      manifestPathsAt: () => failing(() => Object.keys(one.files).sort()),
      readFileAt: ({ path }) =>
        failing(() => {
          const text = one.files[path];
          return text === undefined
            ? { kind: 'not_found' as const }
            : { kind: 'read' as const, text };
        }),
      readPullRequest: (number) => {
        calls.push('readPullRequest');
        return failing(() => one.pullRequests?.[number] ?? null);
      },
    };
  }

  return fake;
}
