import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
  collectCommits,
  CollectRefused,
  HISTORY_REWRITTEN,
  PAST_THE_BOUNDS,
} from '../src/setup/collect-commits.js';

/**
 * The collector's bounds and refusals, against real git in a repository this
 * file makes (the order and shape of what it collects are proven through a
 * whole attempt in `sdk-setup.integration.test.ts`). On this host, because
 * the repository is this file's own; in a setup, the collector runs only in
 * its own container.
 */

const run = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function repository(): Promise<{
  folder: string;
  output: string;
  base: string;
  config: Buffer;
  git: (...args: string[]) => Promise<string>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'argus-collect-'));
  roots.push(root);
  const folder = join(root, 'workspace');
  const git = async (...args: string[]) =>
    (
      await run('git', [
        '-C',
        folder,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        ...args,
      ])
    ).stdout.trim();
  await run('git', ['init', '--quiet', '--initial-branch=main', folder]);
  await writeFile(join(folder, 'README.md'), 'readme\n');
  await git('add', '.');
  await git('commit', '--quiet', '--message', 'First');
  return {
    folder,
    output: join(root, 'collected'),
    base: await git('rev-parse', 'HEAD'),
    config: await readFile(join(folder, '.git', 'config')),
    git,
  };
}

const LIMITS = { commits: 100, changesPerCommit: 5000, fileBytes: 16 };

describe('collecting an agent’s commits', () => {
  // Fails if someone copies a file past the bound whole, which could be
  // gigabytes, or skips it, which the publish would read as no result
  // instead of refusing it by name.
  it('stores a file past its bound as its first bound and one bytes', async () => {
    const { folder, output, base, config } = await repository();
    await writeFile(join(folder, 'large.txt'), 'x'.repeat(100));
    await writeFile(join(folder, 'small.txt'), 'small\n');

    collectCommits(folder, output, base, LIMITS, config);

    const commits = JSON.parse(
      await readFile(join(output, 'commits.json'), 'utf8'),
    ) as { changes: { path: string; blob: string }[] }[];
    const blob = (path: string) =>
      commits[0]?.changes.find((change) => change.path === path)?.blob ?? '';
    expect((await stat(join(output, 'files', blob('large.txt')))).size).toBe(
      LIMITS.fileBytes + 1,
    );
    expect(
      await readFile(join(output, 'files', blob('small.txt')), 'utf8'),
    ).toBe('small\n');
  });

  // Fails if someone collects from a history the cloned commit is not in,
  // whose commits could not be replayed on it.
  it('refuses history the cloned commit is no ancestor of', async () => {
    const { folder, output, git, config } = await repository();
    const base = await git('rev-parse', 'HEAD');
    await git('checkout', '--quiet', '--orphan', 'other');
    await git('commit', '--quiet', '--message', 'Rewritten');

    expect(() => {
      collectCommits(folder, output, base, LIMITS, config);
    }).toThrow(
      expect.objectContaining({ code: HISTORY_REWRITTEN }) as CollectRefused,
    );
  });

  // Fails if someone drops a bound, so a history the publish refuses is
  // copied out file by file first.
  it('refuses more commits, or more changes in one, than the publish takes', async () => {
    const { folder, output, base, git, config } = await repository();
    for (const name of ['a', 'b']) {
      await writeFile(join(folder, name), name);
      await git('add', name);
      await git('commit', '--quiet', '--message', name);
    }
    expect(() => {
      collectCommits(folder, output, base, { ...LIMITS, commits: 1 }, config);
    }).toThrow(
      expect.objectContaining({ code: PAST_THE_BOUNDS }) as CollectRefused,
    );
    expect(() => {
      collectCommits(
        folder,
        `${output}-2`,
        base,
        {
          ...LIMITS,
          changesPerCommit: 0,
        },
        config,
      );
    }).toThrow(
      expect.objectContaining({ code: PAST_THE_BOUNDS }) as CollectRefused,
    );
  });
});
