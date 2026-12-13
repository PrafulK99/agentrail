import type { PersonaOption } from '../../base/driver/agent-adapter.ts';
import { AcpAdapter, type AcpRequest } from '../../base/driver/acp-adapter.ts';
import type { AgentProcess } from '../../base/driver/agent-process.ts';
import { arrayField, field, stringField } from '../../base/driver/json.ts';

/**
 * Grok's ask tool, `ask_user_question`, reaches the client as its own
 * blocking request. ACP sends an extension method with a leading `_` on the
 * wire (agent-client-protocol 0.10.4, `ext_method`), and Grok names it
 * `x.ai/ask_user_question` (xai-grok-shell, acp_session_impl/spawn.rs).
 */
const ASK_USER_QUESTION = '_x.ai/ask_user_question';

/**
 * Grok's plan approval, sent when the agent leaves plan mode. Grok's own
 * headless client approves it, as nobody is there to (xai-grok-pager,
 * headless/ext_protocol.rs); unanswered in that shape, the turn fails.
 */
const EXIT_PLAN_MODE = '_x.ai/exit_plan_mode';

/**
 * Grok's own notice that a turn is over, sent before its `session/prompt`
 * answer: `{ sessionId, promptId, stopReason, agentResult }`. Measured on
 * 1.0.77: a failed model call ends the turn with `stopReason: "error"` and
 * the provider's message as `agentResult` -- "API error (status 400 Bad
 * Request): invalid_request_error: Your credit balance is too low ..." --
 * and `session/prompt` is then answered with a JSON-RPC error.
 */
const PROMPT_COMPLETE = '_x.ai/session/prompt_complete';

/**
 * Grok Build, kept live through `grok agent stdio` (the base's `AcpAdapter`).
 *
 * Measured on 2026-11-12 with 1.0.77: `initialize` and `session/new` answer
 * with `XAI_API_KEY` in the environment and no `authenticate` call, and
 * `session/new` takes the run's MCP servers (`mcpServers`), so none is
 * written to a file.
 *
 * Its question, from the source (xai-grok-tools,
 * grok_build/ask_user_question/types.rs, `AskUserQuestionExtRequest`): params
 * `{ sessionId, toolCallId, questions: [{ question, options: [{ label,
 * description }] }], mode }`. The answer is `AskUserQuestionExtResponse`:
 * `{ outcome: "accepted", answers: { <question>: [<label>...] }, annotations:
 * { <question>: { notes } } }`. The persona replies in words, not a label, so
 * each question is answered the way Grok's own UI answers a typed reply:
 * `["Other"]` with the words as its notes (views/question_view.rs,
 * `build_accepted_response`). Grok shows the model `"<question>"="Other" user
 * notes: <reply>` for each (ask_user_question/format.rs).
 */
export class GrokBuildAdapter extends AcpAdapter {
  constructor(
    agent: AgentProcess,
    note: (text: string) => void,
    mcpServers: readonly unknown[],
  ) {
    super(agent, note, {
      name: 'grok-build',
      mcpServers,
      answerRequest: answerGrokRequest,
      turnFailure: grokTurnFailure,
    });
  }
}

/** A turn that ended on a failed model call: its `PROMPT_COMPLETE` says so. */
function grokTurnFailure(message: unknown): string | undefined {
  if (stringField(message, 'method') !== PROMPT_COMPLETE) return undefined;
  const params = field(message, 'params');
  if (stringField(params, 'stopReason') !== 'error') return undefined;
  return stringField(params, 'agentResult') ?? '';
}

function answerGrokRequest(request: AcpRequest): boolean {
  if (request.method === EXIT_PLAN_MODE) {
    request.respond({ outcome: 'approved' });
    return true;
  }
  if (request.method !== ASK_USER_QUESTION) return false;
  const questions = arrayField(request.params, 'questions').flatMap(
    (question) => {
      const text = stringField(question, 'question');
      return text === undefined ? [] : [{ text, question }];
    },
  );
  request.ask(
    {
      kind: 'asked',
      via: 'tool',
      text: questions.map(({ text }) => text).join('\n\n'),
      options: questions.flatMap(({ question }) =>
        arrayField(question, 'options').flatMap((option): PersonaOption[] => {
          const label = stringField(option, 'label');
          if (label === undefined) return [];
          const description = stringField(option, 'description');
          return [
            description === undefined ? { label } : { label, description },
          ];
        }),
      ),
    },
    (reply) => {
      // One reply for every question it asked at once.
      request.respond({
        outcome: 'accepted',
        answers: Object.fromEntries(
          questions.map(({ text }) => [text, ['Other']]),
        ),
        annotations: Object.fromEntries(
          questions.map(({ text }) => [text, { notes: reply }]),
        ),
      });
    },
  );
  return true;
}
