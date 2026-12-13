import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { finished, PassThrough, type Readable } from 'node:stream';
import { jsonLines } from '@agentrail/contracts/json-lines';

import { note } from './notes.ts';

/**
 * The agent's process, as an adapter sees it: lines out, lines in, a signal,
 * and how it ended. An adapter never spawns anything itself, so a test can
 * hand it a recorded stream in place of a live agent.
 */
export interface AgentProcess {
  /** Its stdout, one line at a time, ending when it closes. */
  readonly lines: AsyncIterable<string>;
  /** One line to its stdin. */
  write(line: string): void;
  /** Closes its stdin, which is how a stdio agent is told there is no more. */
  closeInput(): void;
  signal(name: NodeJS.Signals): void;
  /** Its exit status; a signal is 128 + its number, as a shell reports it. */
  readonly exited: Promise<number>;
}

/** How long a dead agent's stdout may stay silent before it is closed. */
const AFTER_EXIT_QUIET_MS = 1_000;

/**
 * Starts the agent in the driver's own working directory (`/workspace`, the
 * image's) and environment, with `extraEnvironment` added. Its stderr is the
 * container's: what the agent writes there is evidence and passes untouched.
 */
export function spawnAgent(
  argv: readonly string[],
  options: {
    readonly extraEnvironment?: Readonly<Record<string, string>>;
  } = {},
): AgentProcess {
  const [command, ...rest] = argv;
  if (command === undefined) {
    throw new TypeError('no agent command was given to the driver');
  }
  const child = spawn(command, rest, {
    env: { ...process.env, ...options.extraEnvironment },
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  // The agent's own exit, not its pipes closing: a process it left running --
  // a dev server it started -- can hold its stdout open for ever, and how the
  // agent ended must not wait on that.
  const exited = new Promise<number>((resolve) => {
    // A command that cannot be started at all is what a shell reports as 127.
    child.on('error', (error) => {
      note(`could not start ${command}: ${error.message}`);
      resolve(127);
    });
    child.on('exit', (code, signal) => {
      resolve(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
    });
  });

  // A write after the agent has gone fails with EPIPE, and an unhandled
  // stream error would end the driver; the agent's own exit is what says how
  // it ended, so the failed write is narrated and nothing more.
  child.stdin.on('error', (error) => {
    note(`could not write to ${command}: ${error.message}`);
  });

  return {
    lines: agentLines(child.stdout, exited),
    write(line) {
      child.stdin.write(`${line}\n`);
    },
    closeInput() {
      child.stdin.end();
    },
    signal(name) {
      child.kill(name);
    },
    exited,
  };
}

export function agentLines(stdout: Readable, exited: Promise<unknown>) {
  // A descendant can inherit stdout and hold it open after the agent exits.
  // Count silence only while the pipe can deliver data. A slow adapter pauses
  // the pipe and may leave bytes from the agent waiting to be read.
  const output = stdout.pipe(new PassThrough());
  let quiet: NodeJS.Timeout | undefined;
  const closeWhenQuiet = () => {
    clearTimeout(quiet);
    if (!stdout.readableFlowing) return;
    quiet = setTimeout(() => {
      stdout.unpipe(output);
      output.end();
      stdout.destroy();
    }, AFTER_EXIT_QUIET_MS);
  };
  void exited.then(() => {
    if (stdout.destroyed) return;
    closeWhenQuiet();
    stdout.on('pause', closeWhenQuiet);
    stdout.on('resume', closeWhenQuiet);
    stdout.on('data', closeWhenQuiet);
  });
  stdout.on('error', (error) => output.destroy(error));
  // Observe output errors even before the adapter starts iterating. The
  // iterator still rejects with the stream's stored error.
  finished(output, () => clearTimeout(quiet));
  stdout.on('close', () => {
    clearTimeout(quiet);
  });

  return jsonLines(output.iterator({ destroyOnReturn: false }));
}
