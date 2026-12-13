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
import { type HookQuestion, questionsOf } from './hook-questions.ts';

/** One user message in Claude Code's stream-json input. */
function userMessage(text: string): string {
  return JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text }] },
  });
}

/**
 * Claude Code, kept live through `--input-format stream-json`: each message
 * is a line on its stdin, and it waits for the next one until stdin closes.
 *
 * Measured on 2026-10-18: a turn ends with a `result` event, after which the
 * agent waits for the next message; closing stdin then ends it with 0. Its
 * ask tool reaches the driver through the PreToolUse hook rather than the
 * stream (`hook-questions.ts`).
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly note: (text: string) => void;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  /** Hook questions still waiting on the persona, released at `end`. */
  private readonly hooked = new Map<AgentQuestion, HookQuestion>();
  /** What the agent has said since its last turn ended. */
  private said: string[] = [];
  private failed = false;

  constructor(agent: AgentProcess, note: (text: string) => void) {
    this.agent = agent;
    this.note = note;
  }

  start(prompt: string): void {
    this.agent.write(userMessage(prompt));
    this.signals.run(async () => {
      for await (const line of this.agent.lines) {
        this.signals.push({ kind: 'output', line });
        this.read(line);
      }
    });
  }

  /** A call to `AskUserQuestion`, handed over by the hook. */
  hookAsked(question: HookQuestion): void {
    const { text, options } = questionsOf(question.input);
    const signal: AgentQuestion = { kind: 'asked', via: 'tool', text, options };
    this.hooked.set(signal, question);
    this.answerers.set(signal, (reply) => {
      this.hooked.delete(signal);
      question.answer(reply);
    });
    this.signals.push(signal);
  }

  events(): AsyncIterable<AgentSignal> {
    return this.signals.read();
  }

  deliver(reply: string, to: AgentQuestion): void {
    this.answerers.get(to)?.(reply);
    this.answerers.delete(to);
  }

  async end(): Promise<number> {
    // A hook still waiting holds Claude inside the tool call, and closing
    // stdin does not reach it: let each go with no answer first, so Claude
    // ends its turn and then reads the closed input.
    for (const question of this.hooked.values()) question.release();
    this.hooked.clear();
    this.agent.closeInput();
    const status = await this.agent.exited;
    return this.failed && status === 0 ? 1 : status;
  }

  private read(line: string): void {
    const event = parseObject(line);
    const type = stringField(event, 'type');
    if (type === 'assistant') {
      for (const block of arrayField(field(event, 'message'), 'content')) {
        const text = stringField(block, 'text');
        if (stringField(block, 'type') === 'text' && text !== undefined) {
          this.said.push(text);
        }
      }
      return;
    }
    if (type !== 'result') return;
    if (field(event, 'is_error') === true) {
      // The turn itself failed -- a refused request, a spent balance -- and
      // its result says so; there is nothing for anyone to answer.
      this.note(`claude's turn failed: ${stringField(event, 'result') ?? ''}`);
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
      this.agent.write(userMessage(reply));
    });
    this.signals.push(signal);
  }
}
