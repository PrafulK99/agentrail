import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type {
  AgentAdapter,
  AgentQuestion,
} from '../../images/base/driver/agent-adapter.ts';
import type { AgentProcess } from '../../images/base/driver/agent-process.ts';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'agent-streams');

/**
 * An agent's stdout as it was captured in a measured run (2026-10-18), played
 * back in place of the live agent: each line the agent printed, in order,
 * regardless of what the adapter writes back. The captures are the spike
 * drivers' stdout -- the agent's own protocol lines -- with the run token and
 * the gateway's address scrubbed, the ids made synthetic (the fixtures'
 * README lists them), and the delta and progress notifications no adapter
 * reads left out.
 */
export function capturedLines(fixture: string): string[] {
  return readFileSync(join(FIXTURES, fixture), 'utf8')
    .split('\n')
    .filter((line) => line !== '');
}

export interface ReplayedAgent {
  readonly process: AgentProcess;
  /** What the adapter wrote to the agent's stdin, parsed. */
  readonly written: unknown[];
  readonly signalled: string[];
}

export function replayedAgent(fixture: string): ReplayedAgent {
  const lines = capturedLines(fixture);
  const written: unknown[] = [];
  const signalled: string[] = [];
  let exit: (status: number) => void = () => undefined;
  const exited = new Promise<number>((resolve) => {
    exit = resolve;
  });
  async function* stdout(): AsyncIterable<string> {
    for (const line of lines) {
      yield line;
      // A turn of the event loop between lines, as a pipe gives one.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return {
    process: {
      lines: stdout(),
      write(line) {
        written.push(JSON.parse(line));
      },
      closeInput() {
        exit(0);
      },
      signal(name) {
        signalled.push(name);
        exit(143);
      },
      exited,
    },
    written,
    signalled,
  };
}

/**
 * Plays the driver's part against a replayed agent: every question the
 * adapter signals, answered with `reply`, until the stream runs out.
 */
export async function questionsAnswered(
  adapter: AgentAdapter,
  reply: string,
): Promise<AgentQuestion[]> {
  const asked: AgentQuestion[] = [];
  for await (const signal of adapter.events()) {
    if (signal.kind === 'output') continue;
    asked.push(signal);
    await adapter.deliver(reply, signal);
  }
  return asked;
}
