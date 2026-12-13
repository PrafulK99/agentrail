import type {
  AgentAdapter,
  AgentQuestion,
  AgentSignal,
} from '../../base/driver/agent-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import {
  arrayField,
  field,
  parseObject,
  stringField,
} from '../../base/driver/json.ts';
import { AgentSignals } from '../../base/driver/signal-queue.ts';

/** One `prompt` command in Pi's RPC mode: a user message that starts a run. */
function promptCommand(message: string): string {
  return JSON.stringify({ type: 'prompt', message });
}

/**
 * Pi, kept live through `pi --mode rpc`: plain JSON lines, a command on its
 * stdin and its responses and session events on its stdout, until its stdin
 * closes (Pi's docs/rpc.md; not JSON-RPC).
 *
 * Pi has no ask tool, so a question is the end of a turn: `agent_settled` is
 * Pi saying it will not go on by itself -- no retry, compaction or queued
 * message left (docs/json.md) -- where `agent_end` can still be followed by
 * an automatic retry. The reply goes in as the next `prompt`, which Pi takes
 * without a `streamingBehavior` because nothing is running then.
 *
 * Measured on 1.5.2 with a stand-in endpoint: a request the endpoint refused
 * ends in an assistant `message_end` with `stopReason: "error"` and the
 * refusal in `errorMessage`, then `agent_settled`; a connection that failed
 * is first retried (`auto_retry_start`), and only the last attempt's message
 * says how the turn ended.
 */
export class PiAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly note: (text: string) => void;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  /** What the agent has said since its last turn ended. */
  private said: string[] = [];
  /** How the turn's latest assistant message failed, if it did. */
  private turnError: string | undefined;
  private failed = false;
  /** The run's base URL, which holds the run token. */
  private readonly baseUrl: string;

  constructor(
    agent: AgentProcess,
    note: (text: string) => void,
    baseUrl: string,
  ) {
    this.agent = agent;
    this.note = note;
    this.baseUrl = baseUrl;
  }

  start(prompt: string): void {
    this.agent.write(promptCommand(prompt));
    this.signals.run(async () => {
      for await (const line of this.agent.lines) {
        this.signals.push({ kind: 'output', line });
        this.read(line);
      }
    });
  }

  events(): AsyncIterable<AgentSignal> {
    return this.signals.read();
  }

  deliver(reply: string, to: AgentQuestion): void {
    this.answerers.get(to)?.(reply);
    this.answerers.delete(to);
  }

  async end(): Promise<number> {
    // Closing stdin is Pi's orderly shutdown: it finishes what is pending and
    // exits (docs/rpc.md).
    this.agent.closeInput();
    const status = await this.agent.exited;
    return this.failed && status === 0 ? 1 : status;
  }

  private read(line: string): void {
    const event = parseObject(line);
    switch (stringField(event, 'type')) {
      case 'response':
        if (stringField(event, 'command') === 'prompt') this.accepted(event);
        return;
      case 'message_end':
        this.heard(field(event, 'message'));
        return;
      case 'agent_settled':
        this.settled();
        return;
      case undefined:
      default:
        return;
    }
  }

  /**
   * A prompt Pi refused, or one an extension command consumed, starts no
   * run, so no `agent_settled` will follow it: the run would wait for one
   * until its budget ran out.
   */
  private accepted(response: unknown): void {
    if (field(response, 'success') !== true) {
      throw new Error(
        `pi refused the prompt: ${stringField(response, 'error') ?? ''}`,
      );
    }
    if (stringField(field(response, 'data'), 'disposition') === 'handled') {
      throw new Error('pi handled the prompt without starting a run');
    }
  }

  /** A finished message: the agent's own text, and how it ended. */
  private heard(message: unknown): void {
    if (stringField(message, 'role') !== 'assistant') return;
    for (const block of arrayField(message, 'content')) {
      const text = stringField(block, 'text');
      if (stringField(block, 'type') === 'text' && text !== undefined) {
        this.said.push(text);
      }
    }
    this.turnError =
      stringField(message, 'stopReason') === 'error'
        ? (stringField(message, 'errorMessage') ?? '')
        : undefined;
  }

  private settled(): void {
    if (this.turnError !== undefined) {
      // The turn itself failed -- a refused request, a spent balance -- and
      // there is nothing for anyone to answer.
      // Not measured for a failed connection, which can name the request's
      // URL; the URL holds the run token, and the note is logged as it is.
      this.note(
        `pi's turn failed: ${this.turnError.replaceAll(this.baseUrl, '<gateway>')}`,
      );
      this.failed = true;
      this.agent.closeInput();
      return;
    }
    const signal: AgentQuestion = {
      kind: 'turn-ended',
      text: this.said.join('\n\n'),
    };
    this.said = [];
    this.answerers.set(signal, (reply) => {
      this.agent.write(promptCommand(reply));
    });
    this.signals.push(signal);
  }
}
