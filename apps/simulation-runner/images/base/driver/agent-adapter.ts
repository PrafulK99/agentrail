/**
 * What the driver needs from an agent, and nothing about any one agent.
 *
 * Each agent's image has one adapter: it starts the agent in a session that
 * stays live, turns what the agent prints into signals, and puts a reply into
 * that same session. The driver (`driver.ts`) runs the loop around it and
 * holds no knowledge of any agent -- the same split as the runner and its
 * images, one level down.
 */

/** One choice the agent offered with its question, as the agent wrote it. */
export interface PersonaOption {
  readonly label: string;
  readonly description?: string;
}

/**
 * How the agent showed it was asking: its own ask tool, a sleep straight after
 * a message (Codex), or the end of its turn in plain text.
 */
export type PersonaVia = 'tool' | 'sleep' | 'turn';

export type AgentSignal =
  /** A line the agent printed, relayed to stdout exactly as it came. */
  | { readonly kind: 'output'; readonly line: string }
  /** The agent is waiting on an answer now, inside a turn that is still open. */
  | {
      readonly kind: 'asked';
      readonly via: 'tool' | 'sleep';
      readonly text: string;
      readonly options: readonly PersonaOption[];
    }
  /**
   * The agent's turn is over. `text` is everything it said in that turn, not
   * only its last message: measured, Codex asked in one message and ended on
   * "I'll wait for your choices", which holds no question at all.
   */
  | { readonly kind: 'turn-ended'; readonly text: string };

/** A signal the persona is asked about. */
export type AgentQuestion = Exclude<AgentSignal, { kind: 'output' }>;

export interface AgentAdapter {
  /** Launches the agent's session with the run's prompt. */
  start(prompt: string): void;
  /**
   * Everything the agent does, in order. It ends when the agent has stopped,
   * by itself or through `end`.
   */
  events(): AsyncIterable<AgentSignal>;
  /** Puts the persona's reply into the live session, answering `to`. */
  deliver(reply: string, to: AgentQuestion): void | Promise<void>;
  /**
   * Ends the agent and resolves with how it ended: 0 when it finished its
   * work, which is what being ended after its last turn means.
   */
  end(): Promise<number>;
}
