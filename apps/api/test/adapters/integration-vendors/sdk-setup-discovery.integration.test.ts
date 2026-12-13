import { generateKeyPairSync } from 'node:crypto';

import type { DatabaseRuntime } from '@agentrail/db';
import { afterEach, expect, it } from 'vitest';

import { createGithubSdkSetup } from '../../../src/adapters/integration-vendors/github-sdk-setup.js';
import { createSdkSetupDiscovery } from '../../../src/modules/sdk-setup/index.js';
import {
  capturedAnswer,
  closeVendorServers,
  serveVendorAnswers,
  type CapturedAnswer,
} from '../../support/vendor-answers.js';

/**
 * Discovery of a monorepo too large for one tree answer:
 * GitHub's adapter over real
 * HTTP to a local server, then the pure parse. The installation read is the
 * captured read-only one; the rest is synthetic, written from GitHub's REST
 * reference, since no truncated tree has been captured yet.
 */

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const REPO = '/repos/example-org/platform';
const answer = (status: number, body: unknown): CapturedAnswer => ({
  status,
  headers: { 'content-type': 'application/json' },
  body,
});
const tree = (
  entries: [path: string, type: 'blob' | 'tree', sha?: string][],
  truncated = false,
) =>
  answer(200, {
    sha: 'unused',
    tree: entries.map(([path, type, sha = `${path}-sha`]) => ({
      path,
      type,
      sha,
    })),
    truncated,
  });

/** Discovery's read never touches the database: anything that does fails loudly. */
const noDatabase = new Proxy(
  {},
  {
    get: () => {
      throw new Error('discovery read the database');
    },
  },
) as DatabaseRuntime['db'];

afterEach(closeVendorServers);

// Fails if the walk stops at the root or ignores `truncated: true`, so a
// monorepo collapses into one service or loses nested ones.
it("finds every nested app of a monorepo GitHub's tree answer truncates", async () => {
  const server = await serveVendorAnswers({
    'GET /app/installations/1000': capturedAnswer('github', 'installation'),
    'POST /app/installations/1000/access_tokens': answer(201, {
      token: 'synthetic-installation-token',
      expires_at: '2026-11-29T13:00:00Z',
      repositories: [
        {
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
        },
      ],
    }),
    [`GET ${REPO}/git/ref/heads/main`]: answer(200, { object: { sha: 'c0' } }),
    // The root is too large for one answer, and so is `apps`.
    [`GET ${REPO}/git/trees/c0?recursive=1`]: tree(
      [['package.json', 'blob']],
      true,
    ),
    [`GET ${REPO}/git/trees/c0`]: tree([
      ['package.json', 'blob'],
      ['pnpm-workspace.yaml', 'blob'],
      ['apps', 'tree', 't-apps'],
      ['packages', 'tree', 't-packages'],
    ]),
    [`GET ${REPO}/git/trees/t-apps?recursive=1`]: tree(
      [['dashboard', 'tree', 't-dashboard']],
      true,
    ),
    [`GET ${REPO}/git/trees/t-apps`]: tree([
      ['dashboard', 'tree', 't-dashboard'],
      ['docs', 'tree', 't-docs'],
      ['api', 'tree', 't-api'],
    ]),
    [`GET ${REPO}/git/trees/t-dashboard?recursive=1`]: tree([
      ['package.json', 'blob'],
      ['next.config.ts', 'blob'],
      ['src', 'tree'],
      ['src/middleware.ts', 'blob'],
    ]),
    [`GET ${REPO}/git/trees/t-docs?recursive=1`]: tree([
      ['package.json', 'blob'],
    ]),
    [`GET ${REPO}/git/trees/t-api?recursive=1`]: tree([
      ['package.json', 'blob'],
    ]),
    [`GET ${REPO}/git/trees/t-packages?recursive=1`]: tree([
      ['cli', 'tree'],
      ['cli/package.json', 'blob'],
      ['cli/Cargo.toml', 'blob'],
    ]),
    // The contents API's raw answer is the file itself.
    [`GET ${REPO}/contents/package.json`]: answer(200, {
      name: 'platform',
      private: true,
      devDependencies: { turbo: '2.0.0' },
    }),
    [`GET ${REPO}/contents/apps/dashboard/package.json`]: answer(200, {
      name: 'dashboard',
      dependencies: { next: '16.0.0', 'agentrail-browser': '^0.4.0' },
    }),
    [`GET ${REPO}/contents/apps/docs/package.json`]: answer(200, {
      name: 'docs',
      dependencies: { astro: '5.0.0' },
    }),
    [`GET ${REPO}/contents/apps/api/package.json`]: answer(200, {
      name: 'api',
      dependencies: { fastify: '5.0.0' },
    }),
    [`GET ${REPO}/contents/packages/cli/package.json`]: answer(200, {
      name: 'platform-cli',
      bin: { platform: 'dist/cli.js' },
      dependencies: { commander: '14.0.0' },
    }),
  });
  const discovery = createSdkSetupDiscovery({
    database: noDatabase,
    github: createGithubSdkSetup({
      clientId: 'github-client-id',
      privateKey,
      requestTimeoutMs: 5_000,
      apiBaseUrl: server.baseUrl,
    }),
    snapshots: undefined,
    setup: { enabled: true, organizationIds: null },
  });

  const read = await discovery.read(
    {
      schemaVersion: 1,
      orgId: '01a1f000-0000-7000-8000-000000000a01',
      workspaceId: '01a1f000-0000-7000-8000-000000000a02',
      planRepositoryId: '01a1f000-0000-7000-8000-000000000a03',
      requestId: '01a1f000-0000-7000-8000-000000000a04',
    },
    {
      installationId: '1000',
      githubRepositoryId: 1003,
      discoveredCommit: null,
    },
    (problem) => {
      throw problem.error;
    },
  );

  if (read.kind !== 'found') throw new Error(`not found: ${read.kind}`);
  expect(
    read.services.map((service) => [
      service.appPath,
      service.kind,
      service.serviceName,
      service.existingSdk,
    ]),
  ).toEqual([
    ['apps/api', 'server', 'api', null],
    ['apps/dashboard', 'browser', 'dashboard', 'agentrail-browser'],
    ['apps/dashboard', 'edge', 'dashboard', null],
    ['apps/dashboard', 'server', 'dashboard', null],
    ['apps/docs', 'browser', 'docs', null],
    ['packages/cli', 'cli', 'platform-cli', null],
  ]);
  expect(read.unsupportedManifests).toEqual(['packages/cli/Cargo.toml']);
  expect(read.commit).toBe('c0');
  // The read-only installation: no deployment was asked for.
  expect(read.deploymentsRead).toBe(false);
  const asked = server.received.map((request) => request.path ?? '');
  expect(asked.filter((path) => path.includes('/deployments'))).toEqual([]);
});
