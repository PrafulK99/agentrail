import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
  collectCommits,
  CollectRefused,
  UNUSABLE_CHECKOUT,
} from '../src/setup/collect-commits.js';
import { readCollected } from '../src/setup/setup-output.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'argus-collect-commits-'));
  roots.push(root);
  const folder = join(root, 'workspace');
  const output = join(root, 'collected');
  mkdirSync(folder);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-C',
        folder,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim();
  git('init', '--quiet');
  git('commit', '--quiet', '--allow-empty', '-m', 'Base');
  const base = git('rev-parse', 'HEAD');
  return {
    folder,
    output,
    git,
    collect: (config = readFileSync(join(folder, '.git', 'config'))) =>
      collectCommits(
        folder,
        output,
        base,
        {
          commits: 10,
          changesPerCommit: 10,
          fileBytes: 16,
        },
        config,
      ),
  };
}

// Fails if the collector treats a required filter with no driver as an internal error.
it('refuses changes requiring an unavailable filter', () => {
  const { folder, git, collect } = repository();
  git('config', 'filter.missing.required', 'true');
  writeFileSync(join(folder, '.gitattributes'), 'note.txt filter=missing\n');
  writeFileSync(join(folder, 'note.txt'), 'hello\n');
  expect(collect).toThrow(CollectRefused);
});

// Fails if the collector copies a link or gitlink, or its reader expects their files.
it('keeps link and gitlink entries without copying their objects', async () => {
  const { folder, git, output, collect } = repository();
  symlinkSync('note.txt', join(folder, 'link'));
  git('add', 'link');
  git(
    'update-index',
    '--add',
    '--cacheinfo',
    `160000,${git('rev-parse', 'HEAD')},module`,
  );
  git('commit', '--quiet', '-m', 'Links');
  git('clone', '--quiet', folder, join(folder, 'module'));
  git('-C', join(folder, 'module'), 'checkout', '--quiet', 'HEAD^');
  collect();
  expect(readdirSync(join(output, 'files'))).toEqual([]);
  expect(await readCollected(output)).toMatchObject({
    kind: 'collected',
    commits: [
      {
        changes: [
          { path: 'link', mode: '120000' },
          { path: 'module', mode: '160000' },
        ],
      },
    ],
  });
});

// Fails if the collector retains checkout overrides or leaves owner write bits off.
it('restores the clone config and clears overrides in read-only Git directories', () => {
  const { folder, collect } = repository();
  const git = join(folder, '.git');
  const config = readFileSync(join(git, 'config'));
  writeFileSync(join(git, 'config'), '[core]\n\tfilemode = false\n');
  writeFileSync(join(git, 'config.worktree'), '[core]\n\tfilemode = false\n');
  writeFileSync(join(git, 'info', 'attributes'), '*.txt text\n');
  writeFileSync(join(git, 'hooks', 'pre-commit'), 'fixture data');
  chmodSync(join(git, 'hooks'), 0o500);
  chmodSync(join(git, 'info'), 0o500);
  chmodSync(git, 0o500);

  try {
    collect(config);
    expect(readFileSync(join(git, 'config'))).toEqual(config);
    expect(readdirSync(git)).not.toContain('config.worktree');
    expect(readdirSync(git)).not.toContain('hooks');
    expect(readdirSync(join(git, 'info'))).not.toContain('attributes');
  } finally {
    // Allow teardown on RED too, including a collector that did nothing.
    chmodSync(git, 0o700);
    chmodSync(join(git, 'info'), 0o700);
    if (readdirSync(git).includes('hooks'))
      chmodSync(join(git, 'hooks'), 0o700);
  }
});

// Fails if the collector runs Git from a missing or redirected directory,
// or lets Git encounter an agent's leftover index lock.
it.each(['missing .git', 'symlinked .git', 'index.lock'] as const)(
  'refuses %s as an unusable checkout',
  (problem) => {
    const { folder, collect } = repository();
    const git = join(folder, '.git');
    const config = readFileSync(join(git, 'config'));
    const other = join(folder, '..', 'other.git');
    if (problem === 'index.lock') {
      writeFileSync(join(git, 'index.lock'), '');
    } else {
      rmSync(git, { recursive: true });
      if (problem === 'symlinked .git') {
        mkdirSync(other);
        symlinkSync(other, git);
      }
    }
    expect(() => collect(config)).toThrow(
      expect.objectContaining({ code: UNUSABLE_CHECKOUT }),
    );
    if (problem === 'symlinked .git') {
      expect(lstatSync(git).isSymbolicLink()).toBe(true);
      expect(readdirSync(other)).toEqual([]);
    }
  },
);
