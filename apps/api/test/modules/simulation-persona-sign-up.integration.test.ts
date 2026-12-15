import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { storageProfileId } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { DatabaseRuntime } from '@agentrail/db';
import {
  mintSimulationGatewayStamp,
  SIMULATION_GATEWAY_EXECUTION_HEADER,
} from '@agentrail/simulation-tokens';
import { providerFingerprint } from '@agentrail/telemetry';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';

import { createWorkersAiPersonaChat } from '../../src/adapters/cloudflare/workers-ai-adapter.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import { simulationPersonaRoutes } from '../../src/modules/simulation-persona/routes.js';
import { createSimulationPersonaService } from '../../src/modules/simulation-persona/service.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import type { Telemetry } from '../../src/observability/reporter.js';
import { ModelProviderError } from '../../src/ports/model-client.js';
import { ordinaryRouteDeadlinePlugin } from '../../src/plugins/ordinary-route-deadline.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';
import type {
  PersonaChat,
  PersonaChooser,
} from '../../src/ports/simulation-persona.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  insertSignUpRun,
  insertSignUpWorkflow,
  signUpSnapshots,
} from '../support/sign-up-runs.js';

/**
 * A sign-up run's persona at the persona route, against PostgreSQL, with the
 * API's own error handler reporting to a telemetry that keeps what it was
 * sent. A sign-up run has no inbox and no email address: it starts signed in
 * like a test-account run, or not signed in at all.
 *
 * What a Sentry issue is made of is `providerFingerprint`'s: every report
 * whose fingerprint differs is a new issue, and a new issue in prod posts
 * to Slack (observability.md, "Who is told").
 */

const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';

const servers: Server[] = [];
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** Workers AI, refusing every chat call with `status`. */
async function workersAiRefusing(status: number) {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(status, { 'content-type': 'text/plain' });
      response.end('upstream unavailable');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return createWorkersAiPersonaChat({
    accountId: 'account-test',
    apiToken: 'token-test',
    requestTimeoutMs: 5_000,
    baseUrl: `http://127.0.0.1:${String(port)}/`,
  });
}

/**
 * Claude, choosing `choice` after `delayMs`; each request it was given goes
 * into `asked`.
 */
function choosing(
  choice: string,
  delayMs = 0,
  asked: Parameters<PersonaChooser['ask']>[0][] = [],
): PersonaChooser {
  return {
    ask: async (input) => {
      asked.push(input);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return {
        text: JSON.stringify({ choice }),
        model: 'claude-haiku-5-5',
        requestId: null,
      };
    },
  };
}

/** Gemma, saying go ahead. */
const goingAhead: PersonaChat = {
  reply: () =>
    Promise.resolve({ text: 'Go ahead.', inputTokens: 10, outputTokens: 10 }),
};

/**
 * A claimed sign-up run, and the persona route for it, reporting to a
 * telemetry that keeps each error it is sent.
 */
async function signUpAttempt(
  runtime: DatabaseRuntime,
  input: {
    readonly chooser: PersonaChooser;
    readonly chat?: PersonaChat;
    readonly browserSetup?: 'playwright_mcp' | null;
    readonly deadlineMs?: number;
  },
) {
  const graph = await insertActiveOrganizationGraph(runtime.db);
  const tenant = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
  };
  const links = await insertSignUpWorkflow(runtime.db, {
    ...tenant,
    browserSetup: input.browserSetup ?? null,
  });
  const run = await insertSignUpRun(runtime.db, { ...tenant, links });
  const executions = createSimulationExecutionService({
    judging: { request: () => Promise.resolve() },
    snapshots: signUpSnapshots,
    testCredentialKey: Buffer.alloc(32, 7),
    reportFailure: (error) => {
      throw error;
    },
    database: runtime.db,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: RUN_TOKEN_SECRET,
    gatewayBaseUrl: 'http://gateway.test:3002',
  });
  const [assignment] = await executions.claim({
    runnerId: 'runner-a',
    capacity: 1,
  });
  if (!assignment) throw new Error('expected the sign-up run to be claimed');
  const { executionId } = assignment;
  const root = await mkdtemp(join(tmpdir(), 'argus-persona-inbox-'));
  roots.push(root);
  const records = await createBlobStore({
    backend: 'filesystem',
    profileId: storageProfileId('local'),
    rootDirectory: root,
  });
  const persona = createSimulationPersonaService({
    database: runtime.db,
    model: '@cf/google/gemma-4-26b-a4b-it',
    lastTryMs: { words: 0, choice: 0 },
    chat: input.chat ?? goingAhead,
    chooser: input.chooser,
    records,
    secrets: {
      snapshots: signUpSnapshots,
      testCredentialKey: Buffer.alloc(32, 7),
      runTokenSecret: RUN_TOKEN_SECRET,
      gatewayBaseUrl: 'http://gateway.test:3002',
    },
  });

  const reported: unknown[] = [];
  const telemetry: Telemetry = {
    captureException: (error) => {
      reported.push(error);
    },
    startCheckIn: () => 'check-in',
    checkIn: () => undefined,
    flush: () => Promise.resolve(true),
  };
  const lines: { level: number; msg: string; [field: string]: unknown }[] = [];
  const app = Fastify({
    loggerInstance: pino(
      { level: 'info' },
      {
        write: (line: string) => {
          lines.push(JSON.parse(line) as (typeof lines)[number]);
        },
      },
    ),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(requestContextPlugin);
  await app.register(ordinaryRouteDeadlinePlugin);
  await app.register(errorHandlerPlugin, { telemetry });
  await app.register(simulationPersonaRoutes, {
    persona,
    runTokenSecret: RUN_TOKEN_SECRET,
    deadlineMs: input.deadlineMs ?? 10_000,
  });
  await app.ready();

  /** As the gateway forwards a call: stamped, the execution in its header. */
  const headers = () => ({
    'content-type': 'application/json',
    'x-argus-gateway-stamp': mintSimulationGatewayStamp({
      secret: RUN_TOKEN_SECRET,
      issuedAt: new Date(),
    }),
    [SIMULATION_GATEWAY_EXECUTION_HEADER]: executionId,
  });
  const post = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/internal/simulations/persona',
      headers: headers(),
      payload,
    });
  const ask = (agentText: string) =>
    post({ via: 'turn', agentText, options: [] });
  const personaFailedAt = async () =>
    (
      await runtime.db
        .selectFrom('simulation_executions')
        .select('persona_failed_at')
        .where('id', '=', executionId)
        .executeTakeFirstOrThrow()
    ).persona_failed_at;
  return {
    app,
    run,
    headers,
    post,
    ask,
    reported,
    lines,
    personaFailedAt,
  };
}

describe('the persona failing at its models', () => {
  // Fails if someone stops reporting the persona's failure, drops the
  // provider from Workers AI's error (every kind of failure would fall into
  // one Sentry issue), stops naming the cause on the route's warn line
  // (prod, 2026-11-19), or stops marking the attempt ours.
  it.each([
    {
      name: 'Workers AI unavailable for the words',
      choice: 'reply',
      chat: () => workersAiRefusing(503),
      fingerprint: [
        'PersonaProviderError',
        'cloudflare',
        '503',
        'Workers AI answered HTTP 503',
      ],
    },
  ])(
    '$name: 502, its own issue, the cause logged, the attempt ours',
    async (row) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const attempt = await signUpAttempt(runtime, {
          chooser: choosing(row.choice),
          chat: await row.chat(),
        });
        try {
          const answered = await attempt.ask('Should I use the CLI?');
          expect(answered.statusCode, answered.body).toBe(502);

          expect(attempt.reported).toHaveLength(1);
          expect(providerFingerprint(attempt.reported[0])).toEqual(
            row.fingerprint,
          );
          const warned = attempt.lines.find(
            ({ msg }) => msg === 'persona failed',
          );
          expect(warned?.err).toMatchObject({ type: row.fingerprint[0] });
          expect(await attempt.personaFailedAt()).not.toBeNull();
        } finally {
          await attempt.app.close();
        }
      });
    },
  );

  // Fails if someone marks only the failures the persona returns: the
  // driver also reads the deadline's 503 when the answer comes too late, and
  // the error handler's 500 for a fault of ours, and ends the agent on each.
  it.each([
    {
      name: "the route's deadline answers before the persona",
      chooser: choosing('reply', 1_500),
      status: 503,
    },
    {
      name: 'a fault of ours in the persona',
      chooser: {
        ask: () => Promise.reject(new TypeError('a fault of ours')),
      } satisfies PersonaChooser,
      status: 500,
    },
  ])('marks the attempt ours when $name', async (row) => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const attempt = await signUpAttempt(runtime, {
        chooser: row.chooser,
        deadlineMs: 300,
      });
      try {
        const answered = await attempt.ask('Should I use the CLI?');
        expect(answered.statusCode).toBe(row.status);
        await expect
          .poll(attempt.personaFailedAt, { timeout: 5_000 })
          .not.toBeNull();
      } finally {
        await attempt.app.close();
      }
    });
  });
});

describe('the persona failing where the agent is not ended for it', () => {
  // Fails if someone marks a failed page: the driver leaves the consent
  // undone and still gives the agent its words, so the run goes on, and a
  // gate run that then finished would be retried instead of judged.
  it('leaves the attempt as it is when a page fails', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const attempt = await signUpAttempt(runtime, {
        // An answer that is no page answer: the persona fails the page.
        chooser: choosing('reply'),
        browserSetup: 'playwright_mcp',
      });
      try {
        const answered = await attempt.post({
          purpose: 'consent_button',
          page: {
            url: 'https://jobboard.test/oauth/consent',
            nodes: [{ n: 1, role: 'button', name: 'Allow' }],
          },
        });
        expect(answered.statusCode).toBe(502);
        expect(await attempt.personaFailedAt()).toBeNull();
      } finally {
        await attempt.app.close();
      }
    });
  });

  // Fails if someone marks a failure no driver read: a driver stopped at its
  // time budget goes without waiting for its question, and a gate run that
  // ran out of time would be retried instead of judged. Fails too if someone
  // reports it: nothing failed, the run ended (prod, 2026-11-19: three runs
  // stopped at their 30-minute budget mid-answer, each a Sentry error).
  it('leaves the attempt as it is when the driver has gone', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      let settled: () => void = () => undefined;
      const answeredLate = new Promise<void>((resolve) => {
        settled = resolve;
      });
      const attempt = await signUpAttempt(runtime, {
        // Claude's call ends when the request that asked for it does.
        chooser: {
          ask: async ({ signal }) => {
            await new Promise((resolve) => setTimeout(resolve, 600));
            settled();
            if (signal?.aborted === true)
              throw new ModelProviderError(
                'anthropic',
                false,
                'the request was cancelled',
                null,
              );
            throw new Error('expected the driver to have gone');
          },
        },
      });
      try {
        const address = await attempt.app.listen({
          port: 0,
          host: '127.0.0.1',
        });
        const leaving = request(`${address}/internal/simulations/persona`, {
          method: 'POST',
          headers: attempt.headers(),
        });
        leaving.on('error', () => undefined);
        leaving.end(
          JSON.stringify({
            via: 'turn',
            agentText: 'Still there?',
            options: [],
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 100));
        leaving.destroy();
        await answeredLate;
        // The route's own write, had it made one, comes straight after.
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(await attempt.personaFailedAt()).toBeNull();
        expect(attempt.reported).toEqual([]);
      } finally {
        await attempt.app.close();
      }
    });
  });
});

describe("a sign-up run's persona", () => {
  // Fails if someone gives a sign-up run an email address or offers it
  // `read_email_code` again: every sign-up run made a new account on the
  // product with its own address, and on our own product that looped into
  // 70+ accounts.
  it('is never given an address nor offered a code from an email, and says a link has not arrived', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked: Parameters<PersonaChooser['ask']>[0][] = [];
      const told: Parameters<PersonaChat['reply']>[0][] = [];
      const attempt = await signUpAttempt(runtime, {
        chooser: choosing('open_link', 0, asked),
        chat: {
          reply: (input) => {
            told.push(input);
            return Promise.resolve({
              text: "It hasn't arrived yet.",
              inputTokens: 10,
              outputTokens: 10,
            });
          },
        },
        browserSetup: 'playwright_mcp',
      });
      try {
        const answered = await attempt.ask(
          'Which email address should I sign up with, and can you send me the verification link?',
        );
        expect(answered.statusCode, answered.body).toBe(200);
        expect(answered.json()).toEqual({ reply: "It hasn't arrived yet." });

        expect(
          asked.map(
            ({ answerSchema }) =>
              (
                answerSchema?.schema as {
                  properties: { choice: { enum: string[] } };
                }
              ).properties.choice.enum,
          ),
        ).toEqual([['reply', 'not_waiting', 'open_link', 'approve_consent']]);
        expect(asked[0]?.system).not.toContain('read_email_code');
        expect(told).toHaveLength(1);
        expect(told[0]?.system).not.toMatch(/email address|@/);
        expect(told[0]?.user).toContain('The email has not arrived yet.');
      } finally {
        await attempt.app.close();
      }
    });
  });

  // Fails if someone drops the attempt's earlier exchanges on the way to
  // either model: runs answered agents that had stopped, again and again
  // (prod, 2026-11-19).
  it('tells both models what the persona already answered', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const asked: Parameters<PersonaChooser['ask']>[0][] = [];
      const wordsRead: string[] = [];
      const attempt = await signUpAttempt(runtime, {
        chooser: choosing('reply', 0, asked),
        chat: {
          reply: ({ user }) => {
            wordsRead.push(user);
            return Promise.resolve({
              text: 'Go ahead.',
              inputTokens: 10,
              outputTokens: 10,
            });
          },
        },
      });
      try {
        const answered = await attempt.post({
          via: 'turn',
          agentText: 'Should I use the CLI or the API?',
          options: [],
          earlier: [
            { asked: 'Which framework should I use?', reply: 'Pick one.' },
          ],
        });
        expect(answered.statusCode, answered.body).toBe(200);
        for (const read of [asked[0]?.user, wordsRead[0]]) {
          expect(read).toContain('Which framework should I use?');
          expect(read).toContain('Pick one.');
        }
      } finally {
        await attempt.app.close();
      }
    });
  });
});
