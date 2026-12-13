/**
 * The install probe (runtime LLD 11, steps 4): installs one CLI release as
 * the agent's user, reads `<cli> --help`, then `<cli> <sub> --help` for each
 * subcommand that help lists, and prints one JSON line per output:
 *
 *   {"commandPath":[],"helpText":"…"}
 *   {"commandPath":["emails"],"helpText":"…"}
 *
 * An install command that fails, or leaves no `<cli>` to run, prints one
 * line `{"failed":"<the installer's own words>"}` and exits 3, which the
 * runner reports as the probe's cause. Anything else that goes wrong is ours,
 * and exits 1 with the reason on stderr.
 *
 * Node runs it as it is: it imports nothing beyond its own image's files.
 */

import { spawnSync } from 'node:child_process';

import { readSubcommands } from './subcommands.ts';

const INSTALL_FAILED = 3;

const [cli, installCommand] = process.argv.slice(2);

/**
 * Prints the probe's lines and gives its exit code. Node exits once stdout
 * has been written, so nothing here calls `process.exit`: on a pipe that
 * would cut a long line short.
 */
function probe(cliName: string, install: string): number {
  const failed = (words: string): number => {
    process.stdout.write(`${JSON.stringify({ failed: words })}\n`);
    return INSTALL_FAILED;
  };

  const installed = spawnSync('bash', ['-c', install], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: Infinity,
  });
  if (installed.error !== undefined) throw installed.error;
  if (installed.status !== 0) {
    return failed(
      installed.stderr.trim() ||
        installed.stdout.trim() ||
        `the install command exited ${String(installed.status)}`,
    );
  }

  /** One `--help`: stdout, or stderr when stdout is empty; none when no such program. */
  const help = (commandPath: readonly string[]): string | undefined => {
    const ran = spawnSync(cliName, [...commandPath, '--help'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: Infinity,
      env: { ...process.env, NO_COLOR: '1' },
    });
    if (ran.error !== undefined) {
      if ('code' in ran.error && ran.error.code === 'ENOENT') return undefined;
      throw ran.error;
    }
    return ran.stdout === '' ? ran.stderr : ran.stdout;
  };
  const print = (commandPath: readonly string[], helpText: string): void => {
    process.stdout.write(`${JSON.stringify({ commandPath, helpText })}\n`);
  };

  const top = help([]);
  if (top === undefined) {
    // No such program after the install: the install did not give the CLI.
    return failed(
      `the install command finished, but ${cliName} is not a command it installed`,
    );
  }
  print([], top);
  for (const sub of readSubcommands(cliName, top)) {
    const text = help([sub]);
    if (text !== undefined) print([sub], text);
  }
  return 0;
}

if (cli === undefined || installCommand === undefined) {
  process.stderr.write('usage: argus-probe <cli> <install command>\n');
  process.exitCode = 1;
} else {
  process.exitCode = probe(cli, installCommand);
}
