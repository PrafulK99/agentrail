import { readFile } from 'node:fs/promises';

import type { AgentAdapter, AgentQuestion } from './agent-adapter.ts';
import type { AgentProcess } from './agent-process.ts';
import { note } from './notes.ts';
import {
  type AskPersona,
  type PersonaAction,
  PERSONA_EARLIER_LIMIT,
  type PersonaExchange,
  personaAt,
} from './persona-client.ts';
import { personaRecord } from './persona-record.ts';
import { performAction } from './simulated-user.ts';

/**
 * The simulated user's own action (runtime LLD 7.1), done before the words
 * that go with it reach the agent; resolves with its line for the stream.
 */
export type ActOnAnswer = (
  action: PersonaAction,
  message: string,
) => Promise<string>;

/**
 * The loop every run image runs in place of a one-shot agent: start the agent
 * on the prompt, relay everything it prints, and whenever it asks something --
 * through its own ask tool, a sleep straight after a message, or the end of
 * its turn -- ask the run's persona and put the reply into the same live
 * session.
 *
 * The agent's lines are relayed the moment they arrive, also while a question
 * is with the persona: the runner stamps each line with when it arrived, and
 * a run that is stopped keeps everything the agent printed. Questions are
 * answered one at a time, in the order they were asked.
 *
 * It ends three ways:
 *
 * - the persona says the agent is not waiting (`null`): the agent is ended
 *   and its own status is the driver's, so a finished agent exits 0;
 * - the persona could not answer: the record line says why, the agent is
 *   ended, and the run ends finished with the agent's question as its last
 *   message -- the agent did nothing wrong;
 * - the agent stopped by itself: its own status.
 *
 * Resolves with the status to exit with, once everything the agent printed
 * has been written. Writes nothing but `write`'s lines.
 */
export async function drive(parts: {
  readonly adapter: AgentAdapter;
  readonly ask: AskPersona;
  readonly act: ActOnAnswer;
  readonly prompt: string;
  /** One line onto stdout. */
  readonly write: (line: string) => void;
  /** True once the run is being stopped: nothing more is asked. */
  readonly stopping?: () => boolean;
}): Promise<number> {
  const { adapter, ask, act, prompt, write } = parts;
  const stopping = parts.stopping ?? (() => false);
  let ending: Promise<number> | undefined;
  const endAgent = (status?: number) => {
    ending ??= adapter.end().then((own) => status ?? own);
  };
  let failure: { readonly error: unknown } | undefined;
  /** The last exchanges the persona replied to, oldest first. */
  const earlier: PersonaExchange[] = [];

  const answer = async (signal: AgentQuestion): Promise<void> => {
    if (ending !== undefined || stopping()) return;
    const via = signal.kind === 'asked' ? signal.via : 'turn';
    const asked = signal.text.trim();
    // A turn in which the agent said nothing asked nothing: it is done.
    if (asked === '') {
      endAgent();
      return;
    }
    const answered = await ask({
      via,
      agentText: asked,
      options: signal.kind === 'asked' ? signal.options : [],
      ...(earlier.length === 0 ? {} : { earlier: [...earlier] }),
    });
    write(personaRecord(via, asked, answered));
    if (answered.kind === 'failed') endAgent(0);
    else if (answered.reply === null) endAgent();
    else {
      earlier.push({ asked, reply: answered.reply });
      if (earlier.length > PERSONA_EARLIER_LIMIT) earlier.shift();
      // The hands before the words: the agent reads "Done." only once the
      // link is open or the button clicked, as it would from a person.
      if (answered.action !== undefined) {
        write(await act(answered.action, answered.reply));
      }
      await adapter.deliver(answered.reply, signal);
    }
  };

  adapter.start(prompt);
  let questions = Promise.resolve();
  for await (const signal of adapter.events()) {
    if (signal.kind === 'output') {
      write(signal.line);
      continue;
    }
    questions = questions
      .then(() => answer(signal))
      .then(undefined, (error: unknown) => {
        // A fault of ours while answering ends the agent, and is raised once
        // its lines are all written.
        failure ??= { error };
        endAgent();
      });
  }
  await questions;
  if (failure !== undefined) throw failure.error;
  endAgent();
  return ending ?? adapter.end();
}

/**
 * The driver as a process: the prompt from `/input/prompt`, the persona at
 * the run's own base URL, stdout as the record's stream. Each agent's
 * `main.ts` builds its adapter and calls this.
 *
 * A SIGTERM -- the entrypoint forwards the runner's stop -- goes on to the
 * agent; once the agent has gone and its last lines are written, the driver
 * exits 143, without waiting on a question still with the persona, so the
 * entrypoint collects the session inside the stop's grace. A fault in the
 * driver itself is ours and goes to the notes, never to stderr, which is the
 * agent's.
 */
export function runDriver(parts: {
  readonly agent: AgentProcess;
  readonly adapter: AgentAdapter;
  /** The run's base URL at the credential gateway; it holds the token. */
  readonly personaBase: string;
}): void {
  const { agent, adapter, personaBase } = parts;
  const exit = (status: number) => {
    // Every relayed line is on stdout before the process goes.
    process.stdout.write('', () => {
      process.exit(status);
    });
  };

  let stopping = false;
  let relayed: () => void = () => undefined;
  const allRelayed = new Promise<void>((resolve) => {
    relayed = resolve;
  });
  const write = (line: string) => {
    process.stdout.write(`${line}\n`);
  };

  process.on('SIGTERM', () => {
    stopping = true;
    note('the driver received SIGTERM, ending the agent');
    agent.signal('SIGTERM');
    void Promise.all([agent.exited, allRelayed]).then(() => {
      exit(143);
    });
  });

  // What the agent prints is relayed by `drive`; this wrapper says when the
  // last of it has been, which a stop waits for.
  const relaying: AgentAdapter = {
    start: (prompt) => {
      adapter.start(prompt);
    },
    events: async function* () {
      yield* adapter.events();
      relayed();
    },
    deliver: (reply, to) => adapter.deliver(reply, to),
    end: () => adapter.end(),
  };

  Promise.all([readFile('/input/prompt', 'utf8'), browserEndpoint()])
    .then(([prompt, cdpEndpoint]) =>
      drive({
        adapter: relaying,
        ask: personaAt(personaBase),
        act: (action, message) =>
          performAction({ action, message, cdpEndpoint, personaBase }),
        prompt,
        write,
        stopping: () => stopping,
      }),
    )
    .then(
      (status) => {
        exit(stopping ? 143 : status);
      },
      (error: unknown) => {
        note(
          `the driver failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
        agent.signal('SIGTERM');
        exit(1);
      },
    );
}

/**
 * The browser's CDP endpoint from `/input/browser`, or `undefined` for a run
 * with no browser, which the runner gives no such file.
 */
async function browserEndpoint(): Promise<string | undefined> {
  try {
    return (await readFile('/input/browser', 'utf8')).trim();
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** A variable the entrypoint has already required, read for the driver. */
export function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new TypeError(`${name} is not set, and the entrypoint requires it`);
  }
  return value;
}
