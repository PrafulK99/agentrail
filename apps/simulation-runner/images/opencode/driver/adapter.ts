import type {
  AgentAdapter,
  AgentQuestion,
  AgentSignal,
} from '../../base/driver/agent-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import {
  type HttpAnswer,
  openEventStream,
  requestText,
} from '../../base/driver/http.ts';
import {
  arrayField,
  field,
  parseObject,
  stringField,
} from '../../base/driver/json.ts';
import { AgentSignals } from '../../base/driver/signal-queue.ts';

/** OpenCode's own HTTP server, as the adapter uses it. */
export interface OpenCodeServer {
  request(method: string, path: string, body?: unknown): Promise<HttpAnswer>;
  /** Its event stream: each event's JSON, once the server has answered. */
  subscribe(): Promise<{
    readonly status: number;
    readonly data: AsyncIterable<string>;
    close(): void;
  }>;
}

export function openCodeServerAt(base: string): OpenCodeServer {
  return {
    request: (method, path, body) =>
      requestText(`${base}${path}`, method, body),
    subscribe: () => openEventStream(`${base}/event`),
  };
}

/** How `opencode serve` starts the line it prints once it answers requests. */
const LISTENING = 'opencode server listening';

/**
 * The errors a connection to the local server raises when the server has
 * gone: the server's own exit status says the rest.
 */
function connectionGone(error: unknown): boolean {
  const code = field(error, 'code');
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE'
  );
}

/**
 * What a failed turn says: the provider's own message for a failed model
 * call. Not the answer whole: measured on 1.19.5, its error carries the
 * request's URL, and the URL holds the run token.
 */
function failureOf(answer: HttpAnswer, error: unknown): string {
  return (
    stringField(field(error, 'data'), 'message') ??
    stringField(error, 'name') ??
    `${String(answer.status)} ${answer.body}`
  );
}

/**
 * OpenCode, kept live through `opencode serve`: one session over HTTP, its
 * events from the server's event stream, one message per turn.
 *
 * Measured on 2026-10-18: a session created with no permission rules of its
 * own offers the agent its `question` tool, whose question arrives as a
 * `question.asked` event and is answered by a reply to that question while
 * the turn waits; posting a message returns when the turn has ended. Every
 * event is relayed as one line, as `opencode run --format json` printed its
 * own events before.
 */
export class OpenCodeAdapter implements AgentAdapter {
  private readonly agent: AgentProcess;
  private readonly server: OpenCodeServer;
  private readonly model: {
    readonly providerID: string;
    readonly modelID: string;
  };
  private readonly note: (text: string) => void;
  /** The server's stdout, taken at once: see the constructor. */
  private readonly stdout: AsyncIterator<string>;
  private readonly signals = new AgentSignals();
  private readonly answerers = new Map<
    AgentQuestion,
    (reply: string) => void
  >();
  private sessionId: string | undefined;
  private closeEvents: (() => void) | undefined;
  /** Each message's role, so only the agent's own text is read as said. */
  private readonly roles = new Map<string, string>();
  private readonly seenParts = new Set<string>();
  /** What the agent has said since the last message it was given. */
  private said: string[] = [];
  private failed = false;
  private ending = false;
  private exitedByItself = false;

  constructor(
    agent: AgentProcess,
    server: OpenCodeServer,
    model: string,
    note: (text: string) => void,
  ) {
    this.agent = agent;
    this.server = server;
    const slash = model.indexOf('/');
    this.model = {
      providerID: model.slice(0, slash),
      modelID: model.slice(slash + 1),
    };
    this.note = note;
    // Taken here, in the tick the server was spawned in, not in `start`: the
    // driver reads the prompt first, and a line printed before anything
    // reads `lines` is lost -- the banner with it, and the run would wait for
    // it for ever.
    this.stdout = agent.lines[Symbol.asyncIterator]();
    void agent.exited.then(() => {
      this.exitedByItself = !this.ending;
    });
  }

  start(prompt: string): void {
    this.signals.run(() => this.open(prompt));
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
    this.closeEvents?.();
    this.agent.signal('SIGTERM');
    const status = await this.agent.exited;
    if (this.exitedByItself) return status;
    return this.failed ? 1 : 0;
  }

  private ask(signal: AgentQuestion, answer: (reply: string) => void): void {
    this.answerers.set(signal, answer);
    this.signals.push(signal);
  }

  private async open(prompt: string): Promise<void> {
    // Its stdout is a banner, not events: every line goes to the notes. The
    // server accepts connections before it answers them -- measured on
    // 1.19.3, a request in the first ~200 ms is never answered, and the run
    // waited on it until its budget ran out -- and prints its banner only
    // once it answers, so nothing is asked of it before that line. OpenCode's
    // own SDK waits for the same line. A server that exits first has said all
    // it will, in its status.
    const lines = this.stdout;
    for (;;) {
      const line = await lines.next();
      if (line.done === true) return;
      this.note(line.value);
      if (line.value.startsWith(LISTENING)) break;
    }
    this.signals.run(async () => {
      let line = await lines.next();
      while (line.done !== true) {
        this.note(line.value);
        line = await lines.next();
      }
    });
    const events = await this.server.subscribe();
    if (events.status !== 200) {
      throw new TypeError(
        `opencode answered its event stream with ${String(events.status)}`,
      );
    }
    this.closeEvents = () => {
      events.close();
    };
    const created = await this.server.request('POST', '/session', {});
    this.sessionId = stringField(parseObject(created.body), 'id');
    if (created.status !== 200 || this.sessionId === undefined) {
      throw new TypeError(
        `opencode answered its new session with ${String(created.status)}: ${created.body}`,
      );
    }
    this.signals.run(() => this.relay(events.data));
    this.signals.run(() => this.send(prompt));
  }

  private async relay(data: AsyncIterable<string>): Promise<void> {
    try {
      for await (const line of data) {
        this.signals.push({ kind: 'output', line });
        this.read(line);
      }
    } catch (error: unknown) {
      // Closed under it: by `end`, or by the server going.
      if (!connectionGone(error)) throw error;
    }
  }

  private read(line: string): void {
    const event = parseObject(line);
    const properties = field(event, 'properties');
    switch (stringField(event, 'type')) {
      case 'message.updated': {
        const info = field(properties, 'info');
        const id = stringField(info, 'id');
        const role = stringField(info, 'role');
        if (id !== undefined && role !== undefined) this.roles.set(id, role);
        return;
      }
      case 'message.part.updated':
        this.heard(field(properties, 'part'));
        return;
      case 'question.asked': {
        if (stringField(properties, 'sessionID') !== this.sessionId) return;
        const id = stringField(properties, 'id');
        const questions = arrayField(properties, 'questions');
        this.ask(
          {
            kind: 'asked',
            via: 'tool',
            text: questions
              .map((question) => stringField(question, 'question') ?? '')
              .join('\n\n'),
            options: questions.flatMap((question) =>
              arrayField(question, 'options').flatMap((option) => {
                const label = stringField(option, 'label');
                if (label === undefined) return [];
                const description = stringField(option, 'description');
                return [
                  description === undefined
                    ? { label }
                    : { label, description },
                ];
              }),
            ),
          },
          (reply) => {
            // One reply for every question it asked at once.
            this.signals.run(async () => {
              const replied = await this.server.request(
                'POST',
                `/question/${id ?? ''}/reply`,
                { answers: questions.map(() => [reply]) },
              );
              // A reply OpenCode did not take leaves its turn waiting for one
              // for ever: the run ends here, not at its budget.
              if (replied.status !== 200) {
                throw new Error(
                  `opencode answered the reply to its question with ${String(replied.status)}: ${replied.body}`,
                );
              }
            });
          },
        );
        return;
      }
      case undefined:
      default:
        return;
    }
  }

  /** A finished text part of one of the agent's own messages. */
  private heard(part: unknown): void {
    const id = stringField(part, 'id');
    const text = stringField(part, 'text');
    const messageId = stringField(part, 'messageID');
    if (
      id === undefined ||
      text === undefined ||
      messageId === undefined ||
      stringField(part, 'type') !== 'text' ||
      field(field(part, 'time'), 'end') === undefined ||
      this.roles.get(messageId) !== 'assistant' ||
      this.seenParts.has(id)
    ) {
      return;
    }
    this.seenParts.add(id);
    if (text !== '') this.said.push(text);
  }

  /** One message; it answers when the agent's turn is over. */
  private async send(text: string): Promise<void> {
    let answer;
    try {
      answer = await this.server.request(
        'POST',
        `/session/${this.sessionId ?? ''}/message`,
        { model: this.model, parts: [{ type: 'text', text }] },
      );
    } catch (error: unknown) {
      if (connectionGone(error)) return;
      throw error;
    }
    const message = parseObject(answer.body);
    const error = field(field(message, 'info'), 'error');
    if (answer.status !== 200 || (error !== undefined && error !== null)) {
      this.note(`opencode's turn failed: ${failureOf(answer, error)}`);
      this.failed = true;
      this.ending = true;
      this.closeEvents?.();
      this.agent.signal('SIGTERM');
      return;
    }
    // The answer holds the agent's last message whole; a part whose event
    // has not arrived yet is read from here instead.
    for (const part of arrayField(message, 'parts')) {
      const id = stringField(part, 'id');
      const said = stringField(part, 'text');
      if (stringField(part, 'type') !== 'text' || id === undefined) continue;
      if (this.seenParts.has(id) || said === undefined) continue;
      this.seenParts.add(id);
      if (said !== '') this.said.push(said);
    }
    const ended: AgentQuestion = {
      kind: 'turn-ended',
      text: this.said.join('\n\n'),
    };
    this.said = [];
    this.ask(ended, (reply) => {
      this.signals.run(() => this.send(reply));
    });
  }
}
