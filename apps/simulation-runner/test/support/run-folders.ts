import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';

/**
 * Removes a run folder a test made. The containers write into it as the
 * agent's uid -- `trust_run_ca` makes `~/.pki/nssdb`, Cursor's image
 * `~/.cursor` -- and on Linux this test's own user may not delete inside a
 * directory another uid made. So it is emptied as root in a container of
 * `image`, as the folder is that container's to own, then removed.
 */
export async function removeRunFolder(
  path: string,
  image: string,
): Promise<void> {
  const emptied = await new Promise<number | null>((done, fail) => {
    const child = spawn(
      'docker',
      [
        'run',
        '--rm',
        '--user',
        '0:0',
        '--entrypoint',
        'find',
        '--mount',
        `type=bind,source=${path},target=/run-folder`,
        image,
        '/run-folder',
        '-mindepth',
        '1',
        '-delete',
      ],
      { stdio: 'ignore' },
    );
    child.on('error', fail);
    child.on('close', done);
  });
  if (emptied !== 0) {
    throw new Error(`emptying ${path} as root exited ${String(emptied)}`);
  }
  await rm(path, { recursive: true, force: true });
}
