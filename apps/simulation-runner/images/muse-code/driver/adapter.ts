import { randomBytes } from 'node:crypto';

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

/** One MCP server in the shape `session/start`'s `config.mcpServers` takes. */
export type MuseMcpServer =
  | {
      readonly transport: 'stdio';
      readonly command: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
    }
  | {
      readonly transport: 'streamableHttp';
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

/**
 * The longest answer `userInput/answer` takes: its `freeText` is "at most 500
 * characters" in the schema Muse ships (`muse schema generate-ts`, 1.4.18).
 */
const FREE_TEXT_LIMIT = 500;

/**
 * Muse Code, kept live through `muse serve`: the Muse Session Protocol, JSON-RPC
 * 2.0 over its stdio, one session for the run, one turn per message we send.
 * Method and field names are the published wire reference's
 * (https://meta-models.github.io/muse-code-sdk/1.4/generated/msp/) and the
 * schema the binary exports.
 *
 * Muse asks through its own `request_user_input` tool, which reaches the
 * client twice: a `userInput/request` the client acknowledges with `{}` and a
 * `userInput/requested` view event; the answer is a separate command,
 * `userInput/answer`. Approvals have the same two-frame shape, decided with
 * `approval/decide`. Either frame may be the first to arrive, so each prompt
 * is acted on once, by its id. A turn that ends without asking ends in
 * `turn/completed`, and the next message starts the next turn.
 */
export class MuseCodeAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly model: string;
  private readonly mcpServers: Readonly<Record<string, MuseMcpServer>>;
  private readonly note: (text: string) => void;
  private readonly rpc: JsonRpcPeer;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  /** Prompts and approval stages already acted on, by their own ids. */
  private readonly seen = new Set<string>();
  private prompt = '';
  private sessionId: string | undefined;
  /** What the agent has said since the last message it was given. */
  private said: string[] = [];
  private failed = false;

  constructor(
    agent: AgentProcess,
    model: string,
    mcpServers: Readonly<Record<string, MuseMcpServer>>,
    note: (text: string) => void,
  ) {
    this.agent = agent;
    this.model = model;
    this.mcpServers = mcpServers;
    this.note = note;
    this.rpc = new JsonRpcPeer(agent);
  }

  start(prompt: string): void {
    this.prompt = prompt;
    this.rpc.request('initialize', {
      clientInfo: { name: 'agentrail', title: 'Agentrail', version: '0' },
      // Servers handed over on `session/start` need this grant. Measured:
      // without it, `session/start` with `config.mcpServers` is refused
      // -32010 capabilityRequired.
      capabilities: {
        requestedCapabilities: this.hasMcpServers() ? ['sessionMcp'] : [],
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
    // Measured: `muse serve` exits 0 once its stdin closes, recording the
    // exit reason `stdin_closed`.
    this.agent.closeInput();
    const status = await this.agent.exited;
    return this.failed && status === 0 ? 1 : status;
  }

  private hasMcpServers(): boolean {
    return Object.keys(this.mcpServers).length > 0;
  }

  private ask(signal: AgentQuestion, answer: (reply: string) => void): void {
    this.answerers.set(signal, answer);
    this.signals.push(signal);
  }

  /** A command: every MSP command carries a client-minted UUIDv7. */
  private command(method: string, params: Record<string, unknown>): void {
    this.rpc.request(method, { commandId: uuidv7(), ...params });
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
      // run cannot go on, and Muse's own words say why.
      this.note(
        `muse answered ${method ?? 'a request'} with ${JSON.stringify(error)}`,
      );
      this.failed = true;
      this.agent.closeInput();
      return;
    }
    if (method === 'initialize') {
      this.rpc.notify('initialized');
      this.command('session/start', {
        workspaceRoot: '/workspace',
        modelId: this.model,
        // No one is there to approve a tool call, and the container is the
        // isolation. Approval is chosen on the wire, never by a `serve` flag.
        approvalMode: 'allowAll',
        ...(this.hasMcpServers()
          ? { config: { mcpServers: this.mcpServers } }
          : {}),
      });
    } else if (method === 'session/start') {
      this.sessionId = stringField(field(result, 'session'), 'sessionId');
      this.command('turn/start', {
        sessionId: this.sessionId,
        input: [{ type: 'text', text: this.prompt }],
      });
    }
  }

  private requested(id: unknown, method: string, params: unknown): void {
    if (method === 'userInput/request') {
      // The reply only says a client is showing the question; the answer is
      // its own command.
      this.rpc.respond(id, {});
      this.userInputRequested(params);
      return;
    }
    if (method === 'approval/request') {
      this.rpc.respond(id, {});
      this.approvalRequested(params);
      return;
    }
    // The schema names no other server request. One that comes anyway is
    // refused as a method we do not handle, as the SDK does by default.
    this.agent.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `unhandled server request: ${method}` },
      }),
    );
  }

  private notified(method: string, params: unknown): void {
    if (method === 'userInput/requested') this.userInputRequested(params);
    else if (method === 'approval/requested') this.approvalRequested(params);
    else if (method === 'item/completed') this.itemCompleted(params);
    else if (method === 'turn/completed') this.turnCompleted(params);
  }

  private userInputRequested(params: unknown): void {
    const userInputId = stringField(params, 'userInputId');
    if (userInputId === undefined || this.seen.has(userInputId)) return;
    this.seen.add(userInputId);
    const sessionId = stringField(params, 'sessionId');
    const turnId = stringField(params, 'turnId');
    const questions = arrayField(params, 'questions');
    // A prompt nobody engages with settles itself as timed out after its
    // `autoResolutionMs`; the persona takes its own time, so the countdown is
    // disarmed before it is asked.
    this.rpc.notify('userInput/engaged', { sessionId, userInputId });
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
        this.said = [];
        if (Array.from(reply).length <= FREE_TEXT_LIMIT) {
          this.command('userInput/answer', {
            sessionId,
            userInputId,
            answers: questions.map((question) => answerOf(question, reply)),
          });
          return;
        }
        // A reply longer than an answer may be still reaches the agent
        // whole: into the running turn as a message, and the prompt then
        // declined so the tool call stops waiting on it.
        this.command('turn/steer', {
          sessionId,
          expectedTurnId: turnId,
          input: [{ type: 'text', text: reply }],
        });
        this.command('userInput/cancel', {
          sessionId,
          userInputId,
          reason:
            'The answer is the next message, which is too long for this prompt.',
        });
      },
    );
  }

  private approvalRequested(params: unknown): void {
    const approvalId = stringField(params, 'approvalId');
    const requirement = field(params, 'currentRequirementId');
    // A multi-stage approval comes again for each stage under the same id;
    // each stage is decided once.
    const stage = `${approvalId ?? ''}:${JSON.stringify(requirement)}`;
    if (approvalId === undefined || this.seen.has(stage)) return;
    this.seen.add(stage);
    const choices = arrayField(params, 'availableChoices');
    // `allowAll` asks for none; one that comes anyway -- a protected write
    // is offered only allow-once and reject -- is approved, as the mode says.
    const choice =
      choices.find(
        (c) => stringField(c, 'decision') === 'approvedForSession',
      ) ??
      choices.find((c) => stringField(c, 'decision') === 'approved') ??
      choices.find((c) => stringField(c, 'decision')?.startsWith('approved'));
    const choiceId = stringField(choice, 'choiceId');
    if (choiceId === undefined) {
      this.note(
        `muse offered no approving choice for ${stringField(params, 'toolName') ?? 'a tool call'}: ${JSON.stringify(choices)}`,
      );
      return;
    }
    this.command('approval/decide', {
      sessionId: stringField(params, 'sessionId'),
      approvalId,
      requirementId: requirement,
      choiceId,
    });
  }

  private itemCompleted(params: unknown): void {
    // Only the run's own session: a subagent's messages belong to its own.
    if (stringField(params, 'sessionId') !== this.sessionId) return;
    const item = field(params, 'item');
    if (stringField(item, 'kind') !== 'agentMessage') return;
    const text = stringField(item, 'text');
    if (text !== undefined && text !== '') this.said.push(text);
  }

  private turnCompleted(params: unknown): void {
    if (stringField(params, 'sessionId') !== this.sessionId) return;
    if (stringField(params, 'terminal') === 'failed') {
      // Measured: a key the gateway refuses ends the turn here, `failed`
      // with `authRequired`, never as a JSON-RPC error.
      this.note(
        `muse's turn failed: ${JSON.stringify(field(params, 'error') ?? field(params, 'reason'))}`,
      );
      this.failed = true;
      this.agent.closeInput();
      return;
    }
    const text = this.said.join('\n\n');
    this.said = [];
    this.ask({ kind: 'turn-ended', text }, (reply) => {
      this.command('turn/start', {
        sessionId: this.sessionId,
        input: [{ type: 'text', text: reply }],
      });
    });
  }
}

/** One question's answer: the label itself when the reply is one offered. */
function answerOf(question: unknown, reply: string): Record<string, unknown> {
  const questionId = stringField(question, 'id');
  const single = stringField(field(question, 'selection'), 'mode') === 'single';
  const offered = arrayField(question, 'options').some(
    (option) => stringField(option, 'label') === reply.trim(),
  );
  return single && offered
    ? { questionId, selectedLabel: reply.trim() }
    : { questionId, freeText: reply };
}

function optionOf(option: unknown): PersonaOption[] {
  const label = stringField(option, 'label');
  if (label === undefined) return [];
  const description = stringField(option, 'description');
  return [description === undefined ? { label } : { label, description }];
}

/**
 * A UUIDv7 (RFC 9562): 48 bits of Unix milliseconds, then random bits with
 * the version and variant set. Measured: `muse serve` refuses any other
 * version ("invalid session/start commandId: expected UUIDv7"), and Node's
 * own `randomUUID` makes only version 4; the driver imports no package.
 */
export function uuidv7(): string {
  const bytes = randomBytes(16);
  const now = BigInt(Date.now());
  for (let index = 0; index < 6; index += 1) {
    bytes[index] = Number((now >> BigInt(8 * (5 - index))) & 0xffn);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
