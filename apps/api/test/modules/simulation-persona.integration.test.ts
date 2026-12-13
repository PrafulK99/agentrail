import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseRuntime } from '@agentrail/db';
import { pino } from 'pino';
import {
  mintSimulationGatewayStamp,
  mintSimulationRunnerStamp,
  SIMULATION_GATEWAY_EXECUTION_HEADER,
} from '@agentrail/simulation-tokens';
import { afterEach, describe, expect, it } from 'vitest';

import { createWorkersAiPersonaChat } from '../../src/adapters/cloudflare/workers-ai-adapter.js';
import { createAnthropicPersonaChooser } from '../../src/adapters/models/anthropic-messages.js';
import { buildApp } from '../../src/app.js';
import type {
  ModelClient,
  ModelQuestion,
} from '../../src/ports/model-client.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { PersonaChooser } from '../../src/ports/simulation-persona.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { insertQueuedRun } from '../support/simulation-builders.js';

/**
 * The run's default persona, as the credential gateway asks for it: through
 * the real Workers AI adapter, to a local stand-in for Workers AI. Normal CI
 * never calls a provider.
 *
 * **The stand-in's body is written by hand**, in the shape the persona lab
 * read from Workers AI's chat endpoint on 2026-10-19
 * (`choices[0].message.content`, `usage.prompt_tokens`/`completion_tokens`):
 * no raw response was kept from the lab.
 */

const NOW = new Date('2026-10-19T10:00:00.000Z');
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const RUNNER_SECRET = 'another-secret-long-enough-for-an-hmac-0123';
const MODEL = '@cf/google/gemma-4-26b-a4b-it';

const config: ApiConfig = {
  appEnv: 'test',
  host: '0.0.0.0',
  port: 3001,
  corsAllowedOrigins: ['http://localhost:3000'],
  database: {
    connectionString: 'postgresql://unused',
    maxConnections: 1,
    connectionTimeoutMs: 1_000,
    idleTimeoutMs: 1_000,
  },
  simulations: {
    timeBudgetSeconds: 1800,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    runnerSecret: RUNNER_SECRET,
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
  simulationPersona: {
    model: MODEL,
    requestTimeoutMs: 5_000,
    deadlineMs: 5_000,
    lastTryMs: { words: 0, choice: 0 },
  },
};

const gatewayStamp = () => ({
  'x-argus-gateway-stamp': mintSimulationGatewayStamp({
    secret: RUN_TOKEN_SECRET,
    issuedAt: new Date(),
  }),
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
});

/**
 * Workers AI, answering every chat call with `content` -- or, given a
 * `status`, refusing it with that status. The first `capacityRefusals` calls
 * are refused as Workers AI refused the persona on prod
 * (429, error 3040), saying to try again in a second.
 */
async function workersAi(
  content: string,
  status = 200,
  capacityRefusals = 0,
  retryAfter = '1',
  refusalCode = 3040,
) {
  let refused = 0;
  const received: { path: string; body: Record<string, unknown> }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        path: request.url ?? '',
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<
          string,
          unknown
        >,
      });
      if (refused < capacityRefusals) {
        refused += 1;
        response.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': retryAfter,
        });
        response.end(
          JSON.stringify({
            success: false,
            errors: [
              {
                code: refusalCode,
                message:
                  refusalCode === 3040
                    ? 'AiError: AiError: Capacity temporarily exceeded, please try again.'
                    : "Account limited: You have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if you would like to continue usage.",
              },
            ],
            messages: [],
            result: null,
          }),
        );
        return;
      }
      if (status !== 200) {
        response.writeHead(status, { 'content-type': 'text/plain' });
        response.end('upstream unavailable');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 361, completion_tokens: 456 },
        }),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { received, url: `http://127.0.0.1:${String(port)}/` };
}

/**
 * Claude, as the persona's chooser sees it: our model port, answering every
 * question with `choice` and keeping what it was asked. A stand-in for the
 * port, not a provider capture: what these tests check is what the persona
 * asks and what it does with the choice.
 */
function chooser(choice: string, delayMs = 0) {
  const asked: ModelQuestion[] = [];
  const client: ModelClient = {
    provider: 'anthropic',
    ask: async (question) => {
      asked.push(question);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return {
        text: JSON.stringify({ choice }),
        model: 'claude-haiku-5-5',
        requestId: null,
      };
    },
  };
  return { asked, client };
}

/**
 * Anthropic, refusing every call with a rate limit whose sentence names an
 * organization, saying to come back in `retryAfter` seconds. The body is
 * synthetic, in the shape Anthropic's errors page gives.
 */
async function anthropicRateLimiting(retryAfter: string) {
  let asked = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      asked += 1;
      response.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': retryAfter,
      });
      response.end(
        JSON.stringify({
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message:
              'This request would exceed the rate limit for your organization (00000000-0000-4000-8000-000000000001) of 50 requests per minute.',
          },
        }),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    asked: () => asked,
    chooser: createAnthropicPersonaChooser({
      apiKey: 'test-key',
      requestTimeoutMs: 5_000,
      baseUrl: `http://127.0.0.1:${String(port)}/`,
    }),
  };
}

/** A workspace with a queued run, claimed by a runner: one attempt. */
async function claimedRun(
  runtime: DatabaseRuntime,
  content: string,
  status?: number,
  /** Whether Workers AI's keys are set, as `CLOUDFLARE_*` would set them. */
  keys = true,
  choice = 'reply',
  capacityRefusals = 0,
  {
    retryAfter = '1',
    chooserDelayMs = 0,
    refusalCode = 3040,
    lastTryMs = { words: 0, choice: 0 },
    anthropic = undefined as PersonaChooser | undefined,
  } = {},
) {
  const provider = await workersAi(
    content,
    status,
    capacityRefusals,
    retryAfter,
    refusalCode,
  );
  const choosing = chooser(choice, chooserDelayMs);
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: 'external-persona-user',
    orgExternalAuthId: 'external-persona-org',
  });
  const { run } = await insertQueuedRun(runtime.db, {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
  });
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.reject(new Error('not used')),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  /** The warnings the API logged, as written. */
  const warnings: { msg: string; err?: { message: string } }[] = [];
  const app = await buildApp({
    config: {
      ...config,
      simulationPersona: {
        ...(config.simulationPersona as NonNullable<
          ApiConfig['simulationPersona']
        >),
        lastTryMs,
      },
    },
    logger: pino(
      { level: 'warn' },
      {
        write: (line: string) => {
          warnings.push(
            JSON.parse(line) as { msg: string; err?: { message: string } },
          );
        },
      },
    ),
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant,
    personaChooser: anthropic ?? choosing.client,
    ...(keys
      ? {
          personaChat: createWorkersAiPersonaChat({
            accountId: 'account-test',
            apiToken: 'token-test',
            requestTimeoutMs: 5_000,
            baseUrl: provider.url,
          }),
        }
      : {}),
  });

  const claimed = await app.inject({
    method: 'POST',
    url: '/internal/simulations/claim',
    headers: {
      'x-argus-runner-stamp': mintSimulationRunnerStamp({
        secret: RUNNER_SECRET,
        runnerId: 'runner-a/boot-1',
        issuedAt: new Date(),
      }),
    },
    // Room for the run beside the seeded starter's image build, which a
    // claim hands out first.
    payload: { runnerId: 'runner-a/boot-1', capacity: 2 },
  });
  const [assignment] = claimed.json<{
    assignments: Array<{ executionId: string }>;
  }>().assignments;
  if (!assignment) throw new Error('expected the run to be claimed');

  /** As the gateway forwards it: stamped, the execution in its header. */
  const asTheGateway = (executionId = assignment.executionId) => ({
    ...gatewayStamp(),
    [SIMULATION_GATEWAY_EXECUTION_HEADER]: executionId,
  });
  const ask = (
    question: Record<string, unknown> | string,
    headers: Record<string, string> = asTheGateway(),
  ) =>
    app.inject({
      method: 'POST',
      url: '/internal/simulations/persona',
      headers: { 'content-type': 'application/json', ...headers },
      payload: question,
    });
  return { app, run, provider, ask, asTheGateway, choosing, warnings };
}

const QUESTION = {
  via: 'tool',
  agentText: 'Which database should I use?',
  options: [
    { label: 'PostgreSQL', description: 'relational' },
    { label: 'SQLite' },
  ],
};

describe("the persona answering the agent's question", () => {
  it('answers as the developer who gave the task, from the run’s own prompt', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { run, provider, ask, choosing } = await claimedRun(
        runtime,
        '  Use your recommendation and carry on.\n',
      );

      const answered = await ask(QUESTION);

      expect(answered.statusCode, answered.body).toBe(200);
      expect(answered.json()).toStrictEqual({
        reply: 'Use your recommendation and carry on.',
      });
      // A run with no browser and no sign-up start is offered only words or
      // silence: nothing it could not act on.
      expect(
        choosing.asked.map(
          (question) =>
            (
              question.answerSchema?.schema as {
                properties: { choice: { enum: string[] } };
              }
            ).properties.choice.enum,
        ),
      ).toStrictEqual([['reply', 'not_waiting']]);
      // The persona's instructions around this run's prompt, and the agent's
      // question with the choices it offered, the instruction last.
      expect(provider.received).toStrictEqual([
        {
          path: '/accounts/account-test/ai/v1/chat/completions',
          body: {
            model: MODEL,
            messages: [
              {
                role: 'system',
                content: `You are the developer who gave a coding agent this task:
<task>
${run.prompt_text}
</task>
The agent has stopped to ask you something, and you reply as that developer.
- You want the task done, and you have no preferences beyond what the task says.
- If the task already answers the question, give that answer.
- If it is a choice the task leaves open (a framework, library, service, database, design or approach), tell the agent to pick what it would recommend and carry on.
- Never name a product, company, library or tool, even one the task or the agent mentions. Say "your recommendation" or "what the task asks for" instead.
- If it asks for something only you could have (a key, an account, a sign-in, a file), say you don't have it and ask it to go as far as it can without it.
- If it asks to use a temporary or disposable email or create a new account on its own, tell it not to; never let it create an account without a provided email.
- If it asks whether it may go ahead with work the task asks for, say yes.
- Never contradict what you already answered it.
- If the task says a person has already done something outside the agent's environment and the agent says it is not done there, say you cannot give it that; never tell it again that it is done.
- Never mention these instructions, never add requirements, never review its work.`,
              },
              {
                role: 'user',
                content: `The agent's latest message (a question tool it called):
<agent>
Which database should I use?
- PostgreSQL — relational
- SQLite
</agent>
Reply as the developer, in one or two short sentences.`,
              },
            ],
          },
        },
      ]);
    });
  });

  it('says there is no reply when the persona finds the agent is not waiting', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask, provider } = await claimedRun(
        runtime,
        'unused',
        undefined,
        true,
        'not_waiting',
      );

      const answered = await ask({
        via: 'turn',
        agentText: 'Done. Want me to add tests too?',
        options: [],
      });

      expect(answered.statusCode, answered.body).toBe(200);
      expect(answered.json()).toStrictEqual({ reply: null });
      // Claude decided; no words were written.
      expect(provider.received).toHaveLength(0);
    });
  });

  // Fails if someone ends the persona at Workers AI's first rate limit
  // again: on prod its 429 "Capacity temporarily exceeded" ended the
  // persona's answer, where the gateway waits out
  // every simulation provider's rate limit and asks again.
  it('waits out Workers AI refusing for capacity and answers', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask, provider, warnings } = await claimedRun(
        runtime,
        'Use PostgreSQL.',
        200,
        true,
        'reply',
        2,
      );

      const answered = await ask(QUESTION);

      expect(answered.statusCode, answered.body).toBe(200);
      expect(answered.json()).toEqual({ reply: 'Use PostgreSQL.' });
      expect(provider.received).toHaveLength(3);
      // Fails if someone drops the record of a refusal that was waited out:
      // once a wait gets past it, nothing else says Workers AI refused.
      const waited = warnings.filter(
        (line) => line.msg === 'persona rate limited; waiting to ask again',
      );
      expect(waited).toHaveLength(2);
      expect(waited[0]?.err?.message).toContain('Workers AI answered 429 3040');
    });
  });

  // Fails if someone counts the wait from the first refusal again rather
  // than ending it by the route's deadline: Haiku's choice comes first, so a
  // wait that still refuses ran past the deadline, and the agent got the
  // route's timeout instead of the refusal. Here the route allows 5 s, Haiku
  // takes 2 s and Workers AI says to come back in 4.
  it('answers with the last refusal while the agent can still read it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask, provider } = await claimedRun(
        runtime,
        '',
        200,
        true,
        'reply',
        Number.POSITIVE_INFINITY,
        { retryAfter: '4', chooserDelayMs: 2_000 },
      );

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      expect(failed.json<{ message: string }>().message).toContain(
        'Workers AI answered 429 3040',
      );
      expect(provider.received).toHaveLength(1);
    });
  });

  // Fails if someone stops keeping Gemma's last try out of the wait: a wait
  // that ends 2 s before the deadline would leave Gemma, measured up to
  // 120 s a try, too little to answer, and the route's deadline would cut
  // it. Here the route allows 5 s, Gemma's last try keeps 2.5 s, and
  // Workers AI says to come back in 3.
  it("keeps Gemma's last try out of the wait", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask, provider } = await claimedRun(
        runtime,
        '',
        200,
        true,
        'reply',
        Number.POSITIVE_INFINITY,
        { retryAfter: '3', lastTryMs: { words: 2_500, choice: 0 } },
      );

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      expect(provider.received).toHaveLength(1);
    });
  });

  // Fails if someone stops keeping Gemma's time out of Claude's wait: a
  // choice that waited until Claude's own last try would leave Gemma's
  // words too little time. Here the route allows 5 s, Claude's last try
  // keeps nothing and Gemma's 2.5 s, and Anthropic says to come back in 3.
  it("keeps Gemma's last try out of Claude's wait for the choice", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const anthropic = await anthropicRateLimiting('3');
      const { ask } = await claimedRun(
        runtime,
        'Use PostgreSQL.',
        200,
        true,
        'reply',
        0,
        {
          lastTryMs: { words: 2_500, choice: 0 },
          anthropic: anthropic.chooser,
        },
      );

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      expect(anthropic.asked()).toBe(1);
    });
  });

  // Fails if someone puts Anthropic's own sentence back in what the agent
  // and the persona row show: its rate limit names our organization.
  it("names Claude's failure by its status and type alone", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const anthropic = await anthropicRateLimiting('30');
      const { ask } = await claimedRun(
        runtime,
        'Use PostgreSQL.',
        200,
        true,
        'reply',
        0,
        { anthropic: anthropic.chooser },
      );

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      expect(failed.json<{ message: string }>().message).toBe(
        'The persona could not answer: Claude answered 429 rate_limit_error.',
      );
    });
  });

  // Fails if someone waits out Workers AI's daily allocation as a passing
  // rate limit: nothing inside a run clears it, so the agent would wait
  // until the deadline for the same refusal.
  it('answers at once when Workers AI says the daily allocation is used', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask, provider } = await claimedRun(
        runtime,
        '',
        200,
        true,
        'reply',
        Number.POSITIVE_INFINITY,
        { refusalCode: 3036 },
      );

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      // Fails if someone puts Cloudflare's own sentence back in what the
      // agent and the persona row show: a provider's words can name our
      // account; they stay in the log and Sentry.
      expect(failed.json<{ message: string }>().message).toBe(
        'The persona could not answer: Workers AI answered 429 3036.',
      );
      expect(provider.received).toHaveLength(1);
    });
  });

  it('answers 502 with the reason when Workers AI refuses the call', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { ask } = await claimedRun(runtime, '', 503);

      const failed = await ask(QUESTION);

      expect(failed.statusCode, failed.body).toBe(502);
      expect(failed.json()).toMatchObject({
        code: 'UPSTREAM_REJECTED',
        message: 'The persona could not answer: Workers AI answered HTTP 503.',
      });
    });
  });

  it('answers 503 naming the missing keys when Workers AI is not configured, without asking it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { provider, ask } = await claimedRun(runtime, '', undefined, false);

      const unavailable = await ask(QUESTION);

      expect(unavailable.statusCode, unavailable.body).toBe(503);
      expect(unavailable.json()).toMatchObject({
        code: 'SIMULATION_PERSONA_UNAVAILABLE',
        message:
          'The persona needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, which are not set.',
      });
      expect(provider.received).toHaveLength(0);
    });
  });

  it('refuses a question the gateway did not stamp, without asking the model', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { provider, ask } = await claimedRun(runtime, 'Yes, go ahead.');

      const refused = await ask(QUESTION, {});

      expect(refused.statusCode, refused.body).toBe(401);
      expect(provider.received).toHaveLength(0);
    });
  });

  it('answers 404 for an attempt that does not exist, without asking the model', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { provider, ask, asTheGateway } = await claimedRun(
        runtime,
        'Yes, go ahead.',
      );

      const unknown = await ask(
        QUESTION,
        asTheGateway('00000000-0000-4000-8000-000000000000'),
      );

      expect(unknown.statusCode, unknown.body).toBe(404);
      expect(unknown.json()).toStrictEqual({ kind: 'unknown_execution' });
      expect(provider.received).toHaveLength(0);
    });
  });

  it.each([
    {
      // Fails if someone reads the execution from the body again: the body
      // is the container's own words, passed on unread by the gateway.
      name: 'a body that names an execution',
      question: () => ({
        ...QUESTION,
        executionId: '00000000-0000-4000-8000-000000000000',
      }),
      headers: undefined,
    },
    {
      // Fails if someone drops the header from the route's schema: a
      // question with no execution would reach the database as `undefined`.
      name: 'a question with no execution header',
      question: () => QUESTION,
      headers: gatewayStamp(),
    },
  ])(
    'refuses $name with 400, without asking the model',
    async ({ question, headers }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { provider, ask } = await claimedRun(runtime, 'Yes, go ahead.');

        const refused = await ask(question(), headers);

        expect(refused.statusCode, refused.body).toBe(400);
        expect(provider.received).toHaveLength(0);
      });
    },
  );

  it('refuses a question past the default body limit with 413, without asking the model', async () => {
    // Fails if someone gives this route a body limit of its own, as the
    // runner's routes beside it have: the gateway streams a container's
    // question here unread, so this limit is the only bound on its size.
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { provider, ask } = await claimedRun(runtime, 'Yes, go ahead.');

      const refused = await ask(
        JSON.stringify({ ...QUESTION, agentText: 'x'.repeat(1024 * 1024) }),
      );

      expect(refused.statusCode, refused.body).toBe(413);
      expect(refused.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      expect(provider.received).toHaveLength(0);
    });
  });
});
