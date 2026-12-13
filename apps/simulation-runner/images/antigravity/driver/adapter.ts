import { AcpAdapter } from '../../base/driver/acp-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import { field, parseObject, stringField } from '../../base/driver/json.ts';

/** The id of the one request this file sends itself; the adapter's are numbers. */
const MODEL_REQUEST = 'argus-model';

/**
 * The agent's process with the run's model chosen in its session, before the
 * adapter's first prompt reaches it.
 *
 * Measured on 1.5.7: `agy acp` has no `--model` flag and ignores the `model`
 * key in its settings file, so every session starts on its own default,
 * Gemini 3.1 Pro. The model is a session option, set with
 * `session/set_config_option` (`configId` `model`, a value such as
 * `gemini-3.8-flash`, which is also the model named on the wire). The base
 * adapter prompts the moment `session/new` is answered, so that answer is
 * held here: the option is set first, and only once agy has answered it does
 * the adapter see the session. Both answers are relayed as they came.
 *
 * An answer with an error -- measured: `Unknown model ID: gemini-4-carbon`
 * for a model agy does not offer -- is passed on alone. The adapter's
 * `answered` treats any error as the agent failing and ends it, so the run
 * never starts work on a model nobody asked for.
 */
export function withModelChosen(
  agent: AgentProcess,
  model: string,
): AgentProcess {
  async function* lines(): AsyncGenerator<string> {
    let held: string | undefined;
    let chosen = false;
    for await (const line of agent.lines) {
      const message = parseObject(line);
      if (!chosen && held === undefined) {
        const sessionId = stringField(field(message, 'result'), 'sessionId');
        if (sessionId !== undefined && field(message, 'method') === undefined) {
          held = line;
          agent.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: MODEL_REQUEST,
              method: 'session/set_config_option',
              params: { sessionId, configId: 'model', value: model },
            }),
          );
          continue;
        }
      }
      yield line;
      if (held !== undefined && field(message, 'id') === MODEL_REQUEST) {
        chosen = true;
        if (field(message, 'error') === undefined) yield held;
        held = undefined;
      }
    }
  }
  return {
    lines: lines(),
    write: (line) => {
      agent.write(line);
    },
    closeInput: () => {
      agent.closeInput();
    },
    signal: (name) => {
      agent.signal(name);
    },
    exited: agent.exited,
  };
}

/**
 * The prefix of the line agy's log gets for the same failure, holding the
 * provider's words: measured, `agent executor error: generating and
 * executing: Error 404, Message: models/gemini-x is not found for API version
 * v1beta, Status: NOT_FOUND, Details: []`.
 */
const EXECUTOR_ERROR = 'agent executor error: ';

/**
 * What agy prints into the chat when a model call has failed for good, after
 * its own retries. Measured on 1.5.8 against a stand-in provider: the first
 * for an error answer (404, and 429 after eight attempts), the second for a
 * connection that fails every attempt. Measured again on 1.5.8 with a key
 * Google refuses (400): from one run to the next, the first line or its log's
 * executor error line, the provider's words included. Each time the turn then
 * ends with `stopReason: "end_turn"`, as a finished one does.
 */
const TURN_FAILED = [
  'Agent execution terminated due to error.',
  'There was a network issue connecting to the server, please try again.',
  EXECUTOR_ERROR,
];

/**
 * The provider's words for the last failed turn, from agy's log: its last
 * executor error line, with the gateway's address for the run -- the run
 * token is in it, and a failed call's URL can be in the line -- left out.
 */
export function lastExecutorError(log: string, gatewayUrl: string): string {
  const line = log
    .split('\n')
    .filter((entry) => entry.includes(EXECUTOR_ERROR))
    .at(-1);
  if (line === undefined) return 'agy logged no executor error';
  return line
    .slice(line.indexOf(EXECUTOR_ERROR) + EXECUTOR_ERROR.length)
    .replaceAll(gatewayUrl, '<gateway>');
}

/**
 * Antigravity, kept live through `agy acp` (the base's `AcpAdapter`).
 *
 * Measured on 1.5.7 without a provider key: no `authenticate` call -- with
 * `modelProvider: "gemini"` in its settings and `GEMINI_API_KEY` in the
 * environment, `session/new` answers at once. Its MCP servers come from its
 * own `mcp_config.json`, which the entrypoint writes, so `session/new` hands
 * it none.
 *
 * Its documented question form is ACP elicitation, shown only to a client
 * that declares it; the base adapter declares none, so by the same document
 * a question arrives in chat and is answered at the end of the turn.
 */
export class AntigravityAdapter extends AcpAdapter {
  /** `failure` reads the provider's words for a failed turn (agy's log). */
  constructor(
    agent: AgentProcess,
    note: (text: string) => void,
    failure: () => string,
  ) {
    super(agent, note, {
      name: 'antigravity',
      turnFailure: (message) => {
        const update = field(field(message, 'params'), 'update');
        const text = stringField(field(update, 'content'), 'text') ?? '';
        return stringField(update, 'sessionUpdate') === 'agent_message_chunk' &&
          TURN_FAILED.some((line) => text.includes(line))
          ? failure()
          : undefined;
      },
    });
  }
}
