import type {
  AgentAdapter,
  AgentQuestion,
  AgentSignal,
} from './agent-adapter.ts';
import type { AgentProcess } from './agent-process.ts';
import { arrayField, field, parseObject, stringField } from './json.ts';
import { JsonRpcPeer } from './json-rpc.ts';
import { AgentSignals } from './signal-queue.ts';

/** A request the agent sent us that the protocol itself does not define. */
export interface AcpRequest {
  readonly method: string;
  readonly params: unknown;
  /** Answers the request; the agent waits for this. */
  respond(result: unknown): void;
  /**
   * Hands the persona a question the request asked, and answers the request
   * with `answer(reply)` once it has replied.
   */
  ask(signal: AgentQuestion, answer: (reply: string) => void): void;
}

export interface AcpOptions {
  /** The agent's name in the image's notes. */
  readonly name: string;
  /**
   * The MCP servers `session/new` hands the agent, in the protocol's shape,
   * for an agent that takes them there rather than from its own files.
   */
  readonly mcpServers?: readonly unknown[];
  /**
   * An agent's own request, outside the protocol: true when it was answered.
   * Any other is noted and answered with an empty result, so the agent is
   * never left waiting on us.
   */
  readonly answerRequest?: (request: AcpRequest) => boolean;
  /**
   * The provider's words when this line of the agent's says its turn ended
   * on a failed model call, for an agent whose stream shows it its own way.
   * The turn is then the agent failing: it is noted as Claude Code's and
   * Codex's are, nobody is asked anything, and the agent ends with status 1.
   */
  readonly turnFailure?: (message: unknown) => string | undefined;
}

/**
 * An agent kept live through the Agent Client Protocol: JSON-RPC over its
 * stdio. One session; each `session/prompt` is a turn, and its answer is the
 * turn ending.
 *
 * Measured with Cursor on 2026-10-18: no `authenticate` call is needed when
 * the agent's key is in its environment, and the process does not exit when
 * its stdin closes, so it is ended with a signal.
 */
export class AcpAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly note: (text: string) => void;
  private readonly options: AcpOptions;
  private readonly rpc: JsonRpcPeer;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  private prompt = '';
  private sessionId: string | undefined;
  /** What the agent has said since its last tool call. */
  private said = '';
  private failed = false;
  /** The current turn ended on a failed model call (`turnFailure`). */
  private turnFailed = false;
  /** Set once we have asked it to stop, so its exit can be told apart. */
  private ending = false;
  private exitedByItself = false;

  constructor(
    agent: AgentProcess,
    note: (text: string) => void,
    options: AcpOptions,
  ) {
    this.agent = agent;
    this.note = note;
    this.options = options;
    this.rpc = new JsonRpcPeer(agent);
    void agent.exited.then(() => {
      this.exitedByItself = !this.ending;
    });
  }

  start(prompt: string): void {
    this.prompt = prompt;
    this.rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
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
    this.ending = true;
    this.agent.signal('SIGTERM');
    const status = await this.agent.exited;
    // Ended by us after its last turn is the agent finishing; a process that
    // went by itself first says how in its own status.
    // A failed turn is the agent failing, however its process then went.
    if (this.exitedByItself)
      return this.turnFailed && status === 0 ? 1 : status;
    return this.failed ? 1 : 0;
  }

  private ask(signal: AgentQuestion, answer: (reply: string) => void): void {
    this.answerers.set(signal, answer);
    this.signals.push(signal);
  }

  private prompted(text: string): void {
    this.rpc.request('session/prompt', {
      sessionId: this.sessionId,
      prompt: [{ type: 'text', text }],
    });
  }

  private read(line: string): void {
    const parsed = parseObject(line);
    if (parsed === undefined) return;
    const failure = this.options.turnFailure?.(parsed);
    if (failure !== undefined) {
      this.note(`${this.options.name}'s turn failed: ${failure}`);
      this.turnFailed = true;
      this.failed = true;
    }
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
        if (message.method === 'session/update') {
          const update = field(message.params, 'update');
          const kind = stringField(update, 'sessionUpdate');
          if (kind === 'agent_message_chunk') {
            this.said += stringField(field(update, 'content'), 'text') ?? '';
          } else if (kind === 'tool_call') {
            // What it said before a tool call is narration of its work; a
            // question only counts if it is what the agent ended on.
            this.said = '';
          }
        }
        return;
    }
  }

  private answered(
    method: string | undefined,
    result: unknown,
    error: unknown,
  ): void {
    if (error !== undefined) {
      this.note(
        `${this.options.name} answered ${method ?? 'a request'} with ${JSON.stringify(error)}`,
      );
      this.failed = true;
      this.ending = true;
      this.agent.signal('SIGTERM');
      return;
    }
    if (method === 'initialize') {
      this.rpc.request('session/new', {
        cwd: '/workspace',
        mcpServers: this.options.mcpServers ?? [],
      });
    } else if (method === 'session/new') {
      this.sessionId = stringField(result, 'sessionId');
      this.prompted(this.prompt);
    } else if (method === 'session/prompt') {
      // A failed turn says nothing, so nobody is asked: the driver ends it.
      const text = this.turnFailed ? '' : this.said;
      this.said = '';
      this.ask({ kind: 'turn-ended', text }, (reply) => {
        this.prompted(reply);
      });
    }
  }

  private requested(id: unknown, method: string, params: unknown): void {
    if (method === 'session/request_permission') {
      // The agent is launched asking for none; one that comes anyway is
      // allowed, as nobody is there to approve it.
      const options = arrayField(params, 'options');
      const allow =
        options.find((option) =>
          (stringField(option, 'kind') ?? '').includes('allow'),
        ) ?? options[0];
      this.rpc.respond(id, {
        outcome: {
          outcome: 'selected',
          optionId: stringField(allow, 'optionId') ?? 'allow-once',
        },
      });
      return;
    }
    const answered = this.options.answerRequest?.({
      method,
      params,
      respond: (result) => {
        this.rpc.respond(id, result);
      },
      ask: (signal, answer) => {
        this.ask(signal, answer);
      },
    });
    if (answered === true) return;
    this.note(
      `${this.options.name} asked ${method}, which the driver does not handle`,
    );
    this.rpc.respond(id, {});
  }
}
