import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { AttemptRecorderInput } from '@agentrail/contracts';

import {
  answerToolCall,
  AttemptInputError,
  attemptTools,
  endingOf,
  parseInput,
  runAgent,
  readProxyCredentials,
  sendBrowserState,
  sendModelUsage,
  signedInOnPage,
  TOOL_FAILED_TEXT,
  toolList,
} from '../images/discovery/attempt-recorder.ts';

/**
 * The brand discovery recorder's own parts that run without its image
 * (`images/discovery/attempt-recorder.ts`): the agent's clock, how an ending
 * is read, and the input it refuses. A shell stands in for the agent.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attempt-recorder-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const agent = (script: string, timeBudgetMs: number) =>
  runAgent({
    command: 'sh',
    args: ['-c', script],
    env: process.env,
    cwd: root,
    timeBudgetMs,
    streamPath: join(root, 'stream.jsonl'),
    stderrPath: join(root, 'stderr.log'),
  });

describe("the recorder's clock on the agent", () => {
  it('ends an agent that runs past its time budget, and keeps what it printed', async () => {
    const { ending, modelUsage } = await agent(
      `echo '{"type":"system"}'; exec sleep 60`,
      300,
    );

    expect(ending.by).toBe('time_budget');
    // Stopped before its last event: no usage of its own to send.
    expect(modelUsage).toBeUndefined();
    const [line] = (await readFile(join(root, 'stream.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    expect(JSON.parse(line ?? '')).toMatchObject({
      seq: 1,
      event: { type: 'system' },
    });
  });

  // Fails if someone stops keeping Claude Code's `modelUsage` from its last
  // event, or keeps it as anything but what it printed (the API reads it,
  // and reports one it cannot).
  it('reads an agent that finished by itself, and keeps what it said it spent as printed', async () => {
    const result = {
      type: 'result',
      subtype: 'success',
      result: 'first\u2028second\u2029third',
      total_cost_usd: 0.42,
      // As Claude Code prints it (captured: the mailer attempt record).
      modelUsage: {
        'claude-opus-5-5': {
          inputTokens: 28,
          outputTokens: 3042,
          cacheReadInputTokens: 298412,
          cacheCreationInputTokens: 19180,
          webSearchRequests: 0,
          costUSD: 0.2165344,
          contextWindow: 1000000,
          maxOutputTokens: 128000,
          canonicalModel: 'claude-opus-5-5',
          provider: 'firstParty',
        },
      },
    };
    const { ending, modelUsage } = await agent(
      `echo '${JSON.stringify(result)}'`,
      60_000,
    );

    expect(ending).toEqual({ by: 'agent', exitCode: 0, costUsd: 0.42 });
    expect(modelUsage).toEqual(result.modelUsage);
  });
});

describe('an agent that cannot be started', () => {
  it('ends as never started, never as a failed agent', async () => {
    const { ending } = await runAgent({
      command: join(root, 'no-such-agent'),
      args: [],
      env: process.env,
      cwd: root,
      timeBudgetMs: 60_000,
      streamPath: join(root, 'stream.jsonl'),
      stderrPath: join(root, 'stderr.log'),
    });

    expect(ending).toEqual({
      by: 'could_not_start',
      exitCode: null,
      costUsd: null,
    });
  });
});

describe('an agent the recorder stops', () => {
  it('ends as interrupted, ours, never as a failed agent', async () => {
    const stopped = new AbortController();
    const running = runAgent({
      command: 'sh',
      args: ['-c', `echo '{"type":"system"}'; exec sleep 60`],
      env: process.env,
      cwd: root,
      timeBudgetMs: 60_000,
      stopped: stopped.signal,
      streamPath: join(root, 'stream.jsonl'),
      stderrPath: join(root, 'stderr.log'),
    });
    setTimeout(() => stopped.abort(), 200);

    expect((await running).ending.by).toBe('interrupted');
  });

  it('ends as interrupted when it was stopped before it started', async () => {
    // The proxy stopped while the browser was still starting.
    const stopped = new AbortController();
    stopped.abort();

    const { ending } = await runAgent({
      command: 'sh',
      args: ['-c', 'exec sleep 60'],
      env: process.env,
      cwd: root,
      timeBudgetMs: 60_000,
      stopped: stopped.signal,
      streamPath: join(root, 'stream.jsonl'),
      stderrPath: join(root, 'stderr.log'),
    });

    expect(ending.by).toBe('interrupted');
  });
});

describe('how an ending is read', () => {
  it("is the turn limit when the agent's own last event says so", () => {
    expect(
      endingOf({
        spawned: true,
        stopped: false,
        exitCode: 1,
        timedOut: false,
        lastResult: { type: 'result', subtype: 'error_max_turns' },
      }).by,
    ).toBe('turn_limit');
  });

  it('is a failed agent when it exits non-zero for any other reason', () => {
    expect(
      endingOf({
        spawned: true,
        stopped: false,
        exitCode: 1,
        timedOut: false,
        lastResult: undefined,
      }).by,
    ).toBe('agent_failed');
  });
});

describe("the attempt's input", () => {
  const input = {
    attemptId: '019a5f3e-7c2d-7b8e-9f10-2a3b4c5d6e7f',
    kind: 'keys',
    apiOrigin: 'https://api.dev.agentrail.test',
    prompt: 'Make an API key for Mailer.',
    model: 'claude-opus-5-5',
    modelHost: 'api.anthropic.com',
    maxTurns: 20,
    timeBudgetMs: 900_000,
    browser: true,
    productHosts: ['mailer.test'],
    tools: ['report', 'save_credential'],
    secrets: [],
    saveBrowserState: false,
    environment: {},
    mcpServers: [],
    literalFields: [],
  };

  it('is refused by name when a setting is missing', () => {
    const rest = { ...input, productHosts: undefined };
    expect(() => parseInput(JSON.stringify(rest))).toThrow(AttemptInputError);
    expect(() => parseInput(JSON.stringify(rest))).toThrow('productHosts');
  });

  it("gives the report tool its kind's own report schema", () => {
    const [report] = toolList(parseInput(JSON.stringify(input)));
    expect(report?.name).toBe('report');
    expect(report?.inputSchema).toMatchObject({
      properties: { madeAt: {}, accepted: {} },
    });
  });
});

/** The attempt's routes, answering each call in turn and keeping its body. */
async function apiStandIn(
  answers: readonly { readonly status: number; readonly body: unknown }[],
) {
  const calls: { path: string; body: unknown }[] = [];
  let next = 0;
  const server = createServer((request: IncomingMessage, response) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      calls.push({
        path: request.url ?? '',
        body: JSON.parse(text) as unknown,
      });
      const answer = answers[Math.min(next, answers.length - 1)];
      next += 1;
      response.statusCode = answer?.status ?? 500;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(answer?.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the agent's usage", () => {
  // Fails if someone lets a refused usage stop the recorder (the attempt
  // would never upload its record or report), or sends it once more after a
  // refusal.
  it('is sent once to the attempt, and a refusal lets the attempt go on', async () => {
    const api = await apiStandIn([{ status: 400, body: { error: 'shape' } }]);
    const usage = {
      agentEndedAt: '2026-11-23T10:00:00.000Z',
      modelUsage: { 'claude-opus-5-5': { costUSD: 0.2165344 } },
    };
    try {
      await sendModelUsage(api.url, usage);
      expect(api.calls).toEqual([{ path: '/usage', body: usage }]);
    } finally {
      await api.close();
    }
  });
});

const MAIL_TASK = {
  kind: 'getting_in',
  tools: ['report', 'read_mail', 'save_credential'],
  mailWaitMs: 300,
} as unknown as AttemptRecorderInput;

describe("the attempt's mail and its signed-in state", () => {
  // I1, I2. Fails if someone seeds the first read with the agent's start (an
  // invitation sent earlier is never handed over) or stops sending the ids
  // handed over (a second mail in the same second is lost).
  it('sends no after until mail is handed over, then the newest stamp and every id', async () => {
    const api = await apiStandIn([
      {
        status: 200,
        body: {
          messages: [
            {
              id: 'msg-1',
              received: '2026-11-20T12:00:05.000Z',
              from: 'a@x.test',
              subject: 'Welcome',
              text: 'Welcome',
            },
          ],
        },
      },
      { status: 200, body: { messages: [] } },
    ]);
    try {
      const tools = attemptTools({
        task: MAIL_TASK,
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-20T12:00:00Z'),
      });
      await tools.call('read_mail', {});
      await tools.call('read_mail', {});
      expect(api.calls[0]?.body).toEqual({ seen: [] });
      expect(api.calls.at(-1)?.body).toEqual({
        after: '2026-11-20T12:00:05.000Z',
        seen: ['msg-1'],
      });
    } finally {
      await api.close();
    }
  });

  // Decisions B. Fails if someone hands the agent AgentMail's outage as a
  // refusal, or lets the report read it as the mail not arriving.
  it('asks again within the wait on a 503, and marks the report when the wait ends on one', async () => {
    const api = await apiStandIn([
      { status: 503, body: { code: 'UPSTREAM_UNAVAILABLE' } },
    ]);
    try {
      const tools = attemptTools({
        task: MAIL_TASK,
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-20T12:00:00Z'),
      });
      const answer = await tools.call('read_mail', {});
      expect(answer).toEqual({
        text: JSON.stringify({ messages: [] }),
        isError: false,
      });
      expect(api.calls.length).toBeGreaterThan(1);
      expect(tools.state.mailUnreadable).toBe(true);
    } finally {
      await api.close();
    }
  });

  // Q3. Fails if someone sends the state only for a credential the attempt
  // saved (a sign-in that found the state valid keeps none), or to a key
  // saved after the login.
  it('keeps the state on the last login saved, else on the task’s surface', async () => {
    const api = await apiStandIn([{ status: 200, body: { stored: true } }]);
    try {
      const state = {
        accepted: null,
        doneState: {
          signedInUrl: 'https://mailer.test/emails',
          cookies: [],
          origins: [],
        },
        doneStateProblem: undefined,
        saved: [] as {
          surfaceEntityId: string;
          kind: 'login' | 'emailed_code' | 'api_key';
          howSupplied: unknown;
        }[],
        savedSecrets: [],
        mailTexts: [],
        mailAnswers: new Set<string>(),
        mailUnreadable: false,
      };
      await sendBrowserState(api.url, state, 'surface-of-the-login');
      state.saved.push(
        { surfaceEntityId: 'web-app', kind: 'login', howSupplied: null },
        { surfaceEntityId: 'api', kind: 'api_key', howSupplied: null },
      );
      await sendBrowserState(api.url, state, 'surface-of-the-login');
      expect(
        api.calls.map(
          ({ body }) => (body as { surfaceEntityId: string }).surfaceEntityId,
        ),
      ).toEqual(['surface-of-the-login', 'web-app']);
    } finally {
      await api.close();
    }
  });

  // Parent's rule: our failures are never the product's. Fails if someone
  // marks only AgentMail's named outage: an API 500 at the end of the wait
  // would let the agent's "the mail did not arrive" stand as the product's.
  it('marks the report when the wait ends on any failure of our API, and hands back its refusal', async () => {
    const api = await apiStandIn([
      { status: 500, body: { code: 'INTERNAL_ERROR' } },
    ]);
    try {
      const tools = attemptTools({
        task: MAIL_TASK,
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-20T12:00:00Z'),
      });
      const answer = await tools.call('read_mail', {});
      expect(answer.isError).toBe(true);
      expect(tools.state.mailUnreadable).toBe(true);
    } finally {
      await api.close();
    }
  });

  // Q-1. Fails if someone keeps the mark after the inbox was read again: a
  // product that truly sends no mail would end as ours, never refused.
  it('clears the mark when a later read reaches the inbox', async () => {
    const api = await apiStandIn([
      { status: 503, body: { code: 'UPSTREAM_UNAVAILABLE' } },
      { status: 503, body: { code: 'UPSTREAM_UNAVAILABLE' } },
      { status: 503, body: { code: 'UPSTREAM_UNAVAILABLE' } },
      { status: 503, body: { code: 'UPSTREAM_UNAVAILABLE' } },
      { status: 200, body: { messages: [] } },
    ]);
    try {
      const tools = attemptTools({
        task: { ...MAIL_TASK, mailWaitMs: 1 },
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-20T12:00:00Z'),
      });
      await tools.call('read_mail', {});
      expect(tools.state.mailUnreadable).toBe(true);
      for (let read = 0; read < 4 && api.calls.length < 5; read += 1)
        await tools.call('read_mail', {});
      expect(tools.state.mailUnreadable).toBe(false);
    } finally {
      await api.close();
    }
  });

  // Fails if someone retries a refusal that cannot change (a full mail
  // account answers 409): the wait would burn on it.
  it('does not ask again on a refusal, and marks the report', async () => {
    const api = await apiStandIn([
      { status: 409, body: { code: 'INBOX_UNAVAILABLE' } },
    ]);
    try {
      const tools = attemptTools({
        task: { ...MAIL_TASK, mailWaitMs: 2_000 },
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-20T12:00:00Z'),
      });
      const answer = await tools.call('read_mail', {});
      expect(answer.isError).toBe(true);
      expect(api.calls).toHaveLength(1);
      expect(tools.state.mailUnreadable).toBe(true);
    } finally {
      await api.close();
    }
  });

  // Fails if someone keeps a state for a sign-in made by requests (AcmeBot,
  // JobBoard by API): the blank browser would be kept as signed in.
  it('reads the signed-in state only when the report cites a page', () => {
    const report = (file: string) => ({
      result: 'done',
      signedIn: {
        surface: 'sign_up',
        url: 'https://acmebot.test',
        event: { file, seq: 18 },
      },
    });
    expect(signedInOnPage(report('pages'))).toBe(true);
    expect(signedInOnPage(report('network'))).toBe(false);
    expect(signedInOnPage({ result: 'done', signedIn: null })).toBe(false);
  });
});

describe("the attempt's save of a key handed in", () => {
  // Parent's decision, 2026-11-21: a keys attempt on JobBoard's MCP server,
  // told to save the key it was handed, saved the variable's name as the
  // secret. Fails if someone sends the name, or anything but the handed
  // key, as the secret.
  it('saves the handed key itself, named by secretFromEnv', async () => {
    const api = await apiStandIn([
      {
        status: 200,
        body: {
          saved: true,
          surfaceEntityId: '019a5f3e-7c2d-7b8e-9f10-2a3b4c5d6e70',
        },
      },
    ]);
    try {
      const tools = attemptTools({
        task: {
          kind: 'keys',
          tools: ['report', 'save_credential'],
          environment: { PRODUCT_KEY: 'jobboard-key-0195b2aa' },
        } as unknown as AttemptRecorderInput,
        attemptUrl: api.url,
        agentStartedAt: () => new Date('2026-11-21T06:00:00Z'),
      });
      const answer = await tools.call('save_credential', {
        kind: 'api_key',
        surface: { kind: 'mcp_server', url: 'https://mcp.jobboard.test/mcp' },
        secretFromEnv: 'PRODUCT_KEY',
        howSupplied: {
          as: 'header',
          name: 'Authorization',
          scheme: 'Bearer',
          hosts: ['mcp.jobboard.test'],
        },
      });
      expect(answer.isError).toBe(false);
      expect(api.calls[0]?.body).toMatchObject({
        secret: 'jobboard-key-0195b2aa',
      });
      expect(api.calls[0]?.body).not.toHaveProperty('secretFromEnv');
      expect(tools.state.savedSecrets).toContain('jobboard-key-0195b2aa');
    } finally {
      await api.close();
    }
  });
});

describe('a tool call that fails on our side', () => {
  // Fails if someone lets a tool's failure escape the socket's answer again:
  // the unhandled rejection ends the recorder, so nothing is uploaded, no
  // report is sent, and the attempt ends overdue as a sandbox that stopped.
  it.each([
    {
      case: 'an answer our schema refuses',
      asked: '{"name":"read_mail","arguments":{}}\n',
      call: () => Promise.reject(new TypeError('messages: expected array')),
    },
    {
      case: 'a record file it cannot read',
      asked: '{"name":"save_credential","arguments":{}}\n',
      call: () => Promise.reject(new Error('EACCES: permission denied')),
    },
  ])(
    'answers $case as a tool error and keeps it as a problem',
    async ({ asked, call }) => {
      const problems: string[] = [];
      const answer = await answerToolCall({ call }, asked, (said) =>
        problems.push(said),
      );
      expect(JSON.parse(answer)).toEqual({
        content: [{ type: 'text', text: TOOL_FAILED_TEXT }],
        isError: true,
      });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^a tool failed on our side: /u);
    },
  );
});

it('keeps a proxy credential containing Unicode separators whole for masking', async () => {
  const value = 'synthetic\u2028credential\u2029value';
  expect(
    await readProxyCredentials(
      Readable.from([Buffer.from(JSON.stringify(value) + '\n')]),
    ),
  ).toEqual(new Set([value]));
});
