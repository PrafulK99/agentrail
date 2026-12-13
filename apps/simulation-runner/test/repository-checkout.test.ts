import { describe, expect, it } from 'vitest';

import {
  cloneRepository,
  resolveRevision,
  type GitCommand,
} from '../src/source/repository-checkout.js';

/**
 * The decisions this file makes about somebody else's URL and somebody else's
 * revision, before any of it reaches `git`. These values come from an
 * operator's terminal or over the wire from the API, onto the host we
 * deliberately let arbitrary code run on.
 */
describe('fetching a repository', () => {
  /** Never written to: every git here is a script. */
  const into = '/nonexistent/argus-checkout/repository';
  const signal = new AbortController().signal;

  /** Records what git was asked, and answers from a script. */
  const fakeGit = (
    answer: (argv: readonly string[]) => {
      code: number;
      stdout?: string;
      stderr?: string;
    },
  ): { git: GitCommand; calls: string[][] } => {
    const calls: string[][] = [];
    const git: GitCommand = (argv) => {
      calls.push([...argv]);
      const { code, stdout = '', stderr = '' } = answer(argv);
      return Promise.resolve({ code, stdout, stderr });
    };
    return { git, calls };
  };

  /**
   * `git ls-remote -- <url> <pattern>...` as git answers it: every ref whose
   * name is a pattern or ends in `/<pattern>`, in name order. An annotated
   * tag's `^{}` line is listed only when a pattern asks for it.
   */
  const lsRemote =
    (refs: Record<string, string>) => (argv: readonly string[]) => {
      const patterns = argv.slice(argv.indexOf('--') + 2);
      const lines = Object.entries(refs)
        .filter(([ref]) =>
          patterns.some(
            (pattern) => ref === pattern || ref.endsWith(`/${pattern}`),
          ),
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([ref, commit]) => `${commit}\t${ref}`);
      return lines.length > 0
        ? { code: 0, stdout: lines.join('\n') }
        : { code: 2 };
    };

  const refused: ReadonlyArray<readonly [string, string, string]> = [
    [
      'a URL that git would read as an option',
      '--upload-pack=touch /tmp/pwned',
      'is not a URL',
    ],
    ['a local path', '/var/lib/argus/runs/other/workspace', 'is not a URL'],
    ['a file URL', 'file:///etc/passwd', 'not an http'],
    ['an ssh URL', 'git@github.com:acme/api.git', 'not a URL'],
    [
      'a URL carrying a credential',
      'https://someone:token@github.com/acme/api',
      'must not carry a credential',
    ],
  ];

  /** Both steps take the URL, and each is reachable on its own. */
  const steps = [
    [
      'resolving',
      (git: GitCommand, url: string) =>
        resolveRevision(git, { url, revision: 'main' }),
    ],
    [
      'cloning',
      (git: GitCommand, url: string) =>
        cloneRepository(git, { url, revision: 'main' }, into, signal),
    ],
  ] as const;

  describe.each(steps)('%s', (_step, step) => {
    it.each(refused)(
      'refuses %s, without running git',
      async (_name, url, reason) => {
        const { git, calls } = fakeGit(() => ({ code: 0 }));

        const result = await step(git, url);

        expect(calls).toEqual([]);
        if (result.kind !== 'failed') throw new Error('expected a refusal');
        expect(result.reason).toContain(reason);
      },
    );

    it('separates the URL from git options with --', async () => {
      const { git, calls } = fakeGit((argv) =>
        argv[0] === 'ls-remote'
          ? { code: 0, stdout: `${'a'.repeat(40)}\trefs/heads/main` }
          : { code: 0, stdout: 'b'.repeat(40) },
      );

      await step(git, 'https://example.test/acme/api');

      const argv = calls[0] ?? [];
      expect(argv).toContain('--');
      expect(argv.indexOf('--')).toBeLessThan(
        argv.indexOf('https://example.test/acme/api'),
      );
    });
  });

  /**
   * `ls-remote` matches refs, not commits, so an unmatched revision is not
   * proof that it does not exist — an abbreviated commit matches nothing and
   * is perfectly valid. Claiming otherwise asserts a fact never established;
   * the clone decides, and says which commit it landed on.
   */
  it('leaves a revision no ref matched for the clone to decide', async () => {
    const { git } = fakeGit((argv) => {
      if (argv[0] === 'ls-remote') return { code: 2 };
      if (argv[0] === 'rev-parse') return { code: 0, stdout: 'c'.repeat(40) };
      return { code: 0 };
    });
    const repository = {
      url: 'https://example.test/acme/api',
      revision: '5317ebe',
    };

    expect(await resolveRevision(git, repository)).toEqual({
      kind: 'not-a-ref',
    });
    expect(await cloneRepository(git, repository, into, signal)).toEqual({
      kind: 'cloned',
      commit: 'c'.repeat(40),
    });
  });

  /**
   * One repository as its source host lists it. Asking for `main` also
   * matches `feature/main`, and lists it first. An annotated tag's own line
   * carries the tag object, which is not a commit; its `^{}` line carries the
   * commit it points at.
   */
  const REFS = {
    HEAD: '2'.repeat(40),
    'refs/heads/feature/main': '1'.repeat(40),
    'refs/heads/main': '2'.repeat(40),
    'refs/tags/v1.0': '7'.repeat(40),
    'refs/tags/v1.0^{}': '3'.repeat(40),
  };

  const exact: ReadonlyArray<readonly [string, string, string]> = [
    ['a branch, not another whose name ends the same', 'main', '2'.repeat(40)],
    ['the commit an annotated tag points at', 'v1.0', '3'.repeat(40)],
    [
      'HEAD, which is how a launch says it does not mind',
      'HEAD',
      '2'.repeat(40),
    ],
  ];

  it.each(exact)('resolves %s', async (_name, revision, commit) => {
    const { git } = fakeGit(lsRemote(REFS));

    const result = await resolveRevision(git, {
      url: 'https://example.test/acme/api',
      revision,
    });

    expect(result).toEqual({ kind: 'resolved', commit });
  });

  /**
   * Nothing is guessed. A branch whose name only ends the same is a different
   * branch, and an image built from it would be recorded as the one asked for.
   */
  it('does not resolve a name no branch or tag has exactly', async () => {
    const { git } = fakeGit(
      lsRemote({ 'refs/heads/feature/main': '1'.repeat(40) }),
    );

    const result = await resolveRevision(git, {
      url: 'https://example.test/acme/api',
      revision: 'main',
    });

    if (result.kind !== 'failed') throw new Error('expected a failure');
    expect(result.reason).toContain('refs/heads/feature/main');
  });
});
