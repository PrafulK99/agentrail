import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import type { RunWorkspace } from '../execution/run-workspace.js';

/**
 * The code as the agent left it, as one file.
 *
 * `node_modules` is excluded and nothing else is. On a measured realistic run
 * the agent wrote 34 KB across three files and `npm install` produced 4.6 MB
 * it did not write, so the archive is what the agent actually produced rather
 * than what a package manager fetched. Restoring it then depends on the
 * lockfile the agent committed and on a registry that still carries those
 * versions -- a guarantee traded knowingly for about seventeen times less
 * storage on every run, forever (the archive is stored uncompressed).
 *
 * `.git` stays. It is the difference between deriving a diff from the archive
 * alone and having to reconstruct a baseline, and unlike `node_modules` it is
 * small on the repositories this product runs against.
 */
export type WorkspaceArchive =
  | { readonly kind: 'archived'; readonly path: string }
  | { readonly kind: 'failed'; readonly reason: string };

const EXCLUDED = 'node_modules';

export function archiveWorkspace(
  workspace: RunWorkspace,
): Promise<WorkspaceArchive> {
  const path = join(workspace.root, 'workspace.tar');
  const argv = ['--exclude', EXCLUDED, '-C', workspace.code, '-cf', path, '.'];

  return new Promise<WorkspaceArchive>((resolve) => {
    // `tar` the way a person would run it, for the same reason the container
    // is started with `docker`: the exact command is reproducible by hand.
    const child = spawn('tar', argv, {
      stdio: ['ignore', 'ignore', 'pipe'],
      // macOS `tar` writes an AppleDouble `._` entry beside every file unless
      // this is set, which would put metadata the agent never wrote into the
      // record.
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const errors: Buffer[] = [];
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));

    once(child, 'close')
      .then((closed: unknown[]) => {
        const code = typeof closed[0] === 'number' ? closed[0] : null;
        resolve(
          code === 0
            ? { kind: 'archived', path }
            : {
                kind: 'failed',
                reason: describeFailure(
                  Buffer.concat(errors).toString('utf8').trim(),
                  code,
                ),
              },
        );
      })
      .catch((error: unknown) => {
        resolve({
          kind: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        });
      });
  });
}

function describeFailure(stderr: string, code: number | null): string {
  return stderr.length > 0
    ? `tar: ${stderr}`
    : `tar exited ${String(code ?? -1)}`;
}
