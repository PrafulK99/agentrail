import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import {
  breakingChanges,
  undeclared,
  type CatalogEntry,
} from '../modules/agent-tools/breaking-changes.js';

/**
 * Fails when the catalog breaks an agent and the release notes do not say so. CI runs it on a pull request against its base:
 *
 *   agent-tools-breaking HEAD^1
 *
 * Paths are the repository's, so it runs from anywhere inside it.
 */

// Core's published agent tool catalog and release notes.
const SNAPSHOT = 'apps/api/agent-tools.json';
const NOTES = 'apps/api/agent-tools-changes.md';

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function resolvePathAtRef(
  ref: string,
  root: string,
  candidates: readonly string[],
): string | null {
  for (const candidate of candidates) {
    if (
      git(
        'ls-tree',
        '--name-only',
        ref,
        '--',
        `${root}/${candidate}`,
      ).trim() !== ''
    ) {
      return candidate;
    }
  }
  return null;
}

const {
  positionals: [baseRef],
} = parseArgs({ allowPositionals: true });
if (!baseRef) throw new Error('Usage: agent-tools-breaking <base-ref>');

git('rev-parse', '--verify', `${baseRef}^{commit}`);
const root = git('rev-parse', '--show-toplevel').trim();
// Empty for a base from before the catalog existed, which has nothing to
// break. Fall back to the pre-layout path when comparing across the move.
const baseSnapshotPath = resolvePathAtRef(baseRef, root, [SNAPSHOT]);
const base = baseSnapshotPath
  ? (JSON.parse(
      git('show', `${baseRef}:${baseSnapshotPath}`),
    ) as CatalogEntry[])
  : [];
const head = JSON.parse(
  readFileSync(`${root}/${SNAPSHOT}`, 'utf8'),
) as CatalogEntry[];
const notesPaths = [`${root}/${NOTES}`];
const added = git('diff', '-M', baseRef, '--', ...notesPaths)
  .split('\n')
  .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
  .map((line) => line.slice(1));

const changes = breakingChanges(base, head);
const missing = undeclared(changes, added);
for (const change of changes) {
  const mark = missing.includes(change) ? 'undeclared' : 'declared';
  console.log(`${mark}: ${change.tool} ${change.change}`);
}
if (missing.length > 0) {
  console.error(
    `${String(missing.length)} breaking change(s) to agent tools are not declared. ` +
      `Add a line starting "- Breaking:" that names each tool in backticks to ${NOTES}.`,
  );
  process.exitCode = 1;
}
