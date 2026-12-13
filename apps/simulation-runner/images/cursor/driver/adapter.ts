import type {
  AgentAdapter,
  AgentSignal,
} from '../../base/driver/agent-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import { field, parseObject, stringField } from '../../base/driver/json.ts';
import { SignalQueue } from '../../base/driver/signal-queue.ts';

/** What one Cursor turn spent, as its print-mode `result` line says. */
export interface CursorTurnUsage {
  readonly requestId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/**
 * Cursor in print mode, one process per turn: `agent -p --output-format
 * stream-json … <prompt>`, then `… --resume <session_id> <reply>` for each
 * persona reply.
 *
 * Why not `agent acp`, which keeps one session live: Cursor's ACP never says
 * what a turn used (its `session/prompt` answer carries only a stop reason, a
 * bug Cursor has acknowledged), and the gateway cannot read Cursor's binary
 * traffic, so a run kept live through ACP spent nothing anyone could count.
 * Print mode ends each turn on a `result` line with the turn's `usage` and
 * its `request_id`. Measured in the run image on 2026-11-21: `--resume`
 * continues the same session headless, `usage` is the turn's own (41 output
 * tokens after a turn of 495), and `request_id` differs per turn.
 *
 * Cursor asks in plain text at the end of a turn -- its own ask tool is not
 * answered, and no measured run called it -- so a question is a turn ending
 * here as it was under ACP, and the reply is the next turn's prompt. Its MCP
 * servers come from `~/.cursor/mcp.json`, which the entrypoint writes.
 *
 * `process` is the run's agent as the driver sees it: a stop goes to the
 * turn that is running, and it has exited once the last turn has.
 */
export class CursorAdapter implements AgentAdapter {
  readonly process: AgentProcess;
  private readonly command: readonly string[];
  private readonly spawn: (argv: readonly string[]) => AgentProcess;
  private readonly note: (text: string) => void;
  private readonly reportUsage: (usage: CursorTurnUsage) => Promise<void>;
  private readonly signals = new SignalQueue<AgentSignal>();
  private failure: { readonly error: unknown } | undefined;
  private current: AgentProcess | undefined;
  private sessionId: string | undefined;
  /** The current turn's closing message, as its `result` line gives it. */
  private said = '';
  /** How the last turn ended: its status, 1 for a result that is an error. */
  private lastStatus = 0;
  private stopped = false;
  private ended = false;
  private readonly reports = new Set<Promise<void>>();
  private finish: (status: number) => void = () => undefined;
  private readonly finished: Promise<number>;

  constructor(options: {
    /** `agent -p --output-format stream-json …`, with no prompt. */
    readonly command: readonly string[];
    readonly spawn: (argv: readonly string[]) => AgentProcess;
    readonly note: (text: string) => void;
    /** Sends a turn's usage on; resolves once it is taken or refused. */
    readonly reportUsage: (usage: CursorTurnUsage) => Promise<void>;
  }) {
    this.command = options.command;
    this.spawn = options.spawn;
    this.note = options.note;
    this.reportUsage = options.reportUsage;
    this.finished = new Promise<number>((resolve) => {
      this.finish = resolve;
    });
    this.process = {
      lines: (async function* () {})(),
      write: (line) => this.current?.write(line),
      closeInput: () => this.current?.closeInput(),
      signal: (name) => {
        this.stopped = true;
        if (this.current === undefined) this.close();
        else this.current.signal(name);
      },
      exited: this.finished,
    };
  }

  // `--` ends the options: measured on 2026-11-21, a prompt or reply that
  // starts with "-" (a markdown bullet) is otherwise refused as an unknown
  // option and the turn fails.
  start(prompt: string): void {
    this.turn([...this.command, '--', prompt]);
  }

  async *events(): AsyncIterable<AgentSignal> {
    yield* this.signals;
    if (this.failure !== undefined) throw this.failure.error;
  }

  deliver(reply: string): void {
    if (this.sessionId === undefined) {
      throw new Error(
        'cursor printed no session_id, so its session cannot be resumed',
      );
    }
    this.turn([...this.command, '--resume', this.sessionId, '--', reply]);
  }

  async end(): Promise<number> {
    this.ended = true;
    const running = this.current;
    let status = this.lastStatus;
    if (running === undefined) {
      this.close();
    } else {
      // Ended by us in the middle of a turn is the driver's doing, as under
      // ACP: the agent is not the one that failed.
      running.signal('SIGTERM');
      await running.exited;
      status = 0;
    }
    // The last turn's usage is part of the run, so it is sent before the
    // driver exits; a stop does not wait (the driver exits on `exited`).
    await Promise.all(this.reports);
    return status;
  }

  private turn(argv: readonly string[]): void {
    if (this.stopped || this.ended) {
      this.close();
      return;
    }
    const agent = this.spawn(argv);
    // Measured: `agent -p` with an open stdin waits on it after its turn, so
    // nothing is ever written to it and it is closed at once.
    agent.closeInput();
    this.current = agent;
    this.read(agent).then(
      (status) => {
        this.current = undefined;
        this.lastStatus = status;
        if (this.stopped || this.ended) {
          this.close();
          return;
        }
        // A failed turn asked nothing: the driver ends the agent, and the
        // run's status is the turn's.
        this.signals.push({
          kind: 'turn-ended',
          text: status === 0 ? this.said : '',
        });
      },
      (error: unknown) => {
        this.failure ??= { error };
        this.close();
      },
    );
  }

  private async read(agent: AgentProcess): Promise<number> {
    this.said = '';
    let isError = false;
    for await (const line of agent.lines) {
      this.signals.push({ kind: 'output', line });
      const event = parseObject(line);
      if (event === undefined) continue;
      this.sessionId = stringField(event, 'session_id') ?? this.sessionId;
      if (stringField(event, 'type') !== 'result') continue;
      isError = field(event, 'is_error') === true;
      this.said = stringField(event, 'result') ?? '';
      const usage = usageOf(event);
      if (usage === undefined) {
        this.note('cursor ended a turn with no usage on its result line');
      } else {
        const sent = this.reportUsage(usage);
        this.reports.add(sent);
        void sent.finally(() => this.reports.delete(sent));
      }
    }
    const status = await agent.exited;
    if (isError) {
      this.note(`cursor's turn failed: ${this.said}`);
      return status === 0 ? 1 : status;
    }
    return status;
  }

  private close(): void {
    this.signals.close();
    this.finish(this.lastStatus);
  }
}

function count(value: unknown, name: string): number | undefined {
  const found = field(value, name);
  return typeof found === 'number' && Number.isInteger(found) && found >= 0
    ? found
    : undefined;
}

/** A `result` line's usage and request id, when it has both whole. */
export function usageOf(event: unknown): CursorTurnUsage | undefined {
  const requestId = stringField(event, 'request_id');
  const usage = field(event, 'usage');
  const inputTokens = count(usage, 'inputTokens');
  const outputTokens = count(usage, 'outputTokens');
  const cacheReadTokens = count(usage, 'cacheReadTokens');
  const cacheWriteTokens = count(usage, 'cacheWriteTokens');
  if (
    requestId === undefined ||
    inputTokens === undefined ||
    outputTokens === undefined ||
    cacheReadTokens === undefined ||
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    requestId,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}
