import type { SdkSetupCommit } from '@agentrail/contracts';
import { SIMULATION_RUN_TOKEN_PREFIX } from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import {
  checkChange,
  type PublishCheck,
  type StoredFile,
} from '../../../src/modules/sdk-setup/domain/publish-filter.js';

/**
 * The publish filter, one table:
 * what the setup container left is refused before any GitHub write, whatever
 * the agent was told. Every value is synthetic.
 */

const HASH_KEY = 'synthetic-workspace-hash-key-0123456789abcdef';
/** The full shape `mintSourceSecret` gives a source secret. */
const SOURCE_SECRET = `ajs_${'Q'.repeat(43)}`;
/** A GitHub personal token's shape, which `findSecrets` knows. */
const FOUND_SECRET = `ghp_${'A1b2C3d4E5'.repeat(3)}abcdef`;

/** One commit writing each file, its blob named by its path. */
function commitOf(
  files: Readonly<Record<string, string | null>>,
  options: { readonly message?: string; readonly mode?: string } = {},
): SdkSetupCommit {
  return {
    message: options.message ?? 'Add agentrail-node traces',
    changes: Object.entries(files).map(([path, text]) =>
      text === null
        ? { path, mode: null, blob: null }
        : {
            path,
            mode: options.mode ?? '100644',
            blob: Buffer.from(path)
              .toString('hex')
              .padEnd(40, '0')
              .slice(0, 40),
          },
    ),
  };
}

function check(
  commits: readonly SdkSetupCommit[],
  options: {
    readonly folders?: readonly string[];
    readonly stored?: Readonly<Record<string, StoredFile>>;
  } = {},
): Promise<PublishCheck> {
  const texts = new Map<string, StoredFile>();
  for (const commit of commits)
    for (const { path, blob } of commit.changes)
      if (blob !== null) {
        const text = commits
          .flatMap((one) => one.changes)
          .find((change) => change.path === path);
        texts.set(
          blob,
          options.stored?.[path] ?? {
            kind: 'read',
            bytes: Buffer.from(text === undefined ? '' : `// ${path}\n`),
          },
        );
      }
  return checkChange({
    commits,
    folders: options.folders ?? ['apps/api'],
    hashKey: HASH_KEY,
    readFile: (blob) => Promise.resolve(texts.get(blob) ?? { kind: 'absent' }),
  });
}

const text = (value: string): StoredFile => ({
  kind: 'read',
  bytes: Buffer.from(value),
});

describe('the publish filter', () => {
  // Fails if someone drops or loosens a rule, so a change touching CI, an
  // environment file, git's own files, installed packages, a link or a
  // file outside the selected services reaches the pull request, whatever
  // its case, and a deletion too; reads a missing file as nothing to check;
  // or refuses what setup must write (an example environment file, the
  // root lockfile and workspace manifest, a deletion inside a service, an
  // executable file).
  it.each<
    [
      string,
      SdkSetupCommit[],
      { folders?: string[] } & { stored?: Record<string, StoredFile> },
      PublishCheck['kind'],
      string?,
    ]
  >([
    [
      'a workflow',
      [commitOf({ '.github/workflows/ci.yml': 'on: push' })],
      {},
      'refused_change',
      'ci',
    ],
    [
      'a composite action',
      [commitOf({ '.github/actions/setup/action.yml': 'x' })],
      {},
      'refused_change',
      'ci',
    ],
    [
      "GitLab's CI file",
      [commitOf({ '.gitlab-ci.yml': 'x' })],
      {},
      'refused_change',
      'ci',
    ],
    [
      'an environment file',
      [commitOf({ 'apps/api/.env': 'X=1' })],
      {},
      'refused_change',
      'environment_file',
    ],
    [
      "an environment's own file",
      [commitOf({ 'apps/api/.env.production': 'X=1' })],
      {},
      'refused_change',
      'environment_file',
    ],
    [
      "git's own files",
      [commitOf({ 'apps/api/.git/config': 'x' })],
      {},
      'refused_change',
      'git',
    ],
    [
      'installed packages',
      [commitOf({ 'apps/api/node_modules/x/index.js': 'x' })],
      {},
      'refused_change',
      'installed_packages',
    ],
    [
      'a path out of the repository',
      [commitOf({ 'apps/api/../../etc/passwd': 'x' })],
      {},
      'refused_change',
      'outside_repository',
    ],
    [
      'a link',
      [commitOf({ 'apps/api/link': 'x' }, { mode: '120000' })],
      {},
      'refused_change',
      'link_or_submodule',
    ],
    [
      'a submodule',
      [commitOf({ 'apps/api/vendor': 'x' }, { mode: '160000' })],
      {},
      'refused_change',
      'link_or_submodule',
    ],
    [
      'a file in another service',
      [commitOf({ 'apps/web/app/layout.tsx': 'x' })],
      {},
      'refused_change',
      'outside_services',
    ],
    [
      'a lockfile in another folder',
      [commitOf({ 'apps/web/package-lock.json': 'x' })],
      {},
      'refused_change',
      'outside_services',
    ],
    [
      'a folder sharing a prefix',
      [commitOf({ 'apps/api-v2/index.ts': 'x' })],
      {},
      'refused_change',
      'outside_services',
    ],
    [
      'an environment file in capitals',
      [commitOf({ 'apps/api/.ENV': 'X=1' })],
      {},
      'refused_change',
      'environment_file',
    ],
    [
      'a workflow in capitals',
      [commitOf({ '.GITHUB/WORKFLOWS/ci.yml': 'on: push' })],
      {},
      'refused_change',
      'ci',
    ],
    [
      'a deleted workflow',
      [commitOf({ '.github/workflows/ci.yml': null })],
      {},
      'refused_change',
      'ci',
    ],
    [
      'an absolute path',
      [commitOf({ '/etc/passwd': 'x' })],
      {},
      'refused_change',
      'outside_repository',
    ],
    [
      'a path with backslashes',
      [commitOf({ 'apps\\api\\index.ts': 'x' })],
      {},
      'refused_change',
      'outside_repository',
    ],
    [
      "a file at the service folder's own path",
      [commitOf({ 'apps/api': 'x' })],
      {},
      'refused_change',
      'outside_services',
    ],
    [
      'a file the runner did not store',
      [commitOf({ 'apps/api/index.ts': 'x' })],
      { stored: { 'apps/api/index.ts': { kind: 'absent' } } },
      'unreadable',
    ],
    [
      'a binary file',
      [commitOf({ 'apps/api/logo.png': 'x' })],
      { stored: { 'apps/api/logo.png': text('PNG\0\0') } },
      'refused_change',
      'binary',
    ],
    [
      'a file over 16 MB',
      [commitOf({ 'apps/api/dist/bundle.js': 'x' })],
      { stored: { 'apps/api/dist/bundle.js': { kind: 'too_large' } } },
      'refused_change',
      'too_large',
    ],
    [
      'an example environment file',
      [commitOf({ 'apps/api/.env.example': 'X=' })],
      {},
      'publishable',
    ],
    [
      'the root lockfile and workspace manifest',
      [
        commitOf({
          'pnpm-lock.yaml': 'x',
          'package.json': '{}',
          'pnpm-workspace.yaml': 'x',
        }),
      ],
      {},
      'publishable',
    ],
    [
      'a deletion in the service',
      [commitOf({ 'apps/api/old.ts': null })],
      {},
      'publishable',
    ],
    [
      'an executable file',
      [commitOf({ 'apps/api/bin/start': 'x' }, { mode: '100755' })],
      {},
      'publishable',
    ],
    [
      'anything under a service at the root',
      [commitOf({ 'src/deep/file.ts': 'x' })],
      { folders: ['.'] },
      'publishable',
    ],
  ])('%s', async (_, commits, options, kind, why) => {
    const checked = await check(commits, options);
    expect(checked.kind).toBe(kind);
    if (why !== undefined) expect(checked).toMatchObject({ why });
  });

  // Fails if someone stops scanning a file's bytes, a commit message or a
  // path for the run token, a source secret, the workspace's hash key, a
  // known secret's shape or the masking marker; scans them escaped, as
  // JSON, where a secret after a line break follows a word character and a
  // `\b` shape never matches it (W6-N1); or names a path that may itself be
  // the secret.
  it.each<
    [string, SdkSetupCommit[], Record<string, StoredFile>, string | null]
  >([
    [
      'the run token in a file',
      [commitOf({ 'apps/api/a.ts': 'x' })],
      {
        'apps/api/a.ts': text(
          `const key = '${SIMULATION_RUN_TOKEN_PREFIX}abc';`,
        ),
      },
      'apps/api/a.ts',
    ],
    [
      'a source secret in a file',
      [commitOf({ 'apps/api/a.ts': 'x' })],
      { 'apps/api/a.ts': text(`secret: '${SOURCE_SECRET}'`) },
      'apps/api/a.ts',
    ],
    [
      "the workspace's hash key in a file",
      [commitOf({ 'apps/api/a.ts': 'x' })],
      { 'apps/api/a.ts': text(`hashKey: '${HASH_KEY}'`) },
      'apps/api/a.ts',
    ],
    [
      'a found secret in a file',
      [commitOf({ 'apps/api/a.ts': 'x' })],
      { 'apps/api/a.ts': text(`token: '${FOUND_SECRET}'`) },
      'apps/api/a.ts',
    ],
    [
      'the masking marker in a file',
      [commitOf({ 'apps/api/a.ts': 'x' })],
      { 'apps/api/a.ts': text('key: [argus-secret:1]') },
      'apps/api/a.ts',
    ],
    [
      'a found secret in a commit message',
      [commitOf({ 'apps/api/a.ts': 'x' }, { message: `Use ${FOUND_SECRET}` })],
      {},
      null,
    ],
    [
      "a source secret on a commit message's second line",
      [
        commitOf(
          { 'apps/api/a.ts': 'x' },
          { message: `Add traces\n${SOURCE_SECRET}` },
        ),
      ],
      {},
      null,
    ],
    [
      "a found secret on a commit message's second line",
      [
        commitOf(
          { 'apps/api/a.ts': 'x' },
          { message: `Add traces\n${FOUND_SECRET}` },
        ),
      ],
      {},
      null,
    ],
    [
      'a found secret after a line break in a path',
      [commitOf({ [`apps/api/notes\n${FOUND_SECRET}.md`]: 'x' })],
      {},
      null,
    ],
    [
      'the run token in a path',
      [commitOf({ [`apps/api/${SIMULATION_RUN_TOKEN_PREFIX}x.ts`]: 'x' })],
      {},
      null,
    ],
    [
      'a source secret in an environment file name',
      [commitOf({ [`apps/api/.env.${SOURCE_SECRET}`]: 'x' })],
      {},
      null,
    ],
  ])('finds %s', async (_, commits, stored, path) => {
    expect(await check(commits, { stored })).toEqual({
      kind: 'secret_found',
      path,
    });
  });

  // Fails if someone opens a pull request for an empty diff.
  it.each([
    ['no commit', []],
    ['only commits that change nothing', [{ message: 'Empty', changes: [] }]],
  ])('ends %s with no changes', async (_, commits) => {
    expect(await check(commits)).toEqual({ kind: 'no_changes' });
  });
});
