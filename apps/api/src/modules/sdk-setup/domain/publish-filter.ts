import type {
  SdkSetupCommit,
  SdkSetupCommitChange,
} from '@agentrail/contracts';

import { findSetupSecrets } from '../secret-scan.js';

/**
 * What the API refuses to publish, whatever the agent was told, ported from #514's
 * `output-checks.ts` (`d67be476d`) and run on what the setup container left
 * before any GitHub write. The agent reads a stranger's repository, and
 * anything it read can steer it; this runs here, on its output, with no model
 * involved, so a hostile file cannot talk its way past it.
 *
 * The order matters as much as the rules. A secret in a path or a commit
 * message is looked for first, so no refusal below ever names a path that
 * holds one: each refusal's path goes into the customer's sentence, which is
 * stored.
 */

/** Why a path is refused; each is worded in `publish-sentences.ts`. */
export type RefusedPath =
  | 'outside_repository'
  | 'git'
  | 'installed_packages'
  | 'ci'
  | 'environment_file'
  | 'link_or_submodule'
  | 'outside_services'
  | 'binary'
  | 'too_large';

/** A written file's bytes as the runner stored them. */
export type StoredFile =
  | { readonly kind: 'read'; readonly bytes: Buffer }
  /** Not there: the output cannot be read back. */
  | { readonly kind: 'absent' }
  /** Over `SDK_SETUP_FILE_MAX_BYTES`: refused, naming its path. */
  | { readonly kind: 'too_large' };

export type PublishCheck =
  /** The commits that change something, oldest first, to rebuild on GitHub. */
  | {
      readonly kind: 'publishable';
      readonly commits: readonly SdkSetupCommit[];
    }
  /** Nothing changed: no branch, no pull request. */
  | { readonly kind: 'no_changes' }
  /** A file a commit names is missing or past its limit in storage. */
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'refused_change';
      readonly path: string;
      readonly why: RefusedPath;
    }
  /**
   * A secret, the run token's prefix or the masking marker. `path` is the
   * file it was in; null when it was in a path or a commit message, which
   * then cannot be named.
   */
  | { readonly kind: 'secret_found'; readonly path: string | null };

/** The only modes a setup writes: a file, or an executable one. */
const FILE_MODES: ReadonlySet<string> = new Set(['100644', '100755']);
const EXAMPLE_ENVIRONMENT = /\.(example|sample|template|dist)$/iu;
/** Each CI service's own file, which runs on a push as a workflow does. */
const CI_FILES: ReadonlySet<string> = new Set([
  '.circleci/config.yml',
  '.gitlab-ci.yml',
  'azure-pipelines.yml',
]);
/** What a push runs under `.github`. The rest there, such as CODEOWNERS, does not run. */
const GITHUB_CI_FOLDERS: ReadonlySet<string> = new Set([
  'actions',
  'workflows',
]);
/**
 * Outside the selected services' folders, only these, at the repository's
 * root: an install in one workspace package rewrites the
 * monorepo's one lockfile, and a new dependency can need the root workspace
 * manifest. `bun.lockb` is binary, which the binary rule refuses anyway.
 */
const ROOT_FILES: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
]);

function underFolder(path: string, folder: string): boolean {
  // A file at the folder's own path is beside the folder, not in it.
  return folder === '.' || path.startsWith(`${folder}/`);
}

/** What a path names that setup never touches, wherever it is; undefined when nothing. */
function refusedName(path: string): RefusedPath | undefined {
  const segments = path.split('/');
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    segments.some(
      (segment) => segment === '' || segment === '.' || segment === '..',
    )
  )
    return 'outside_repository';
  const lowered = segments.map((segment) => segment.toLowerCase());
  if (lowered.includes('.git')) return 'git';
  if (lowered.includes('node_modules')) return 'installed_packages';
  if (
    CI_FILES.has(lowered.join('/')) ||
    (lowered[0] === '.github' && GITHUB_CI_FOLDERS.has(lowered[1] ?? ''))
  )
    return 'ci';
  const name = lowered.at(-1) ?? '';
  if (
    (name === '.env' || name.startsWith('.env.')) &&
    !EXAMPLE_ENVIRONMENT.test(name)
  )
    return 'environment_file';
  return undefined;
}

/** Why a change may not be published; undefined when it may. */
function refusedPath(
  { path, mode }: SdkSetupCommitChange,
  folders: readonly string[],
): RefusedPath | undefined {
  const named = refusedName(path);
  if (named !== undefined) return named;
  // A deletion has no mode: only what is written can be a link.
  if (mode !== null && !FILE_MODES.has(mode)) return 'link_or_submodule';
  if (
    !ROOT_FILES.has(path) &&
    !folders.some((folder) => underFolder(path, folder))
  )
    return 'outside_services';
  return undefined;
}

/**
 * Whether the agent's commits may be published, and if not, the first
 * reason. `folders` are the snapshot's services' folders; `readFile` reads
 * one written file's stored bytes by its blob id, each at most once.
 */
export async function checkChange(input: {
  readonly commits: readonly SdkSetupCommit[];
  readonly folders: readonly string[];
  readonly hashKey: string;
  readonly readFile: (blob: string) => Promise<StoredFile>;
}): Promise<PublishCheck> {
  const commits = input.commits.filter((commit) => commit.changes.length > 0);
  if (commits.length === 0) return { kind: 'no_changes' };
  const scan = (text: string) =>
    findSetupSecrets(text, { hashKey: input.hashKey });

  // Every path and message, as written, one per line, before any path is
  // named below. Not as JSON: an escaped line break leaves an `n` before a
  // secret on the next line, and no `\b` shape matches it there.
  const written = commits.flatMap((commit) => [
    commit.message,
    ...commit.changes.map(({ path }) => path),
  ]);
  if ((await scan(written.join('\n'))).length > 0)
    return { kind: 'secret_found', path: null };

  for (const commit of commits)
    for (const change of commit.changes) {
      const why = refusedPath(change, input.folders);
      if (why !== undefined)
        return { kind: 'refused_change', path: change.path, why };
    }

  const read = new Set<string>();
  for (const commit of commits)
    for (const { path, blob } of commit.changes) {
      if (blob === null || read.has(blob)) continue;
      read.add(blob);
      // One file at a time: each can be 16 MiB, and the first refusal ends it.
      /* eslint-disable no-await-in-loop */
      const stored = await input.readFile(blob);
      if (stored.kind === 'too_large')
        return { kind: 'refused_change', path, why: 'too_large' };
      if (stored.kind === 'absent') return { kind: 'unreadable' };
      // Git's own test for a binary file: a NUL byte.
      if (stored.bytes.includes(0))
        return { kind: 'refused_change', path, why: 'binary' };
      if ((await scan(stored.bytes.toString('utf8'))).length > 0)
        return { kind: 'secret_found', path };
      /* eslint-enable no-await-in-loop */
    }
  return { kind: 'publishable', commits };
}
