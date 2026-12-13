import { createServer } from 'node:net';

import { arrayField, isObject, stringField } from '../../base/driver/json.ts';

/**
 * Claude Code's ask tool, `AskUserQuestion`, answered while the tool call is
 * still open. A PreToolUse hook (`hook.ts`) is what Claude Code runs before
 * the tool; it hands the tool's input to the driver over a unix socket the
 * driver owns, waits for the persona's reply, and gives the tool its answers.
 * The hook never reaches the network itself: the driver is the one place that
 * asks the persona and writes the record line.
 *
 * Measured on 2026-10-18: under `--print`, the tool is offered only when a
 * permission-prompt tool is configured (`approve-tool.ts`), and a hook that
 * allows it with `answers` filled in is answered without anyone at a terminal.
 */

/**
 * One ask, as the hook passed it on: the tool's input, and how to answer.
 * `release` lets the hook go with no answer, when the agent is being ended
 * without one: the hook then blocks the call and Claude Code ends its turn,
 * where a hook left waiting would hold the agent until the run's budget.
 */
export interface HookQuestion {
  readonly input: unknown;
  answer(reply: string): void;
  release(): void;
}

/** The socket the hook finds the driver at, in the agent's environment. */
export const SOCKET_VARIABLE = 'AGENTRAIL_DRIVER_SOCKET';

/**
 * Listens at `path`; each connection is one question: a line of JSON
 * `{ input }`, answered with a line of JSON `{ reply }`, or closed with
 * nothing when there is no answer.
 */
export async function listenForHookQuestions(
  path: string,
  onQuestion: (question: HookQuestion) => void,
): Promise<void> {
  const server = createServer((connection) => {
    let buffer = '';
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end === -1) return;
      const sent: unknown = JSON.parse(buffer.slice(0, end));
      onQuestion({
        input: isObject(sent) ? sent.input : undefined,
        answer(reply) {
          connection.end(`${JSON.stringify({ reply })}\n`);
        },
        release() {
          connection.end();
        },
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, resolve);
  });
  // The driver exits when the agent does; the socket must not keep it alive.
  server.unref();
}

/** The questions in an `AskUserQuestion` input, as the persona reads them. */
export function questionsOf(input: unknown): {
  readonly text: string;
  readonly options: readonly { label: string; description?: string }[];
} {
  const questions = arrayField(input, 'questions');
  return {
    text: questions
      .map((question) => stringField(question, 'question') ?? '')
      .join('\n\n'),
    options: questions.flatMap((question) =>
      arrayField(question, 'options').flatMap((option) => {
        const label = stringField(option, 'label');
        if (label === undefined) return [];
        const description = stringField(option, 'description');
        return [description === undefined ? { label } : { label, description }];
      }),
    ),
  };
}

/**
 * What the hook prints for Claude Code: the call allowed, with its input
 * carrying the answers -- one reply for every question, keyed by the
 * question's own text, which is how `AskUserQuestion` reads them.
 */
export function answeredHookOutput(input: unknown, reply: string): unknown {
  const questions = arrayField(input, 'questions');
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: {
        questions,
        answers: Object.fromEntries(
          questions.map((question) => [
            stringField(question, 'question') ?? '',
            reply,
          ]),
        ),
      },
    },
  };
}
