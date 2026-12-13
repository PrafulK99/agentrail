import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = join(import.meta.dirname, '..', '..', 'images/prebuilt.sh');

/**
 * The run base or the browser image for this checkout's files, under `tag`:
 * pulled from GitHub's registry, or built when it has none for these files
 * (`images/prebuilt.sh`). A failure throws with the script's own output.
 */
export async function prebuiltImage(
  name: 'base' | 'browser',
  tag: string,
): Promise<void> {
  const { stdout } = await run(SCRIPT, [name], {
    maxBuffer: 64 * 1024 * 1024,
  });
  await run('docker', ['tag', stdout.trim(), tag]);
}

/** Local build contexts consumed by the discovery Dockerfile, in dependency order. */
export function missingDiscoveryBuilds(
  tokens: string,
  readiness: string,
  contracts: string,
): string[] {
  return [tokens, readiness, contracts].filter(
    (pkg) =>
      !existsSync(join(pkg, 'dist/index.js')) ||
      (pkg === contracts && !existsSync(join(pkg, 'dist/json-lines.js'))),
  );
}
