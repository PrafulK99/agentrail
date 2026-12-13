import { generateKeyPairSync } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createGithubPullRequests,
  createGithubSourceReader,
} from '../../../src/adapters/integration-vendors/github.js';
import { createGithubSdkSetup } from '../../../src/adapters/integration-vendors/github-sdk-setup.js';
import {
  GithubRateLimitedError,
  GithubTreeTooLargeError,
  IntegrationReadRejectedError,
  type GithubSdkSetup,
  type GithubSetupPublisher,
} from '../../../src/ports/integration-vendor.js';
import {
  capturedAnswer,
  closeVendorServers,
  serveVendorAnswers,
  type CapturedAnswer,
} from '../../support/vendor-answers.js';

/**
 * SDK setup's calls to GitHub over real HTTP to a local server:
 * the point is the
 * requests sent and how each answer is read. The installation read is the
 * one captured on the local stack (`fixtures/github/README.md`), a
 * read-only installation. Every other answer is synthetic, written from
 * GitHub's REST reference, because no app with write access exists yet to
 * capture from (`provider-fixture`). Normal CI never calls GitHub.
 */

/** The app signs its own token; a throwaway key stands in for the real one. */
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const config = (baseUrl: string) => ({
  clientId: 'github-client-id',
  privateKey,
  requestTimeoutMs: 5_000,
  apiBaseUrl: baseUrl,
});
const setup = (baseUrl: string) => createGithubSdkSetup(config(baseUrl));

const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): CapturedAnswer => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body,
});

const ref = { installationId: '1000', repositoryId: 1003 };
const MINT = 'POST /app/installations/1000/access_tokens';
const REPO = '/repos/example-org/platform';

/** Synthetic: a repository as GitHub's answers list one, trimmed. */
const platform = {
  id: 1003,
  name: 'platform',
  full_name: 'example-org/platform',
  owner: { login: 'example-org' },
  private: true,
  default_branch: 'main',
  html_url: 'https://github.example.com/example-org/platform',
  archived: false,
  fork: false,
  pushed_at: '2026-11-27T10:00:00Z',
  clone_url: 'https://github.example.com/example-org/platform.git',
};

/** Synthetic: the 201 of a token minted for named repositories. */
const minted = (repositories: unknown[] = [platform]) =>
  json(201, {
    token: 'synthetic-installation-token',
    expires_at: '2026-11-28T13:00:00Z',
    repository_selection: 'selected',
    repositories,
  });

/** GitHub opening one repository: a token scoped to it, listing it. */
function repositoryAnswers(more: Record<string, CapturedAnswer> = {}) {
  return serveVendorAnswers({ [MINT]: minted(), ...more });
}

/** The captured installation read, its fields replaced: synthetic rows. */
function installation(body: Record<string, unknown>): CapturedAnswer {
  const captured = capturedAnswer('github', 'installation');
  return { ...captured, body: { ...(captured.body as object), ...body } };
}

async function opened<Api>(
  opening: Promise<{ kind: 'opened'; api: Api } | { kind: 'refused' }>,
): Promise<Api> {
  const answer = await opening;
  if (answer.kind !== 'opened') throw new Error(`not opened: ${answer.kind}`);
  return answer.api;
}

const publisher = (baseUrl: string): Promise<GithubSetupPublisher> =>
  opened(setup(baseUrl).openForPublishing(ref));

afterEach(closeVendorServers);

describe('what SDK setup may do in an installation (HLD §4.1)', () => {
  // Fails if someone reads Cloud from Contents write alone or from any
  // write, lets `write` fall short of `read`, or reads deployment hosts
  // without Deployments read or lists environments without Actions read.
  it.each([
    [
      'the captured read-only installation',
      capturedAnswer('github', 'installation'),
      {
        readCode: true,
        openPullRequests: false,
        readDeployments: false,
        listEnvironments: false,
      },
    ],
    [
      'contents and pull requests write',
      installation({
        permissions: { contents: 'write', pull_requests: 'write' },
      }),
      {
        readCode: true,
        openPullRequests: true,
        readDeployments: false,
        listEnvironments: false,
      },
    ],
    [
      'contents write without pull requests write',
      installation({
        permissions: { contents: 'write', pull_requests: 'read' },
      }),
      {
        readCode: true,
        openPullRequests: false,
        readDeployments: false,
        listEnvironments: false,
      },
    ],
    [
      'deployments read alone',
      installation({ permissions: { metadata: 'read', deployments: 'read' } }),
      {
        readCode: false,
        openPullRequests: false,
        readDeployments: true,
        listEnvironments: false,
      },
    ],
    [
      'deployments and actions read',
      installation({ permissions: { deployments: 'read', actions: 'read' } }),
      {
        readCode: false,
        openPullRequests: false,
        readDeployments: true,
        listEnvironments: true,
      },
    ],
  ])('reads %s permission by permission', async (_what, answer, expected) => {
    const server = await serveVendorAnswers({
      'GET /app/installations/1000': answer,
    });

    await expect(
      setup(server.baseUrl).installationAccess('1000'),
    ).resolves.toMatchObject({
      kind: 'found',
      paused: false,
      settingsUrl: 'https://vendor.example/synthetic',
      capabilities: expected,
    });
  });

  // Fails if someone throws on an app removed, so the page fails instead of
  // offering Connect, or reads a suspended installation as working.
  it('answers gone for an app removed, and paused for one suspended', async () => {
    const removed = await serveVendorAnswers({
      'GET /app/installations/1000': json(404, { message: 'Not Found' }),
    });
    await expect(
      setup(removed.baseUrl).installationAccess('1000'),
    ).resolves.toEqual({ kind: 'gone' });

    const suspended = await serveVendorAnswers({
      'GET /app/installations/1000': installation({
        suspended_at: '2026-11-28T09:00:00Z',
      }),
    });
    await expect(
      setup(suspended.baseUrl).installationAccess('1000'),
    ).resolves.toMatchObject({ kind: 'found', paused: true });
  });

  // Fails if someone lets the app token's own rate limit fail the probe or
  // a refusal's reason for good instead of waiting the time GitHub names.
  it.each([
    [
      'the probe',
      (github: GithubSdkSetup) => github.installationAccess('1000'),
      {},
    ],
    [
      "a refusal's reason",
      (github: GithubSdkSetup) => github.openForReading(ref),
      {
        [MINT]: json(422, {
          message:
            'There is at least one repository that does not exist or is not accessible to the parent installation.',
        }),
      },
    ],
  ])(
    "waits out the app token's rate limit on %s",
    async (_what, read, more) => {
      const server = await serveVendorAnswers({
        'GET /app/installations/1000': json(
          403,
          { message: 'You have exceeded a secondary rate limit.' },
          { 'retry-after': '30' },
        ),
        ...more,
      });

      const reading = read(setup(server.baseUrl));

      await expect(reading).rejects.toBeInstanceOf(GithubRateLimitedError);
      await expect(reading).rejects.toMatchObject({ retryAfter: '30' });
    },
  );
});

describe('a token for one repository and one step (HLD §5, §8)', () => {
  // Fails if someone drops `repository_ids`, so a step's token reaches every
  // repository of the installation, or asks one step for another's access,
  // `workflows` included.
  it.each([
    [
      'discovery',
      (github: GithubSdkSetup) => github.openForReading(ref),
      { metadata: 'read', contents: 'read' },
    ],
    [
      'the clone',
      (github: GithubSdkSetup) => github.mintCloneToken(ref),
      { metadata: 'read', contents: 'read' },
    ],
    [
      'deployment hosts',
      (github: GithubSdkSetup) => github.openForDeployments(ref),
      { metadata: 'read', deployments: 'read' },
    ],
    [
      'every environment',
      (github: GithubSdkSetup) => github.openForEnvironments(ref),
      { metadata: 'read', deployments: 'read', actions: 'read' },
    ],
    [
      'the publish',
      (github: GithubSdkSetup) => github.openForPublishing(ref),
      { metadata: 'read', contents: 'write', pull_requests: 'write' },
    ],
  ])(
    'asks for the access %s needs and nothing more',
    async (_step, open, permissions) => {
      const server = await repositoryAnswers();

      await expect(open(setup(server.baseUrl))).resolves.toMatchObject({
        repository: { id: 1003, owner: 'example-org', name: 'platform' },
      });
      expect(JSON.parse(server.received[0]?.body ?? '')).toEqual({
        repository_ids: [1003],
        permissions,
      });
      // An open that works reads nothing else: not the installation, not
      // the repository list.
      expect(server.received).toHaveLength(1);
    },
  );

  // Fails if someone gives the existing callers the scoped body: PR checks
  // would lose Checks write, which a token asks for only when named.
  it("leaves PR checks' token holding the whole installation, as before", async () => {
    const server = await repositoryAnswers();

    await createGithubPullRequests({
      ...config(server.baseUrl),
      appId: '1002',
      slug: 'agentrail-test',
    }).openInstallation('1000');

    expect(server.received[0]).toMatchObject({ method: 'POST', body: '' });
  });

  const notGranted = json(422, {
    message: 'The permissions requested are not granted to this installation.',
  });
  const notHeld = json(422, {
    message:
      'There is at least one repository that does not exist or is not accessible to the parent installation.',
  });

  // Fails if someone throws on a refused mint, so a read-only
  // installation's start fails instead of offering the Local Runner; or
  // calls a refusal the repository gone when the installation is removed,
  // paused, short of a permission, or refusing by policy (an IP allowlist's
  // 403 would hide a working repository); or lets `write` fall short of
  // `read`; or skips the clone's classification.
  it.each([
    [
      'the app removed',
      (github: GithubSdkSetup) => github.openForReading(ref),
      json(404, { message: 'Not Found' }),
      json(404, { message: 'Not Found' }),
      'installation_gone',
    ],
    [
      'the installation suspended',
      (github: GithubSdkSetup) => github.openForReading(ref),
      json(403, { message: 'This installation has been suspended' }),
      installation({ suspended_at: '2026-11-28T09:00:00Z' }),
      'installation_paused',
    ],
    [
      'write access never approved',
      (github: GithubSdkSetup) => github.openForPublishing(ref),
      notGranted,
      capturedAnswer('github', 'installation'),
      'permissions_missing',
    ],
    [
      'a repository the installation no longer holds',
      (github: GithubSdkSetup) => github.openForReading(ref),
      notHeld,
      capturedAnswer('github', 'installation'),
      'repository_gone',
    ],
    [
      'a repository gone from an installation that may write',
      (github: GithubSdkSetup) => github.openForReading(ref),
      notHeld,
      installation({
        permissions: { metadata: 'read', contents: 'write' },
      }),
      'repository_gone',
    ],
    [
      "an organization's IP allowlist",
      (github: GithubSdkSetup) => github.openForReading(ref),
      json(403, {
        message:
          'Although you appear to have the correct authorization credentials, the organization has an IP allow list enabled.',
      }),
      capturedAnswer('github', 'installation'),
      'other',
    ],
    [
      'a 404 from a live installation',
      (github: GithubSdkSetup) => github.openForReading(ref),
      json(404, { message: 'Not Found' }),
      capturedAnswer('github', 'installation'),
      'other',
    ],
    [
      'the clone of a repository gone',
      (github: GithubSdkSetup) => github.mintCloneToken(ref),
      notHeld,
      capturedAnswer('github', 'installation'),
      'repository_gone',
    ],
  ])(
    'says why a token was refused: %s',
    async (_what, open, mintAnswer, installationAnswer, reason) => {
      const server = await serveVendorAnswers({
        [MINT]: mintAnswer,
        'GET /app/installations/1000': installationAnswer,
      });

      const refused = await open(setup(server.baseUrl));

      expect(refused).toMatchObject({
        kind: 'refused',
        reason,
        status: mintAnswer.status,
      });
      expect(refused).toHaveProperty(
        'message',
        expect.stringContaining('GitHub answered'),
      );
    },
  );

  // Fails if someone reads the repository by another call or by the name
  // the caller once had, so a rename since the plan reads the old one; or
  // takes an answer that lists another repository as this one.
  it("reads the repository from the token's own answer, so a rename is followed", async () => {
    const renamed = await serveVendorAnswers({
      [MINT]: minted([{ ...platform, name: 'platform-2' }]),
      [`GET ${REPO}-2/git/ref/heads/main`]: json(200, {
        object: { sha: 'c0' },
      }),
    });
    const reader = await opened(setup(renamed.baseUrl).openForReading(ref));
    await expect(reader.branchHead('main')).resolves.toBe('c0');
    expect(renamed.received.map((request) => request.path)).toEqual([
      '/app/installations/1000/access_tokens',
      `${REPO}-2/git/ref/heads/main`,
    ]);

    const another = await serveVendorAnswers({
      [MINT]: minted([{ ...platform, id: 1009 }]),
    });
    await expect(
      setup(another.baseUrl).openForReading(ref),
    ).rejects.toBeInstanceOf(IntegrationReadRejectedError);
  });

  // Fails if someone reads only the mint's `repositories`, which GitHub's
  // schema does not mark required, so an answer without it fails the open.
  it("reads the token's own repository list when the mint's answer has none", async () => {
    const server = await serveVendorAnswers({
      [MINT]: json(201, {
        token: 'synthetic-installation-token',
        expires_at: '2026-11-28T13:00:00Z',
      }),
      'GET /installation/repositories': json(200, {
        total_count: 1,
        repositories: [platform],
      }),
    });

    await expect(
      setup(server.baseUrl).openForReading(ref),
    ).resolves.toMatchObject({
      kind: 'opened',
      repository: { id: 1003, name: 'platform' },
    });
    expect(server.received.map((request) => request.path)).toEqual([
      '/app/installations/1000/access_tokens',
      '/installation/repositories?per_page=100&page=1',
    ]);
  });

  // Fails if someone drops a field the runner's clone needs, or hands it a
  // clone address holding the token.
  it('mints the clone token with what the runner needs to clone and give it up', async () => {
    const server = await repositoryAnswers();

    await expect(setup(server.baseUrl).mintCloneToken(ref)).resolves.toEqual({
      kind: 'minted',
      token: 'synthetic-installation-token',
      expiresAt: '2026-11-28T13:00:00Z',
      repository: {
        id: 1003,
        owner: 'example-org',
        name: 'platform',
        private: true,
        defaultBranch: 'main',
        htmlUrl: 'https://github.example.com/example-org/platform',
        archived: false,
        fork: false,
        pushedAt: '2026-11-27T10:00:00Z',
      },
      cloneUrl: 'https://github.example.com/example-org/platform.git',
      revokeUrl: `${server.baseUrl}installation/token`,
    });
  });
});

describe('finding the manifests (HLD §5)', () => {
  const tree = (
    entries: [path: string, type: 'blob' | 'tree', sha?: string][],
    truncated = false,
  ) =>
    json(200, {
      sha: 'unused',
      tree: entries.map(([path, type, sha = `${path}-sha`]) => ({
        path,
        type,
        sha,
      })),
      truncated,
    });

  // Fails if someone ignores `truncated: true`, stops at the root, reads a
  // folder GitHub answered whole one level at a time (a request per
  // folder), or walks into a skipped folder.
  it('reads each folder whole, and a level down only where GitHub truncates', async () => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/git/trees/c0?recursive=1`]: tree(
        [['package.json', 'blob']],
        true,
      ),
      [`GET ${REPO}/git/trees/c0`]: tree([
        ['package.json', 'blob'],
        ['pnpm-workspace.yaml', 'blob'],
        ['README.md', 'blob'],
        ['apps', 'tree', 't-apps'],
        ['packages', 'tree', 't-packages'],
        ['node_modules', 'tree', 't-node-modules'],
        ['dist', 'tree', 't-dist'],
      ]),
      // `apps` is too large for one answer too.
      [`GET ${REPO}/git/trees/t-apps?recursive=1`]: tree(
        [['dashboard', 'tree', 't-dashboard']],
        true,
      ),
      [`GET ${REPO}/git/trees/t-apps`]: tree([
        ['dashboard', 'tree', 't-dashboard'],
        ['api', 'tree', 't-api'],
      ]),
      [`GET ${REPO}/git/trees/t-dashboard?recursive=1`]: tree([
        ['package.json', 'blob'],
        ['next.config.ts', 'blob'],
        ['src', 'tree'],
        ['src/middleware.ts', 'blob'],
        ['src/page.tsx', 'blob'],
        ['node_modules/next/package.json', 'blob'],
      ]),
      [`GET ${REPO}/git/trees/t-api?recursive=1`]: tree([
        ['package.json', 'blob'],
        ['server.ts', 'blob'],
      ]),
      [`GET ${REPO}/git/trees/t-packages?recursive=1`]: tree([
        ['cli', 'tree'],
        ['cli/package.json', 'blob'],
        ['cli/Cargo.toml', 'blob'],
      ]),
    });
    const reader = await opened(setup(server.baseUrl).openForReading(ref));

    await expect(reader.manifestPathsAt('c0')).resolves.toEqual([
      'apps/api/package.json',
      'apps/dashboard/next.config.ts',
      'apps/dashboard/package.json',
      'apps/dashboard/src/middleware.ts',
      'package.json',
      'packages/cli/Cargo.toml',
      'packages/cli/package.json',
      'pnpm-workspace.yaml',
    ]);
    const asked = server.received.map((request) => request.path);
    expect(asked).not.toContainEqual(
      expect.stringMatching(/t-node-modules|t-dist/u),
    );
    expect(asked).not.toContain(`${REPO}/git/trees/t-dashboard`);
  });

  // Fails if someone keeps a manifest from inside a skipped folder of a
  // whole answer: an installed package would read as a service.
  it('leaves out skipped folders from a whole tree', async () => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/git/trees/c0?recursive=1`]: tree([
        ['apps/web/package.json', 'blob'],
        ['apps/web/node_modules/next/package.json', 'blob'],
        ['dist/package.json', 'blob'],
        ['services/worker/vendor/example.com/lib/go.mod', 'blob'],
        ['services/worker/go.mod', 'blob'],
      ]),
    });
    const reader = await opened(setup(server.baseUrl).openForReading(ref));

    await expect(reader.manifestPathsAt('c0')).resolves.toEqual([
      'apps/web/package.json',
      'services/worker/go.mod',
    ]);
  });

  // Fails if someone drops the ceiling, so one repository's walk can spend
  // the installation's hourly budget, or answers the paths found so far, or
  // ignores a folder GitHub could not list whole: either way a nested app
  // would be missed without a word.
  it.each([
    [
      'more reads than one walk may make',
      // 1,000 folders that share one tree: 1,002 reads in all.
      tree(
        Array.from({ length: 1_000 }, (_, at): [string, 'tree', string] => [
          `package-${String(at)}`,
          'tree',
          't-same',
        ]),
      ),
    ],
    [
      'a folder too large for GitHub to list',
      tree([['apps', 'tree', 't-apps']], true),
    ],
  ])(
    'fails rather than answer part of a tree needing %s',
    async (_what, level) => {
      const server = await repositoryAnswers({
        [`GET ${REPO}/git/trees/c0?recursive=1`]: tree([], true),
        [`GET ${REPO}/git/trees/c0`]: level,
        [`GET ${REPO}/git/trees/t-same?recursive=1`]: tree([
          ['package.json', 'blob'],
        ]),
      });
      const reader = await opened(setup(server.baseUrl).openForReading(ref));

      await expect(reader.manifestPathsAt('c0')).rejects.toBeInstanceOf(
        GithubTreeTooLargeError,
      );
    },
  );
});

describe('deployment hosts (HLD §5)', () => {
  const status = (state: string, url: string | null) =>
    json(200, [{ state, environment_url: url }]);

  // Fails if someone filters the listing by an environment (Deployments read
  // alone cannot list them), drops the caller's predicate, stops at an
  // environment's newest deployment when it is not live, or takes an empty
  // address (GitHub's default) as a host.
  it("finds each kept environment's newest live deployment in one listing", async () => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/deployments?per_page=100`]: json(200, [
        { id: 31, sha: 'd31', environment: 'Production' },
        { id: 32, sha: 'd32', environment: 'Preview' },
        { id: 33, sha: 'd33', environment: 'Production – web' },
        { id: 34, sha: 'd34', environment: 'Production' },
        { id: 35, sha: 'd35', environment: 'Production – web' },
        { id: 36, sha: 'd36', environment: 'Production – docs' },
      ]),
      [`GET ${REPO}/deployments/31/statuses`]: status('failure', null),
      [`GET ${REPO}/deployments/33/statuses`]: status('success', ''),
      [`GET ${REPO}/deployments/34/statuses`]: status(
        'success',
        'https://www.example.com',
      ),
      [`GET ${REPO}/deployments/35/statuses`]: status(
        'success',
        'https://app.example.com',
      ),
      [`GET ${REPO}/deployments/36/statuses`]: status('success', null),
    });
    const deployments = await opened(
      setup(server.baseUrl).openForDeployments(ref),
    );

    await expect(
      deployments.newestLiveDeployments((environment) =>
        environment.startsWith('Production'),
      ),
    ).resolves.toEqual([
      {
        id: 34,
        sha: 'd34',
        environment: 'Production',
        state: 'success',
        environmentUrl: 'https://www.example.com',
      },
      {
        id: 35,
        sha: 'd35',
        environment: 'Production – web',
        state: 'success',
        environmentUrl: 'https://app.example.com',
      },
    ]);
    expect(server.received.map((request) => request.path)).not.toContain(
      `${REPO}/deployments/32/statuses?per_page=1`,
    );
  });

  // Fails if someone breaks the environment list or the per-environment
  // read Actions read allows, or takes an empty address as a host there.
  it('lists the environments and reads one, with Actions read too', async () => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/environments`]: json(200, {
        environments: [{ name: 'Production' }, { name: 'Preview' }],
      }),
      [`GET ${REPO}/deployments?environment=Production&per_page=100&page=1`]:
        json(200, [
          { id: 41, sha: 'd41', environment: 'Production' },
          { id: 42, sha: 'd42', environment: 'Production' },
        ]),
      [`GET ${REPO}/deployments/41/statuses`]: status('success', ''),
      [`GET ${REPO}/deployments/42/statuses`]: status(
        'success',
        'https://www.example.com',
      ),
    });
    const environments = await opened(
      setup(server.baseUrl).openForEnvironments(ref),
    );

    await expect(environments.listEnvironments()).resolves.toEqual([
      'Production',
      'Preview',
    ]);
    await expect(
      environments.newestLiveDeployment('Production'),
    ).resolves.toMatchObject({
      id: 42,
      environmentUrl: 'https://www.example.com',
    });
  });
});

/** Synthetic: a pull request as GitHub's REST answers one, trimmed. */
const pull = (overrides: Record<string, unknown> = {}) => ({
  number: 12,
  html_url: 'https://github.example.com/example-org/platform/pull/12',
  state: 'open',
  merged_at: null,
  draft: false,
  updated_at: '2026-11-28T12:00:00Z',
  head: { ref: 'agentrail/sdk-setup-abc', sha: 'c9' },
  ...overrides,
});

describe('pull requests (HLD §10)', () => {
  // Fails if someone opens a draft, or leaves `draft` out for GitHub's
  // default to decide (D2).
  it('opens a pull request ready for review', async () => {
    const server = await repositoryAnswers({
      [`POST ${REPO}/pulls`]: json(201, pull()),
    });
    const github = await publisher(server.baseUrl);

    await expect(
      github.openPullRequest({
        title: 'Set up Agentrail',
        body: 'The services and their checks.',
        head: 'agentrail/sdk-setup-abc',
        base: 'main',
      }),
    ).resolves.toEqual({
      number: 12,
      url: 'https://github.example.com/example-org/platform/pull/12',
      state: 'open',
      updatedAt: '2026-11-28T12:00:00Z',
      headRef: 'agentrail/sdk-setup-abc',
      headSha: 'c9',
    });
    expect(JSON.parse(server.received.at(-1)?.body ?? '')).toEqual({
      title: 'Set up Agentrail',
      body: 'The services and their checks.',
      head: 'agentrail/sdk-setup-abc',
      base: 'main',
      draft: false,
    });
  });

  // Fails if someone looks for the branch without the owner, so a fork's
  // branch of the same name could match, or offers the search on the
  // contents-read token, which GitHub refuses it: listing pull requests
  // needs Pull requests read (W2-N1).
  it("finds the open pull request from this repository's own branch, with the publish token only", async () => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/pulls?state=open&head=example-org%3Aagentrail%2Fsdk-setup-abc`]:
        json(200, [pull()]),
    });
    const github = await publisher(server.baseUrl);
    await expect(
      github.findOpenPullRequest('agentrail/sdk-setup-abc'),
    ).resolves.toMatchObject({ number: 12, state: 'open' });

    const reader = await opened(setup(server.baseUrl).openForReading(ref));
    // @ts-expect-error -- the contents-read token cannot list pull requests
    expect(reader.findOpenPullRequest).toBeUndefined();
  });

  // Fails if someone reads a closed pull request as merged or the reverse,
  // or fails on a number the repository does not have.
  it.each([
    [pull({ state: 'closed', merged_at: '2026-11-28T12:00:00Z' }), 'merged'],
    [pull({ state: 'closed' }), 'closed'],
    [pull(), 'open'],
  ])('reads where a pull request stands: %#', async (answer, state) => {
    const server = await repositoryAnswers({
      [`GET ${REPO}/pulls/12`]: json(200, answer),
    });
    const reader = await opened(setup(server.baseUrl).openForReading(ref));

    await expect(reader.readPullRequest(12)).resolves.toMatchObject({ state });
    await expect(reader.readPullRequest(13)).resolves.toBeNull();
  });
});

describe('the push (HLD §4.4, §7)', () => {
  const BRANCH = `GET ${REPO}/git/ref/heads/agentrail/sdk-setup-abc`;
  const MOVE = `PATCH ${REPO}/git/refs/heads/agentrail/sdk-setup-abc`;

  // Fails if someone reads a branch that is not there, or a repository with
  // no commits yet, as GitHub failing.
  it.each([
    ['no such branch', 404, { message: 'Not Found' }],
    [
      'a repository with no commits',
      409,
      { message: 'Git Repository is empty.' },
    ],
  ])('reads %s as no head', async (_what, statusCode, body) => {
    const server = await repositoryAnswers({
      [BRANCH]: json(statusCode, body),
    });
    const reader = await opened(setup(server.baseUrl).openForReading(ref));

    await expect(reader.branchHead('agentrail/sdk-setup-abc')).resolves.toBe(
      null,
    );
  });

  // Fails if someone sends a file as text (a binary would not survive),
  // drops the base tree (every other file would be deleted), or chains a
  // commit onto anything but its parent.
  it('writes a blob, a tree on its base and a commit on its parent', async () => {
    const server = await repositoryAnswers({
      [`POST ${REPO}/git/blobs`]: json(201, { sha: 'b1' }),
      [`POST ${REPO}/git/trees`]: json(201, { sha: 't1' }),
      [`POST ${REPO}/git/commits`]: json(201, { sha: 'c1' }),
    });
    const github = await publisher(server.baseUrl);

    const blob = await github.createBlob(Buffer.from([0, 255, 1]));
    const tree = await github.createTree({
      baseTree: 't0',
      changes: [
        { path: 'apps/web/agentrail.ts', mode: '100644', blob },
        { path: 'apps/web/old.ts', deleted: true },
      ],
    });
    const commit = await github.createCommit({
      message: 'Add agentrail-browser',
      tree,
      parent: 'c0',
    });

    expect(commit).toBe('c1');
    expect(
      server.received
        .slice(1)
        .map((request) => JSON.parse(request.body) as unknown),
    ).toEqual([
      { content: 'AP8B', encoding: 'base64' },
      {
        base_tree: 't0',
        tree: [
          {
            path: 'apps/web/agentrail.ts',
            mode: '100644',
            type: 'blob',
            sha: 'b1',
          },
          { path: 'apps/web/old.ts', mode: '100644', type: 'blob', sha: null },
        ],
      },
      { message: 'Add agentrail-browser', tree: 't1', parents: ['c0'] },
    ]);
  });

  // Fails if someone moves the branch without reading it again, or without
  // comparing what it read: a person's push since the caller's read would
  // be overwritten (R5); or moves it again when a retry finds it already at
  // the commit; or reads a deleted branch as Agentrail's own.
  it.each([
    [
      'still at the head read',
      { object: { sha: 'c0' } },
      { kind: 'set' },
      true,
    ],
    [
      'pushed to by a person',
      { object: { sha: 'person' } },
      { kind: 'head_changed', head: 'person' },
      false,
    ],
    [
      'already at the commit',
      { object: { sha: 'c1' } },
      { kind: 'set' },
      false,
    ],
    ['deleted', null, { kind: 'head_changed', head: null }, false],
  ])(
    'moves a branch %s only from the head read again just before the move',
    async (_what, head, expected, moved) => {
      const server = await repositoryAnswers({
        [BRANCH]:
          head === null ? json(404, { message: 'Not Found' }) : json(200, head),
        [MOVE]: json(200, { object: { sha: 'c1' } }),
      });

      await expect(
        (await publisher(server.baseUrl)).setBranch({
          branch: 'agentrail/sdk-setup-abc',
          commit: 'c1',
          from: 'c0',
        }),
      ).resolves.toEqual(expected);
      const patches = server.received.filter(
        (request) => request.method === 'PATCH',
      );
      expect(patches).toEqual(
        moved
          ? [
              expect.objectContaining({
                body: JSON.stringify({ sha: 'c1', force: true }),
              }),
            ]
          : [],
      );
    },
  );

  // Fails if someone fails a create GitHub refuses as existing, so a retry
  // after a lost answer fails its own publish, or takes someone else's
  // branch of that name as its own; or answers a refused create whose
  // branch is not there at all as if it had worked.
  it.each([
    [
      'its own earlier create',
      json(200, { object: { sha: 'c1' } }),
      { kind: 'set' },
    ],
    [
      "someone else's branch",
      json(200, { object: { sha: 'person' } }),
      { kind: 'head_changed', head: 'person' },
    ],
    ['no branch at all', json(404, { message: 'Not Found' }), null],
  ])('hears a refused create as %s', async (_what, branch, expected) => {
    const server = await repositoryAnswers({
      [`POST ${REPO}/git/refs`]: json(422, {
        message: 'Reference already exists',
      }),
      [BRANCH]: branch,
    });

    const created = (await publisher(server.baseUrl)).setBranch({
      branch: 'agentrail/sdk-setup-abc',
      commit: 'c1',
      from: null,
    });

    await (expected === null
      ? expect(created).rejects.toBeInstanceOf(IntegrationReadRejectedError)
      : expect(created).resolves.toEqual(expected));
    expect(JSON.parse(server.received[1]?.body ?? '')).toEqual({
      ref: 'refs/heads/agentrail/sdk-setup-abc',
      sha: 'c1',
    });
  });

  // Fails if someone lets a rate limit fail the publish for good instead of
  // waiting the time GitHub names, or waits on a 403 that is a refusal.
  it.each([
    [
      'retry-after',
      json(403, { message: 'Slow down.' }, { 'retry-after': '61' }),
      '61',
    ],
    [
      'no requests left until the reset',
      json(
        403,
        { message: 'API rate limit exceeded.' },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' },
      ),
      '2100-01-01T00:00:00.000Z',
    ],
    [
      'no requests left and no reset',
      json(
        403,
        { message: 'API rate limit exceeded.' },
        { 'x-ratelimit-remaining': '0' },
      ),
      '60',
    ],
    [
      'no requests left and a reset past any date',
      json(
        403,
        { message: 'API rate limit exceeded.' },
        {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '99999999999999999',
        },
      ),
      '60',
    ],
    ['a bare 429', json(429, { message: 'Too many requests.' }), '60'],
    [
      'a secondary limit named only in its message',
      json(403, {
        message:
          'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
      }),
      '60',
    ],
  ])(
    "waits out GitHub's limit on a write: %s",
    async (_what, answer, retryAfter) => {
      const server = await repositoryAnswers({
        [`POST ${REPO}/git/blobs`]: answer,
      });
      const write = (await publisher(server.baseUrl)).createBlob(
        Buffer.from('x'),
      );

      await expect(write).rejects.toBeInstanceOf(GithubRateLimitedError);
      await expect(write).rejects.toMatchObject({ retryAfter });
    },
  );

  // Fails if someone reads every 403 as a rate limit, so a permission GitHub
  // refuses is retried for ever, or lets the mint call a limited 403 a
  // refusal, so a busy minute sends the repository to the Local Runner.
  it('refuses for good on a 403 that is no rate limit, and waits on a mint GitHub limits', async () => {
    const refusing = await repositoryAnswers({
      [`POST ${REPO}/git/blobs`]: json(403, {
        message: 'Resource not accessible by integration',
      }),
    });
    const write = (await publisher(refusing.baseUrl)).createBlob(
      Buffer.from('x'),
    );
    await expect(write).rejects.toBeInstanceOf(IntegrationReadRejectedError);

    const limiting = await serveVendorAnswers({
      [MINT]: json(403, {
        message: 'You have exceeded a secondary rate limit.',
      }),
    });
    await expect(
      setup(limiting.baseUrl).openForPublishing(ref),
    ).rejects.toBeInstanceOf(GithubRateLimitedError);
  });
});

describe('the repository list (HLD §4.2)', () => {
  // Fails if someone drops the fields the setup page sorts and filters by,
  // or the numeric id everything is keyed on.
  it('lists each repository with its id, archived and fork flags and last push', async () => {
    const server = await serveVendorAnswers({
      [MINT]: json(201, { token: 'synthetic-installation-token' }),
      'GET /installation/repositories': json(200, {
        total_count: 1,
        repositories: [{ ...platform, archived: true, fork: true }],
      }),
    });

    const installation = await createGithubSourceReader(
      config(server.baseUrl),
    ).openInstallation('1000');

    await expect(installation.listRepositories()).resolves.toEqual([
      {
        id: 1003,
        owner: 'example-org',
        name: 'platform',
        private: true,
        defaultBranch: 'main',
        htmlUrl: 'https://github.example.com/example-org/platform',
        archived: true,
        fork: true,
        pushedAt: '2026-11-27T10:00:00Z',
      },
    ]);
  });

  // Fails if someone drops GitHub's guess at a repository's language: the
  // setup list suggests the likely repositories from it alone.
  it("lists each repository's language, or none", async () => {
    const server = await serveVendorAnswers({
      [MINT]: json(201, { token: 'synthetic-installation-token' }),
      'GET /installation/repositories': json(200, {
        total_count: 2,
        repositories: [
          { ...platform, language: 'TypeScript' },
          { ...platform, id: 1004, language: null },
        ],
      }),
    });

    const installation = await createGithubSourceReader(
      config(server.baseUrl),
    ).openInstallation('1000');

    const listed = await installation.listRepositories();
    expect(listed.map((repository) => repository.language)).toEqual([
      'TypeScript',
      null,
    ]);
  });
});
