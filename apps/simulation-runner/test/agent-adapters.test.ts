import { jsonLines } from '@agentrail/contracts/json-lines';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  AntigravityAdapter,
  lastExecutorError,
  withModelChosen,
} from '../images/antigravity/driver/adapter.ts';
import type {
  AgentAdapter,
  AgentQuestion,
} from '../images/base/driver/agent-adapter.ts';
import type { HttpAnswer } from '../images/base/driver/http.ts';
import { ClaudeCodeAdapter } from '../images/claude-code/driver/adapter.ts';
import {
  answeredHookOutput,
  type HookQuestion,
} from '../images/claude-code/driver/hook-questions.ts';
import { CodexAdapter } from '../images/codex/driver/adapter.ts';
import {
  CursorAdapter,
  type CursorTurnUsage,
} from '../images/cursor/driver/adapter.ts';
import { GrokBuildAdapter } from '../images/grok-build/driver/adapter.ts';
import { MuseCodeAdapter } from '../images/muse-code/driver/adapter.ts';
import { OpenClawAdapter } from '../images/openclaw/driver/adapter.ts';
import {
  OpenCodeAdapter,
  type OpenCodeServer,
} from '../images/opencode/driver/adapter.ts';
import { PiAdapter } from '../images/pi/driver/adapter.ts';
import {
  capturedLines,
  questionsAnswered,
  replayedAgent,
} from './support/replayed-agent.ts';

/**
 * Each agent's adapter, against what that agent actually printed in a
 * measured run: every one was told to ask which framework and database to use
 * before writing code, and waited. What is checked is what the driver acts on
 * -- the questions the adapter saw, in the agent's own words -- and what the
 * adapter wrote back into the live session to answer them.
 */

const REPLY = 'Use Next.js with SQLite. Keep it minimal.';
const ignore = () => undefined;

/** A run's base URL at the gateway, as an image is handed it. */
const GATEWAY =
  'http://host.docker.internal:3002/run/run_token_synthetic_1/anthropic';

function summary(question: AgentQuestion) {
  return question.kind === 'asked'
    ? { kind: question.kind, via: question.via, text: question.text }
    : { kind: question.kind, text: question.text };
}

describe('the Claude Code adapter', () => {
  it('reads the end of a turn as the agent waiting, and answers with its next message', async () => {
    const agent = replayedAgent('claude-code-plain-question.jsonl');
    const adapter = new ClaudeCodeAdapter(agent.process, ignore);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: expect.stringContaining(
          'Which framework and which database would you like',
        ) as string,
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(/^The todo app is built/) as string,
      },
    ]);
    // The prompt, then the reply, each as one stream-json user message.
    expect(agent.written.slice(0, 2)).toEqual([
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'the prompt' }],
        },
      },
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: REPLY }] },
      },
    ]);
  });

  it('asks about its ask tool through the hook, and the hook gives the tool its answers', async () => {
    const agent = replayedAgent('claude-code-ask-tool.jsonl');
    const adapter = new ClaudeCodeAdapter(agent.process, ignore);
    adapter.start('the prompt');
    // The tool's input, exactly as the agent called it in this run.
    const input = capturedLines('claude-code-ask-tool.jsonl')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .flatMap((event) =>
        event.type === 'assistant'
          ? (event.message as { content: { name?: string; input?: unknown }[] })
              .content
          : [],
      )
      .find((block) => block.name === 'AskUserQuestion')?.input;
    const answers: string[] = [];
    const hooked: HookQuestion = {
      input,
      answer(reply) {
        answers.push(reply);
      },
      release: ignore,
    };
    adapter.hookAsked(hooked);

    const asked = await questionsAnswered(adapter, REPLY);

    expect(asked[0]).toEqual({
      kind: 'asked',
      via: 'tool',
      text: 'Which framework should I use for the todo app?\n\nWhich database should I use?',
      options: expect.arrayContaining([
        {
          label: 'Next.js (React)',
          description: 'Full-stack React framework with API routes',
        },
        {
          label: 'SQLite',
          description: 'File-based, zero setup, ideal for a small app',
        },
      ]) as unknown,
    });
    expect(answers).toEqual([REPLY]);
    // Claude Code reads an answer per question, by the question's text.
    expect(answeredHookOutput(input, REPLY)).toMatchObject({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: {
          answers: {
            'Which framework should I use for the todo app?': REPLY,
            'Which database should I use?': REPLY,
          },
        },
      },
    });
  });
});

describe('the Codex adapter', () => {
  it('reads a sleep straight after a message as a question, and steers the running turn with the reply', async () => {
    const agent = replayedAgent('codex-sleep-question.jsonl');
    const adapter = new CodexAdapter(agent.process, 'gpt-6-luna', ignore);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'asked',
        via: 'sleep',
        text: expect.stringContaining(
          'Which framework and database would you like for the todo app?',
        ) as string,
      },
      {
        kind: 'turn-ended',
        text: expect.stringContaining(
          'Built the minimal Next.js todo app',
        ) as string,
      },
    ]);
    expect(asked[0]).toMatchObject({
      options: [
        { label: 'React + SQLite' },
        { label: 'Next.js + PostgreSQL' },
        { label: 'Vue + SQLite' },
      ],
    });
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      method: 'turn/steer',
      params: {
        threadId: 'thread_synthetic_1',
        expectedTurnId: 'turn_synthetic_1',
        input: [{ type: 'text', text: REPLY }],
      },
    });
  });

  it('asks about everything the agent said in its turn, not only its last message', async () => {
    const agent = replayedAgent('codex-wait-without-question-mark.jsonl');
    const adapter = new CodexAdapter(agent.process, 'gpt-6-luna', ignore);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, REPLY);

    expect(asked).toHaveLength(1);
    const [ended] = asked;
    expect(ended?.kind).toBe('turn-ended');
    expect(ended?.text).toContain(
      'Which framework and database should I use for the todo app?',
    );
    expect(ended?.text).toMatch(
      /I’ll wait for your framework and database choices before writing any code\.$/,
    );
  });

  it('answers an ended turn by starting the next one on the same thread', async () => {
    const agent = replayedAgent('codex-turn-question.jsonl');
    const adapter = new CodexAdapter(agent.process, 'gpt-6-luna', ignore);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: 'Which framework and database would you like for the todo app?',
      },
      {
        kind: 'turn-ended',
        text: expect.not.stringContaining('Which framework') as string,
      },
    ]);
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      method: 'turn/start',
      params: {
        threadId: 'thread_synthetic_1',
        input: [{ type: 'text', text: REPLY }],
      },
    });
  });
});

/** The print-mode command line the entrypoint hands the driver. */
const CURSOR_COMMAND = [
  'agent',
  '-p',
  '--output-format',
  'stream-json',
  '--model',
  'composer-2.5',
  '--force',
  '--trust',
  '--approve-mcps',
];
const CURSOR_SESSION = '3777f009-177a-410c-8621-ef7be1427cec';

/**
 * Cursor's turns, one process each, from the two turns measured in the
 * run-cursor image on 2026-11-21 (`cursor-print-turn-1.jsonl` and `-2`):
 * each spawn gets the next turn's lines, and what it was started with is
 * kept.
 */
function cursorTurns(turns: readonly { fixture: string; status?: number }[]) {
  const started: (readonly string[])[] = [];
  const reported: CursorTurnUsage[] = [];
  const adapter = new CursorAdapter({
    command: CURSOR_COMMAND,
    spawn: (argv) => {
      const turn = turns[started.length];
      started.push(argv);
      if (turn === undefined)
        throw new Error(`no turn ${String(started.length)}`);
      const replayed = replayedAgent(turn.fixture).process;
      return turn.status === undefined
        ? replayed
        : {
            ...replayed,
            closeInput: ignore,
            exited: Promise.resolve(turn.status),
          };
    },
    note: ignore,
    reportUsage: (usage) => {
      reported.push(usage);
      return Promise.resolve();
    },
  });
  return { adapter, started, reported };
}

describe('the Cursor adapter', () => {
  // Fails if someone drops `--resume` (the reply starts a new session that
  // knows nothing), reports a turn's usage twice or not at all, or leaves a
  // turn's stdin open (measured: `agent -p` then waits on it, and this hangs).
  it('runs each turn as its own process, resumes the session with the reply, and reports each turn once', async () => {
    const { adapter, started, reported } = cursorTurns([
      { fixture: 'cursor-print-turn-1.jsonl' },
      { fixture: 'cursor-print-turn-2.jsonl' },
    ]);
    adapter.start('the prompt');

    const asked: AgentQuestion[] = [];
    let status: number | undefined;
    for await (const signal of adapter.events()) {
      if (signal.kind === 'output') continue;
      asked.push(signal);
      if (asked.length === 1) adapter.deliver(REPLY);
      else status = await adapter.end();
    }

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: expect.stringMatching(/^\*\*Remembered:\*\* orca-77/) as string,
      },
      { kind: 'turn-ended', text: 'orca-77' },
    ]);
    expect(started).toEqual([
      [...CURSOR_COMMAND, '--', 'the prompt'],
      [...CURSOR_COMMAND, '--resume', CURSOR_SESSION, '--', REPLY],
    ]);
    expect(reported).toEqual([
      {
        requestId: 'a1d821e7-1e11-44e2-8713-5c48d0f96db4',
        inputTokens: 5443,
        outputTokens: 495,
        cacheReadTokens: 4160,
        cacheWriteTokens: 0,
      },
      {
        requestId: '4f70dcc1-ace6-4087-8085-39d9aeb993a9',
        inputTokens: 483,
        outputTokens: 41,
        cacheReadTokens: 9664,
        cacheWriteTokens: 0,
      },
    ]);
    expect(status).toBe(0);
  });

  // Fails if someone hands the persona what a failed turn said (the driver
  // would then answer and resume a turn that never finished), or ends a
  // failed run as finished.
  it('asks nothing after a turn that failed, and ends with its status', async () => {
    const { adapter, started } = cursorTurns([
      { fixture: 'cursor-print-turn-1.jsonl', status: 1 },
    ]);
    adapter.start('the prompt');

    const asked: AgentQuestion[] = [];
    let status: number | undefined;
    for await (const signal of adapter.events()) {
      if (signal.kind === 'output') continue;
      asked.push(signal);
      status = await adapter.end();
    }

    expect(asked.map(summary)).toEqual([{ kind: 'turn-ended', text: '' }]);
    expect(started).toHaveLength(1);
    expect(status).toBe(1);
  });
});

/** What `opencode serve` printed once it answered requests (1.19.3). */
const OPENCODE_LISTENING = 'opencode server listening on http://127.0.0.1:4096';

/** The server's stdout as the driver reads it. */
function serverStdout() {
  const pipe = new PassThrough();
  return {
    lines: jsonLines(pipe),
    print(line: string) {
      pipe.write(`${line}\n`);
    },
    close() {
      pipe.end();
    },
  };
}

describe('the OpenCode adapter', () => {
  it('answers its question tool while the turn waits, then reads the turn ending', async () => {
    const server = replayedAgent('opencode-ask-tool.jsonl');
    const requests: { method: string; path: string; body: unknown }[] = [];
    let streamed: () => void = () => undefined;
    const allStreamed = new Promise<void>((resolve) => {
      streamed = resolve;
    });
    const http: OpenCodeServer = {
      request(method, path, body): Promise<HttpAnswer> {
        requests.push({ method, path, body });
        if (method === 'POST' && path === '/session') {
          return Promise.resolve({
            status: 200,
            body: JSON.stringify({ id: 'ses_synthetic_1' }),
          });
        }
        if (path.endsWith('/message')) {
          // OpenCode answers a message once the turn is over.
          return allStreamed.then(() => ({
            status: 200,
            body: JSON.stringify({ info: { role: 'assistant' }, parts: [] }),
          }));
        }
        return Promise.resolve({ status: 200, body: '' });
      },
      subscribe() {
        async function* data() {
          yield* server.process.lines;
          streamed();
        }
        return Promise.resolve({ status: 200, data: data(), close: ignore });
      },
    };
    const stdout = serverStdout();
    const adapter = new OpenCodeAdapter(
      { ...server.process, lines: stdout.lines },
      http,
      'openai/gpt-6-luna',
      ignore,
    );
    stdout.print(OPENCODE_LISTENING);
    stdout.close();
    adapter.start('the prompt');

    const asked: AgentQuestion[] = [];
    for await (const signal of adapter.events()) {
      if (signal.kind === 'output') continue;
      asked.push(signal);
      if (signal.kind === 'turn-ended') break;
      adapter.deliver(REPLY, signal);
    }
    await adapter.end();

    expect(asked.map(summary)).toEqual([
      {
        kind: 'asked',
        via: 'tool',
        text: 'Which framework and database would you like for the small todo app?',
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^Built a minimal \*\*Next\.js \+ SQLite\*\* todo app/,
        ) as string,
      },
    ]);
    expect(asked[0]).toMatchObject({
      options: expect.arrayContaining([
        {
          label: 'Next.js + PostgreSQL',
          description: 'Full-stack Next.js app backed by PostgreSQL',
        },
      ]) as unknown,
    });
    expect(requests).toContainEqual({
      method: 'POST',
      path: '/question/que_synthetic_1/reply',
      body: { answers: [[REPLY]] },
    });
    expect(requests).toContainEqual({
      method: 'POST',
      path: '/session/ses_synthetic_1/message',
      body: {
        model: { providerID: 'openai', modelID: 'gpt-6-luna' },
        parts: [{ type: 'text', text: 'the prompt' }],
      },
    });
  });

  it('ends its signals with OpenCode’s refusal when the reply to its question is not taken', async () => {
    // Fails if someone goes back to only noting the refusal: the agent's
    // turn would wait for a reply that never came, and the run with it until
    // its budget ran out.
    const server = replayedAgent('opencode-ask-tool.jsonl');
    const refusal = '{"name":"NotFoundError","data":{"message":"no question"}}';
    const http: OpenCodeServer = {
      request(method, path) {
        if (path === '/session') {
          return Promise.resolve({
            status: 200,
            body: JSON.stringify({ id: 'ses_synthetic_1' }),
          });
        }
        if (path.endsWith('/reply')) {
          return Promise.resolve({ status: 404, body: refusal });
        }
        // The turn waits on its question, so the message is not answered.
        return new Promise<HttpAnswer>(() => undefined);
      },
      subscribe() {
        // The event stream stays open for the server's life.
        async function* data() {
          yield* server.process.lines;
          await new Promise(() => undefined);
        }
        return Promise.resolve({ status: 200, data: data(), close: ignore });
      },
    };
    const stdout = serverStdout();
    const adapter = new OpenCodeAdapter(
      { ...server.process, lines: stdout.lines },
      http,
      'openai/gpt-6-luna',
      ignore,
    );
    stdout.print(OPENCODE_LISTENING);
    adapter.start('the prompt');

    await expect(
      (async () => {
        for await (const signal of adapter.events()) {
          if (signal.kind !== 'output') adapter.deliver(REPLY, signal);
        }
      })(),
    ).rejects.toThrow(
      `opencode answered the reply to its question with 404: ${refusal}`,
    );
  });

  it('asks nothing of the server until it says it is listening, and keeps every line it printed', async () => {
    const asked: string[] = [];
    const http: OpenCodeServer = {
      request(method, path) {
        asked.push(`${method} ${path}`);
        if (path === '/session') {
          return Promise.resolve({ status: 200, body: '{"id":"ses_1"}' });
        }
        // The turn is not over while the test looks.
        return new Promise<HttpAnswer>(() => undefined);
      },
      subscribe() {
        asked.push('GET /event');
        return Promise.resolve({
          status: 200,
          data: (async function* () {})(),
          close: ignore,
        });
      },
    };
    const stdout = serverStdout();
    const agent = replayedAgent('opencode-ask-tool.jsonl');
    const notes: string[] = [];
    const adapter = new OpenCodeAdapter(
      { ...agent.process, lines: stdout.lines },
      http,
      'openai/gpt-6-luna',
      (text) => notes.push(text),
    );
    // Printed while the driver reads the prompt, before it starts the
    // adapter.
    stdout.print('Warning: OPENCODE_SERVER_PASSWORD is not set');
    await new Promise((resolve) => setImmediate(resolve));
    adapter.start('the prompt');

    // Accepting connections but not yet answering them: a request now would
    // never be answered.
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toEqual([]);

    stdout.print(OPENCODE_LISTENING);
    await expect
      .poll(() => asked)
      .toEqual(['GET /event', 'POST /session', 'POST /session/ses_1/message']);
    stdout.print('a later line');
    await expect
      .poll(() => notes)
      .toEqual([
        'Warning: OPENCODE_SERVER_PASSWORD is not set',
        OPENCODE_LISTENING,
        'a later line',
      ]);
  });
});

/**
 * The harnesses measured on 2026-11-13 (`run-once`, the persona live): each
 * was asked to write and run a hello program, ended its turn on "anything
 * else?", was told this, answered, and the persona then said it was not
 * waiting. Its runs that failed are replayed too: the provider refused the
 * call, and the run must say so and exit 1 rather than ask anyone anything.
 */
const PERSONA_REPLY =
  'Thanks. Please also add a README.md that says how to run both programs.';

/** The questions an adapter signals, none answered, until it stops. */
async function questionsUnanswered(
  adapter: AgentAdapter,
): Promise<AgentQuestion[]> {
  const asked: AgentQuestion[] = [];
  for await (const signal of adapter.events()) {
    if (signal.kind !== 'output') asked.push(signal);
  }
  return asked;
}

describe('the Antigravity adapter', () => {
  it('sets the run’s model before its first prompt, asks about the end of each turn, and prompts the same session with the reply', async () => {
    // Fails if someone chooses the model with ACP's `session/set_model`,
    // which agy 1.5.8 does not take: the run would go on agy's default model.
    const agent = replayedAgent('antigravity-turn-question.jsonl');
    const process = withModelChosen(agent.process, 'gemini-3.8-flash');
    const adapter = new AntigravityAdapter(process, ignore, () => '');
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: 'I have created [hello.py](file:///workspace/hello.py) and executed it.\n\n**Output:**\n```\nhello\n```\n\nIs there anything else I can help you with?',
      },
      {
        // Only what it said after its last tool call, its own `ask_question`,
        // which reaches no client that declares no elicitation.
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^\nOnly hello\.py currently exists in the workspace\. Which second program/,
        ) as string,
      },
    ]);
    const sessionId = 'f6ac9afa-efe7-47d3-80b1-c341ffb77b4e';
    expect(
      agent.written
        .slice(2, 5)
        .map((message) => (message as { params: unknown }).params),
    ).toEqual([
      { sessionId, configId: 'model', value: 'gemini-3.8-flash' },
      { sessionId, prompt: [{ type: 'text', text: 'the prompt' }] },
      { sessionId, prompt: [{ type: 'text', text: PERSONA_REPLY }] },
    ]);
  });

  it.each([
    // agy's two lines for the same refused key, measured run to run.
    ['antigravity-turn-failed.jsonl'],
    ['antigravity-executor-error.jsonl'],
  ])(
    'notes a turn whose model call Google refused (%s), asks nothing, and ends with status 1',
    async (fixture) => {
      // Fails if someone drops either line from `TURN_FAILED`: the persona
      // would be asked about the failure, and the run end finished.
      const agent = replayedAgent(fixture);
      const notes: string[] = [];
      const adapter = new AntigravityAdapter(
        withModelChosen(agent.process, 'gemini-3.8-flash'),
        (text) => notes.push(text),
        () => 'the provider said no',
      );
      adapter.start('the prompt');

      expect(await questionsUnanswered(adapter)).toEqual([
        { kind: 'turn-ended', text: '' },
      ]);
      expect(notes).toEqual([
        "antigravity's turn failed: the provider said no",
      ]);
      expect(await adapter.end()).toBe(1);
    },
  );

  it("leaves the run's gateway address, and its token, out of the provider's words", () => {
    // Fails if someone drops the `<gateway>` replacement: the run token would
    // reach the runner's log through the note.
    const gateway = GATEWAY;
    const log = [
      'I1115 13:38:52 agent started',
      `E1115 13:38:53 agent executor error: generating and executing: Post "${gateway}/v1/messages": connection refused`,
    ].join('\n');

    expect(lastExecutorError(log, gateway)).toBe(
      'generating and executing: Post "<gateway>/v1/messages": connection refused',
    );
  });
});

describe('the Grok Build adapter', () => {
  it('asks about the end of each turn, and prompts the same session with the reply', async () => {
    // Fails if someone reads every `prompt_complete` as a failure: each
    // finished turn would ask the persona nothing and end the run.
    const agent = replayedAgent('grok-build-turn-question.jsonl');
    const adapter = new GrokBuildAdapter(agent.process, ignore, []);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: 'The program is in `hello.py` and it printed:\n\n```\nhello\n```\n\nIs there anything else?',
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^I added `README\.md` with the command to run `hello\.py`/,
        ) as string,
      },
    ]);
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/prompt',
      params: {
        sessionId: '01a1d7fc-a950-7383-9cbe-8b2d76c1243a',
        prompt: [{ type: 'text', text: PERSONA_REPLY }],
      },
    });
  });

  it('asks what its own ask tool asked, and answers the tool with the reply as notes on "Other"', async () => {
    // Fails if someone answers `_x.ai/ask_user_question` with anything but
    // Grok's own accepted shape: the tool call never returns and the agent
    // waits until the run's budget ends it.
    const agent = replayedAgent('grok-build-ask-tool.jsonl');
    const adapter = new GrokBuildAdapter(agent.process, ignore, []);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    const question = 'Which language do you want for the hello program?';
    expect(asked.map(summary)[0]).toEqual({
      kind: 'asked',
      via: 'tool',
      text: question,
    });
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 0,
      result: {
        outcome: 'accepted',
        answers: { [question]: ['Other'] },
        annotations: { [question]: { notes: PERSONA_REPLY } },
      },
    });
  });

  it('notes a turn the provider refused as failed, asks nothing, and ends with status 1', async () => {
    // Fails if someone looks for the failure under another `stopReason`:
    // the provider's words would be lost from the run's notes.
    const agent = replayedAgent('grok-build-turn-failed.jsonl');
    const notes: string[] = [];
    const adapter = new GrokBuildAdapter(
      agent.process,
      (text) => notes.push(text),
      [],
    );
    adapter.start('the prompt');

    expect(await questionsUnanswered(adapter)).toEqual([]);
    expect(notes).toContain(
      "grok-build's turn failed: API error (status 400 Bad Request): invalid_request_error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
    );
    expect(await adapter.end()).toBe(1);
  });
});

describe('the Muse Code adapter', () => {
  it('asks about the end of each turn, and starts the next turn in the same session with the reply', async () => {
    // Fails if someone asks about only the turn's last message.
    const agent = replayedAgent('muse-code-turn-question.jsonl');
    const adapter = new MuseCodeAdapter(
      agent.process,
      'muse-spark-1.3',
      {},
      ignore,
    );
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)).toEqual([
      {
        // Every message of its turn, its narration included.
        kind: 'turn-ended',
        text: 'Building your hello program now.\n\nWorkspace is empty — retrying the file creation.\n\nDone — created [hello.py](/workspace/hello.py) and ran it. Output was `hello`.\n\nIs there anything else?',
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^Adding a README with run instructions — first checking the workspace\.\n\nCreated \[README\.md\]/,
        ) as string,
      },
    ]);
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      method: 'turn/start',
      params: {
        commandId: expect.any(String) as string,
        sessionId: '01a1d7fc-ab9e-74a2-bf55-cf26b26d9b33',
        input: [{ type: 'text', text: PERSONA_REPLY }],
      },
    });
  });

  it('asks what its own ask tool asked, and answers the prompt with the reply as free text', async () => {
    // Fails if someone answers `userInput/request` with anything but a
    // `userInput/answer` naming the prompt and its question: the prompt
    // stays open and the agent waits until the run's budget ends it.
    const agent = replayedAgent('muse-code-ask-tool.jsonl');
    const adapter = new MuseCodeAdapter(
      agent.process,
      'muse-spark-1.3',
      {},
      ignore,
    );
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)[0]).toEqual({
      kind: 'asked',
      via: 'tool',
      text: 'Which language do you want for the hello program: Python or JavaScript?',
    });
    expect(agent.written).toContainEqual(
      expect.objectContaining({
        method: 'userInput/answer',
        params: expect.objectContaining({
          sessionId: '01a1dda1-7c9d-7f22-bccd-32cf0550cccc',
          answers: [{ questionId: 'language', freeText: PERSONA_REPLY }],
        }) as unknown,
      }),
    );
  });

  it('notes a turn that failed on its model as failed, asks nothing, and ends with status 1', async () => {
    // Fails if someone looks for another `terminal` value: the failed turn
    // would be asked about as a finished one, and the run exit 0.
    const agent = replayedAgent('muse-code-model-not-found.jsonl');
    const notes: string[] = [];
    const adapter = new MuseCodeAdapter(
      agent.process,
      'muse-spark-0.9',
      {},
      (text) => notes.push(text),
    );
    adapter.start('the prompt');

    expect(await questionsUnanswered(adapter)).toEqual([]);
    expect(notes).toEqual([
      `muse's turn failed: {"kind":"modelError","message":"model \`muse-spark-0.9\` does not exist or you lack access [request_id=request_synthetic_1]","retryable":false}`,
    ]);
    expect(await adapter.end()).toBe(1);
  });
});

describe('the Pi adapter', () => {
  it('asks about the turn once Pi has settled, and sends the reply as its next prompt', async () => {
    // Fails if someone takes `turn_end` for the end of the turn: Pi ends
    // one after every tool round, so the persona would be asked mid-work.
    const agent = replayedAgent('pi-turn-question.jsonl');
    const adapter = new PiAdapter(agent.process, ignore, GATEWAY);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: "I'll create the program and run it.\n\nCreated `/workspace/hello.py` and ran it — output:\n\n```\nhello\n```\n\nIs there anything else you'd like me to do?",
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^Created `\/workspace\/README\.md` documenting how to run `hello\.py`/,
        ) as string,
      },
    ]);
    expect(agent.written.slice(0, 2)).toEqual([
      { type: 'prompt', message: 'the prompt' },
      { type: 'prompt', message: PERSONA_REPLY },
    ]);
  });

  it('notes a turn the provider refused as failed, asks nothing, and ends with status 1', async () => {
    // Fails if someone drops the turn's error when Pi settles: the persona
    // would be asked about an empty turn, and the run exit 0.
    const agent = replayedAgent('pi-turn-failed.jsonl');
    const notes: string[] = [];
    const adapter = new PiAdapter(
      agent.process,
      (text) => notes.push(text),
      GATEWAY,
    );
    adapter.start('the prompt');

    expect(await questionsUnanswered(adapter)).toEqual([]);
    expect(notes).toEqual([
      `pi's turn failed: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."},"request_id":"req_synthetic_1"}`,
    ]);
    expect(await adapter.end()).toBe(1);
  });
});

describe('the OpenClaw adapter', () => {
  it('asks about the end of each turn, and prompts the same session with the reply', async () => {
    // A replay of a measured OpenClaw run. Fails if someone has the base
    // adapter answer the end of a turn in a new session: OpenClaw's bridge
    // would start the conversation over.
    const agent = replayedAgent('openclaw-turn-question.jsonl');
    const adapter = new OpenClawAdapter(agent.process, ignore);
    adapter.start('the prompt');

    const asked = await questionsAnswered(adapter, PERSONA_REPLY);

    expect(asked.map(summary)).toEqual([
      {
        kind: 'turn-ended',
        text: 'I have created `hello.py` and run it:\n\n```python\nprint("hello")\n```\n\n**Output:**\n```\nhello\n```\n\nIs there anything else I can help you with?',
      },
      {
        kind: 'turn-ended',
        text: expect.stringMatching(
          /^I have added a `README\.md` to the workspace documenting how to run the program\./,
        ) as string,
      },
    ]);
    expect(agent.written).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/prompt',
      params: {
        sessionId: '1d0c0f39-ecab-4788-a1f2-48ea8bea0d54',
        prompt: [{ type: 'text', text: PERSONA_REPLY }],
      },
    });
  });
});
