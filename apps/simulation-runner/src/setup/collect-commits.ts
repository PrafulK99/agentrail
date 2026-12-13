import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * What an SDK setup's agent left behind, collected once it has stopped, in
 * the shape the API's publish reads (`commits.json` and `files/<blob>`,
 * `@agentrail/contracts` sdk-setup): the agent's commits on the commit this host
 * cloned, oldest first, first parent only, with anything left uncommitted as
 * one more. Each written file's bytes are named by git's id for them, never
 * by their path, which is the agent's to choose.
 *
 * Ported from #514's `images/base/driver/setup-result.ts` (`d67be476d`), for
 * one repository. It runs in a one-shot container of the run's image with no
 * network and no privilege (`createSetupContainers`' `collect`), never on the
 * runner's host. The collector restores the clone's configuration as the
 * checkout's owner. The runner checks what it writes, and the API's publish
 * filter checks it again before anything reaches GitHub.
 *
 * Node alone runs this, stripping its types, so it imports no package.
 */

/** The agent left history the cloned commit is not an ancestor of. */
export const HISTORY_REWRITTEN = 3;
/** More commits, or more changes in one, than the publish takes. */
export const PAST_THE_BOUNDS = 4;
/** The working tree requires a filter Git cannot run. */
export const UNAVAILABLE_FILTER = 5;
/** The agent's checkout no longer has usable Git metadata. */
export const UNUSABLE_CHECKOUT = 6;

export interface CollectLimits {
  readonly commits: number;
  readonly changesPerCommit: number;
  /**
   * A file larger than this is stored as its first `fileBytes + 1` bytes:
   * the publish refuses any file past its bound by its size alone, naming
   * the path, so it never needs the rest.
   */
  readonly fileBytes: number;
}

/** git printed what this cannot read: ours, or git's, never the agent's. */
export class GitOutputError extends Error {
  override readonly name = 'GitOutputError';
}

/** The collector was started without its arguments. */
export class CollectorUsageError extends Error {
  override readonly name = 'CollectorUsageError';
}

/** Why the agent's history is not collected; the process exits with `code`. */
export class CollectRefused extends Error {
  override readonly name = 'CollectRefused';
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Change {
  readonly path: string;
  readonly mode: string | null;
  readonly blob: string | null;
}

/** A submodule: a commit of another repository, with no bytes here to copy. */
const GITLINK = '160000';
const SYMLINK = '120000';
/** How git says a side of a change does not exist. */
const ABSENT_MODE = '000000';
/** One line of `git diff-tree`: both modes, both ids, and what happened. */
const RAW_CHANGE = /^:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) \S+$/u;
/** A tool's output is read whole, and a large change's can be long. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

const GIT_ENV = {
  PATH: process.env.PATH,
  HOME: '',
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
};

function gitArgs(folder: string, args: readonly string[]): string[] {
  return [
    '-C',
    folder,
    // The runner owns the bind mount. Trust only this restored checkout.
    '-c',
    `safe.directory=${realpathSync(folder)}`,
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.attributesFile=/dev/null',
    '-c',
    'protocol.file.allow=never',
    ...args,
  ];
}

function git(folder: string, args: readonly string[]): string {
  return execFileSync('git', gitArgs(folder, args), {
    encoding: 'utf8',
    maxBuffer: MAX_OUTPUT_BYTES,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: GIT_ENV,
  });
}

/**
 * Anything left uncommitted becomes one more commit. An agent told to commit
 * can forget, and its work is what the Admin asked for.
 */
function commitWhatIsLeft(folder: string): void {
  try {
    git(folder, [
      'add',
      '--all',
      '--',
      '.',
      ':(exclude,glob)**/node_modules/**',
    ]);
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      'status' in error &&
      error.status === 128 &&
      'stderr' in error &&
      typeof error.stderr === 'string' &&
      /^fatal: .*: clean filter '[^\n]*' failed$/mu.test(error.stderr)
    ) {
      throw new CollectRefused(UNAVAILABLE_FILTER, error.stderr.trim());
    }
    throw error;
  }
  if (
    git(folder, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--cached',
      '--name-only',
    ]).trim() === ''
  )
    return;
  git(folder, [
    '-c',
    'user.name=Agentrail',
    '-c',
    'user.email=setup@agentrail.co',
    'commit',
    '--quiet',
    '--no-verify',
    '--no-gpg-sign',
    '--message',
    'Add the rest of the Agentrail setup',
  ]);
}

/** `git diff-tree -z`'s raw output: a line, then the path it is about. */
function parseChanges(raw: string): Change[] {
  const fields = raw.split('\0').filter((field) => field !== '');
  const changes: Change[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const line = fields[at] ?? '';
    const [, mode, blob] = RAW_CHANGE.exec(line) ?? [];
    const path = fields[at + 1];
    if (mode === undefined || blob === undefined || path === undefined) {
      throw new GitOutputError(
        `git printed a change this cannot read: ${line}`,
      );
    }
    changes.push(
      mode === ABSENT_MODE
        ? { path, mode: null, blob: null }
        : { path, mode, blob },
    );
  }
  return changes;
}

function copyBlob(
  folder: string,
  blob: string,
  into: string,
  fileBytes: number,
): void {
  const size = Number(git(folder, ['cat-file', '-s', blob]).trim());
  const file = openSync(into, 'w');
  try {
    // Written straight to the file: a lockfile can be larger than anything
    // worth holding in memory, and a binary would not survive being a string.
    if (size <= fileBytes) {
      execFileSync('git', gitArgs(folder, ['cat-file', 'blob', blob]), {
        stdio: ['ignore', file, 'pipe'],
        env: GIT_ENV,
      });
    } else {
      execFileSync(
        'bash',
        [
          '-o',
          'pipefail',
          '-c',
          'limit="$1"; shift; git "$@" | { head -c "$limit" && cat >/dev/null; }',
          'bash',
          String(fileBytes + 1),
          ...gitArgs(folder, ['cat-file', 'blob', blob]),
        ],
        { stdio: ['ignore', file, 'pipe'], env: GIT_ENV },
      );
    }
  } finally {
    closeSync(file);
  }
}

/** Only descend through real directories after the agent has stopped. */
function restoreCheckoutConfig(folder: string, config: Buffer): void {
  const metadata = join(folder, '.git');
  const git = checkoutEntry(metadata);
  if (!git?.isDirectory()) {
    throw new CollectRefused(
      UNUSABLE_CHECKOUT,
      'the checkout no longer has a .git directory',
    );
  }
  makeOwnerWritable(metadata, git.mode);
  if (checkoutEntry(join(metadata, 'index.lock'))) {
    throw new CollectRefused(
      UNUSABLE_CHECKOUT,
      'the checkout still has a .git/index.lock',
    );
  }
  const info = join(metadata, 'info');
  const infoEntry = checkoutEntry(info);
  if (infoEntry?.isDirectory()) {
    makeOwnerWritable(info, infoEntry.mode);
    removeCheckoutEntry(join(info, 'attributes'));
  } else if (infoEntry !== undefined) {
    removeCheckoutEntry(info);
  }
  removeCheckoutEntry(join(metadata, 'hooks'));
  removeCheckoutEntry(join(metadata, 'config.worktree'));
  const local = join(metadata, 'config');
  // Unlink first so we never overwrite the target of an agent-created link.
  removeCheckoutEntry(local);
  writeFileSync(local, config, { flag: 'wx' });
}

function checkoutEntry(path: string) {
  try {
    return lstatSync(path);
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
}

function makeOwnerWritable(path: string, mode: number): void {
  const ownerAccess = 0o700;
  if ((mode & ownerAccess) !== ownerAccess)
    chmodSync(path, (mode & 0o7777) | ownerAccess);
}

function removeCheckoutEntry(path: string): void {
  const entry = checkoutEntry(path);
  if (entry?.isDirectory()) {
    makeOwnerWritable(path, entry.mode);
    for (const child of readdirSync(path))
      removeCheckoutEntry(join(path, child));
    rmdirSync(path);
  } else if (entry !== undefined) {
    rmSync(path);
  }
}

/** Collects `folder`'s commits since `base` into `output`. */
export function collectCommits(
  folder: string,
  output: string,
  base: string,
  limits: CollectLimits,
  config: Buffer,
): void {
  restoreCheckoutConfig(folder, config);
  const files = join(output, 'files');
  mkdirSync(files, { recursive: true });

  commitWhatIsLeft(folder);
  // An agent that rewrote the history it was given has left no commits that
  // can be replayed on the commit this host cloned.
  try {
    git(folder, ['merge-base', '--is-ancestor', base, 'HEAD']);
  } catch (error: unknown) {
    throw new CollectRefused(
      HISTORY_REWRITTEN,
      `the cloned commit ${base} is not an ancestor of HEAD: ${String(error)}`,
    );
  }

  const heads = git(folder, [
    'rev-list',
    '--reverse',
    '--first-parent',
    `${base}..HEAD`,
  ])
    .split('\n')
    .filter((head) => head !== '');
  if (heads.length > limits.commits) {
    throw new CollectRefused(
      PAST_THE_BOUNDS,
      `${String(heads.length)} commits, more than ${String(limits.commits)}`,
    );
  }

  // Every commit's changes first, so nothing is copied for a history that
  // would be refused.
  let parent = base;
  const commits = heads.map((head) => {
    const changes = parseChanges(
      git(folder, [
        'diff-tree',
        '--no-ext-diff',
        '--no-textconv',
        '-r',
        '-z',
        '--no-renames',
        parent,
        head,
      ]),
    );
    if (changes.length > limits.changesPerCommit) {
      throw new CollectRefused(
        PAST_THE_BOUNDS,
        `${head} changes ${String(changes.length)} paths, more than ${String(limits.changesPerCommit)}`,
      );
    }
    const message = git(folder, ['log', '-1', '--format=%B', head]).trim();
    parent = head;
    return { message, changes };
  });

  const copied = new Set<string>();
  for (const { changes } of commits) {
    for (const { blob, mode } of changes) {
      if (
        blob === null ||
        mode === GITLINK ||
        mode === SYMLINK ||
        copied.has(blob)
      )
        continue;
      copied.add(blob);
      copyBlob(folder, blob, join(files, blob), limits.fileBytes);
    }
  }
  writeFileSync(join(output, 'commits.json'), JSON.stringify(commits));
}

/** This file, as the runner copies it next to a setup's folders to mount. */
export const COLLECTOR_FILE = fileURLToPath(import.meta.url);

if (import.meta.main) {
  const [folder, output, base, commits, changes, bytes, config] =
    process.argv.slice(2);
  if (
    folder === undefined ||
    output === undefined ||
    base === undefined ||
    commits === undefined ||
    changes === undefined ||
    bytes === undefined ||
    config === undefined
  ) {
    throw new CollectorUsageError(
      'usage: collect-commits <folder> <output> <base> <commits> <changes> <bytes> <git-config>',
    );
  }
  try {
    collectCommits(
      folder,
      output,
      base,
      {
        commits: Number(commits),
        changesPerCommit: Number(changes),
        fileBytes: Number(bytes),
      },
      readFileSync(config),
    );
  } catch (error: unknown) {
    if (!(error instanceof CollectRefused)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error.code;
  }
}
