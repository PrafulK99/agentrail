import { spawn } from 'node:child_process';
import { once } from 'node:events';

/**
 * The starting code of a prepared repository image, fetched before anything
 * is built from it.
 *
 * Preparing the code is the product's responsibility, so a source host that is
 * down, a repository that does not exist, or a revision that was deleted all
 * end the preparation, in git's own words -- and none of them ever reaches a
 * run, let alone gets reported as an agent failing.
 *
 * The clone happens here, on the host, rather than inside the image build for
 * the same reason it once happened outside the run's container: a clone in
 * there would need a source credential sitting where the setup command can
 * read it, and its failure would be one more line in a build log.
 *
 * The clone is full, not shallow. A real user has their history, and a
 * run made under reduced conditions does not describe the customer's
 * experience -- an agent that cannot run `git log` or `git blame` is working
 * in an environment no customer has.
 *
 * Two steps, separately callable, because the control plane decides between
 * them: the revision is resolved to a commit without cloning anything, and
 * only a commit no image holds yet is cloned.
 */
export interface RepositoryRequest {
  readonly url: string;
  /** What was asked for: a branch, a tag, or a commit. */
  readonly revision: string;
}

export type RevisionResolution =
  | { readonly kind: 'resolved'; readonly commit: string }
  /**
   * No ref is named this. `ls-remote` matches refs, not commits, so a
   * revision given as a commit -- in full or abbreviated -- lands here, and
   * only a clone can say which commit it names, or that it names none.
   */
  | { readonly kind: 'not-a-ref' }
  | { readonly kind: 'failed'; readonly reason: string };

export type RepositoryClone =
  | { readonly kind: 'cloned'; readonly commit: string }
  | { readonly kind: 'failed'; readonly reason: string };

interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitCommand = (
  argv: readonly string[],
  cwd: string | undefined,
  /** Ends git when the preparation stops being ours. */
  signal?: AbortSignal,
) => Promise<GitResult>;

/**
 * Public HTTP(S) only, and never a URL carrying a credential.
 *
 * A URL is a positional argument to `git`, and git reads a leading dash as an
 * option: `--upload-pack=<command>` makes it run that command through a shell,
 * on the host we have deliberately allowed arbitrary code to run on. The `--`
 * separator below stops that, and this check stops the rest -- `file://` and a
 * bare path would clone another run's workspace into this one, and a
 * `user:token@` URL would be written verbatim into `.git/config`, baked into
 * the prepared image, and stored in the archive of every run started from it.
 */
function rejectUnusableUrl(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (!parsed) return `${url} is not a URL`;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return `${url} is not an http or https URL; public repositories only`;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return 'a repository URL must not carry a credential';
  }
  return undefined;
}

/**
 * The commit a revision names, asked of the source host without cloning
 * anything, so a name that does not exist costs nothing to discover.
 */
export async function resolveRevision(
  git: GitCommand,
  request: RepositoryRequest,
): Promise<RevisionResolution> {
  const unusable = rejectUnusableUrl(request.url);
  if (unusable !== undefined) return { kind: 'failed', reason: unusable };

  // `ls-remote` prints only the lines a pattern matches, and an annotated
  // tag's `^{}` line -- the commit the tag points at -- matches only the
  // second pattern.
  const listed = await git(
    [
      'ls-remote',
      '--exit-code',
      '--',
      request.url,
      request.revision,
      `${request.revision}^{}`,
    ],
    undefined,
  );
  if (listed.code === 0) {
    // Every ref whose name ENDS in a pattern is listed, in name order, so
    // `main` lists `refs/heads/feature/main` before `refs/heads/main`. Only an
    // exact name is the one asked for: a branch, else a tag, else a ref named
    // in full -- `HEAD` is how a launch says it does not mind which.
    const refs = new Map(
      listed.stdout.split('\n').map((line) => {
        const [commit = '', ref = ''] = line.split('\t');
        return [ref, commit] as const;
      }),
    );
    const commit = [
      `refs/heads/${request.revision}`,
      `refs/tags/${request.revision}`,
      request.revision,
    ]
      .map((ref) => refs.get(`${ref}^{}`) ?? refs.get(ref))
      .find((found) => found !== undefined);
    if (commit === undefined) {
      return {
        kind: 'failed',
        reason: `resolving ${request.revision} of ${request.url}: no branch or tag is named ${request.revision}, only ${[...refs.keys()].join(', ')}`,
      };
    }
    if (isCommit(commit)) return { kind: 'resolved', commit };
    return {
      kind: 'failed',
      reason: `resolving ${request.revision} of ${request.url}: git ls-remote returned ${listed.stdout}`,
    };
  }

  // Not found by `ls-remote` is not thereby wrong: the clone is left to
  // decide whether it exists. Saying "no such commit" here would assert
  // something we never established.
  if (listed.code === NO_MATCHING_REFS && listed.stderr.length === 0) {
    return { kind: 'not-a-ref' };
  }

  return failed(`resolving ${request.revision} of ${request.url}`, listed);
}

/** `git ls-remote --exit-code` returns this when nothing matched. */
const NO_MATCHING_REFS = 2;

/**
 * The whole repository, checked out at `revision` -- a commit `resolveRevision`
 * found, or a revision no ref matched -- into a directory that does not exist
 * yet.
 */
export async function cloneRepository(
  git: GitCommand,
  request: RepositoryRequest,
  into: string,
  signal: AbortSignal,
): Promise<RepositoryClone> {
  const unusable = rejectUnusableUrl(request.url);
  if (unusable !== undefined) return { kind: 'failed', reason: unusable };

  const cloned = await git(
    ['clone', '--no-checkout', '--', request.url, into],
    undefined,
    signal,
  );
  if (cloned.code !== 0) return failed(`cloning ${request.url}`, cloned);

  // What is recorded is the commit the revision names. A revision no ref
  // matched was never checked against anything -- it may be abbreviated --
  // so only git can say which commit it named, and when git cannot say, there
  // is no commit anybody could vouch for and nothing is built.
  //
  // It reaches here as it was given, and git reads a leading dash as an
  // option: `-f` would check out whatever HEAD already is. `rev-parse` takes
  // `--end-of-options` on every git since 2.24; `checkout` on the runner
  // image's Debian git (2.39) reads it as a path and refuses. So the revision
  // becomes a full commit id first, which never starts with a dash, and only
  // that is checked out.
  const named = await git(
    [
      'rev-parse',
      '--verify',
      '--end-of-options',
      `${request.revision}^{commit}`,
    ],
    into,
    signal,
  );
  if (named.code !== 0) {
    return failed(`finding ${request.revision} in ${request.url}`, named);
  }
  if (!isCommit(named.stdout)) {
    return {
      kind: 'failed',
      reason: `finding ${request.revision} in ${request.url}: git rev-parse returned ${named.stdout}`,
    };
  }

  const checkedOut = await git(
    ['checkout', '--detach', named.stdout],
    into,
    signal,
  );
  if (checkedOut.code !== 0) {
    return failed(
      `checking out ${request.revision} of ${request.url}`,
      checkedOut,
    );
  }
  return { kind: 'cloned', commit: named.stdout };
}

function failed(
  what: string,
  result: GitResult,
): { readonly kind: 'failed'; readonly reason: string } {
  const words =
    result.stderr.length > 0
      ? result.stderr
      : `git exited ${String(result.code)}`;
  return { kind: 'failed', reason: `${what}: ${words}` };
}

function isCommit(value: string): boolean {
  return /^[0-9a-f]{40}$/.test(value);
}

export function createGitCommand(
  gitBinary: string,
  observe: { command: (line: string) => void },
): GitCommand {
  return async (argv, cwd, signal) => {
    // Public repositories only, so nothing this host holds may answer for a
    // private one. Git asks the host's credential helpers -- the macOS
    // keychain is one -- and an askpass program before it looks at
    // GIT_TERMINAL_PROMPT, and whatever they answer, it sends. An empty
    // helper clears every helper configured anywhere else.
    const args = ['-c', 'credential.helper=', '-c', 'core.askPass=', ...argv];
    observe.command(`${gitBinary} ${args.join(' ')}`);
    const child = spawn(gitBinary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(cwd === undefined ? {} : { cwd }),
      ...(signal === undefined ? {} : { signal }),
      // Nothing may stop to ask for a credential either: a private repository
      // must fail rather than hang waiting for a password that is never
      // coming. `GIT_ASKPASS` outranks `core.askPass`, so it goes, and
      // `SSH_ASKPASS` with it -- an undefined value is left out of the
      // child's environment.
      env: {
        ...process.env,
        GIT_ASKPASS: undefined,
        SSH_ASKPASS: undefined,
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

    let code: number | null;
    try {
      [code] = (await once(child, 'close')) as [number | null];
    } catch (error: unknown) {
      // A git binary that is not there fails the spawn rather than the
      // command, and is reported the same way every other refusal is.
      return {
        code: -1,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      code: code ?? -1,
      stdout: Buffer.concat(stdout).toString('utf8').trim(),
      stderr: Buffer.concat(stderr).toString('utf8').trim(),
    };
  };
}
