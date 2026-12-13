import type {
  AgentAdapter,
  AgentQuestion,
  AgentSignal,
  PersonaOption,
} from '../../base/driver/agent-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import {
  arrayField,
  field,
  parseObject,
  stringField,
} from '../../base/driver/json.ts';
import { JsonRpcPeer } from '../../base/driver/json-rpc.ts';
import { AgentSignals } from '../../base/driver/signal-queue.ts';

/**
 * Codex, kept live through `codex app-server`: JSON-RPC over its stdio, one
 * thread for the run, one turn per message we send.
 *
 * Measured on 2026-10-18 (gpt-6-luna, the default mode): asked to wait for an
 * answer, Codex either ends its turn in plain text -- sometimes on "I'll wait
 * for your choices", with no question mark anywhere in that last message -- or
 * starts a `sleep` straight after the message that asks. A sleep after a
 * message is answered by steering the turn that is still running; an ended
 * turn by starting the next one.
 */
export class CodexAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly model: string;
  private readonly note: (text: string) => void;
  private readonly rpc: JsonRpcPeer;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  private prompt = '';
  private threadId: string | undefined;
  /** What the agent has said since the last message it was given. */
  private said: string[] = [];
  /** The choices the agent attached to what it said, if any. */
  private offered: PersonaOption[] = [];
  /** The last item to complete, leaving out reasoning. */
  private lastItem: string | undefined;
  private failed = false;

  constructor(
    agent: AgentProcess,
    model: string,
    note: (text: string) => void,
  ) {
    this.agent = agent;
    this.model = model;
    this.note = note;
    this.rpc = new JsonRpcPeer(agent);
  }

  start(prompt: string): void {
    this.prompt = prompt;
    this.rpc.request('initialize', {
      clientInfo: { name: 'argus', title: null, version: '0' },
      capabilities: null,
    });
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
    // Codex's app-server exits once its stdin closes.
    this.agent.closeInput();
    const status = await this.agent.exited;
    return this.failed && status === 0 ? 1 : status;
  }

  private ask(signal: AgentQuestion, answer: (reply: string) => void): void {
    this.answerers.set(signal, answer);
    this.signals.push(signal);
  }

  private read(line: string): void {
    const parsed = parseObject(line);
    if (parsed === undefined) return;
    const message = this.rpc.read(parsed);
    if (message === undefined) return;
    switch (message.kind) {
      case 'response':
        this.answered(message.method, message.result, message.error);
        return;
      case 'request':
        this.requested(message.id, message.method, message.params);
        return;
      case 'notification':
        this.notified(message.method, message.params);
        return;
    }
  }

  private answered(
    method: string | undefined,
    result: unknown,
    error: unknown,
  ): void {
    if (error !== undefined) {
      // A step of ours the agent refused leaves nothing to wait for: the
      // run cannot go on, and Codex's own words say why.
      this.note(
        `codex answered ${method ?? 'a request'} with ${JSON.stringify(error)}`,
      );
      this.failed = true;
      this.agent.closeInput();
      return;
    }
    if (method === 'initialize') {
      this.rpc.notify('initialized');
      this.rpc.request('thread/start', {
        model: this.model,
        cwd: '/workspace',
        // No one is there to approve a command, and the container is the
        // isolation: a second sandbox inside it would deny the agent the
        // installs and builds a real user's agent performs.
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
      });
    } else if (method === 'thread/start') {
      this.threadId = stringField(field(result, 'thread'), 'id');
      this.rpc.request('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text: this.prompt }],
      });
    }
  }

  private requested(id: unknown, method: string, params: unknown): void {
    if (method === 'item/tool/requestUserInput') {
      const questions = arrayField(params, 'questions');
      this.ask(
        {
          kind: 'asked',
          via: 'tool',
          text: questions
            .map(
              (question) =>
                stringField(question, 'question') ??
                stringField(question, 'header') ??
                '',
            )
            .join('\n\n'),
          options: questions.flatMap((question) =>
            arrayField(question, 'options').flatMap(optionOf),
          ),
        },
        (reply) => {
          this.rpc.respond(id, {
            answers: Object.fromEntries(
              questions.map((question): [string, unknown] => [
                stringField(question, 'id') ?? '',
                { answers: [reply] },
              ]),
            ),
          });
        },
      );
      return;
    }
    // Approvals. The policy above asks for none; one that comes anyway is
    // accepted, as the policy says.
    this.rpc.respond(id, { decision: 'accept' });
  }

  private notified(method: string, params: unknown): void {
    if (method === 'item/started') this.itemStarted(params);
    else if (method === 'item/completed') this.itemCompleted(params);
    else if (method === 'turn/completed') this.turnCompleted(params);
  }

  private itemStarted(params: unknown): void {
    const type = stringField(field(params, 'item'), 'type');
    if (type === 'userMessage') {
      // What we gave it: everything it says from here answers that.
      this.said = [];
      this.offered = [];
      this.lastItem = undefined;
      return;
    }
    if (type !== 'sleep' || this.lastItem !== 'agentMessage') return;
    const turnId = stringField(params, 'turnId');
    this.ask(
      {
        kind: 'asked',
        via: 'sleep',
        text: this.said.join('\n\n'),
        options: this.offered,
      },
      (reply) => {
        this.rpc.request('turn/steer', {
          threadId: this.threadId,
          expectedTurnId: turnId,
          input: [{ type: 'text', text: reply }],
        });
      },
    );
  }

  private itemCompleted(params: unknown): void {
    const item = field(params, 'item');
    const type = stringField(item, 'type');
    if (type === 'agentMessage') {
      const text = stringField(item, 'text');
      if (text !== undefined && text !== '') this.said.push(text);
      // Codex attaches the choices it offers to the message that asks.
      this.offered.push(
        ...arrayField(item, 'questions')
          .flatMap((question) => arrayField(question, 'options'))
          .filter((option) => typeof option === 'string')
          .map((label) => ({ label })),
      );
    }
    if (type !== undefined && type !== 'reasoning') this.lastItem = type;
  }

  private turnCompleted(params: unknown): void {
    const turn = field(params, 'turn');
    if (stringField(turn, 'status') === 'failed') {
      this.note(`codex's turn failed: ${JSON.stringify(field(turn, 'error'))}`);
      this.failed = true;
      this.agent.closeInput();
      return;
    }
    const text = this.said.join('\n\n');
    this.said = [];
    this.offered = [];
    this.lastItem = undefined;
    this.ask({ kind: 'turn-ended', text }, (reply) => {
      this.rpc.request('turn/start', {
        threadId: this.threadId,
        input: [{ type: 'text', text: reply }],
      });
    });
  }
}

function optionOf(option: unknown): PersonaOption[] {
  const label = stringField(option, 'label');
  if (label === undefined) return [];
  const description = stringField(option, 'description');
  return [description === undefined ? { label } : { label, description }];
}
