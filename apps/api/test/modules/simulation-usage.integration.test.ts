import { createServer } from 'node:http';

import type { DatabaseRuntime } from '@agentrail/db';
import {
  mintSimulationGatewayStamp,
  mintSimulationRunnerStamp,
  SIMULATION_MODEL_CALL_HEADER,
} from '@agentrail/simulation-tokens';
import { describe, expect, it } from 'vitest';

import { createOpenAiChatClient } from '../../src/adapters/models/openai-chat.js';
import { recordingAsk } from '../../src/adapters/models/recording-model.js';
import type { ModelRouter } from '../../src/adapters/models/router.js';
import { createModelCallRecorder } from '../../src/modules/model-spend/index.js';
import { createSimulationJudgingService } from '../../src/modules/simulation-judging/judging-service.js';
import { buildApp } from '../../src/app.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import { insertQueuedRun } from '../support/simulation-builders.js';

/**
 * What each provider call spent, as the credential gateway reports it, through
 * to the run the user reads: priced when it arrives, under the model that
 * served it, at models.dev's prices as the installed snapshot has them.
 */

const NOW = new Date('2026-10-04T10:00:00.000Z');
const RUN_TOKEN_SECRET = 'a-secret-long-enough-for-an-hmac-0123456789';
const RUNNER_SECRET = 'another-secret-long-enough-for-an-hmac-0123';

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
};

const gatewayStamp = (secret = RUN_TOKEN_SECRET) => ({
  'x-argus-gateway-stamp': mintSimulationGatewayStamp({
    secret,
    issuedAt: new Date(),
  }),
});

/** A workspace with a queued OpenAI run, claimed by a runner: one attempt. */
async function claimedRun(runtime: DatabaseRuntime) {
  const graph = await insertActiveOrganizationGraph(runtime.db, {
    userExternalAuthId: 'external-usage-user',
    orgExternalAuthId: 'external-usage-org',
  });
  const { run } = await insertQueuedRun(runtime.db, {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    createdBy: graph.user.id,
    provider: 'openai',
  });
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () =>
        Promise.resolve({
          mode: 'direct_user',
          caller: {
            type: 'user',
            externalAuthUserId: graph.user.external_auth_id,
          },
          authority: { externalAuthUserId: graph.user.external_auth_id },
          externalAuthOrgId: graph.organization.external_auth_id ?? '',
          externalAuthSessionId: 'session-usage-test',
          tokenId: 'token-usage-test',
          issuedAt: new Date('2026-10-04T09:00:00.000Z'),
          expiresAt: new Date('2026-10-04T11:00:00.000Z'),
        }),
    },
    externalAuth: createExternalAuthStub(),
    now: () => NOW,
  };
  const app = await buildApp({
    config,
    database: { ...runtime, close: () => Promise.resolve() },
    authTenant,
  });

  /** The run's next attempt, as a runner claims it. */
  const claim = async () => {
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
    return assignment.executionId;
  };
  const executionId = await claim();

  const report = (
    call: Record<string, unknown>,
    headers: Record<string, string> = gatewayStamp(),
  ) =>
    app.inject({
      method: 'POST',
      url: '/internal/simulations/usage',
      headers,
      payload: {
        executionId,
        provider: 'openai',
        answeredAt: NOW.toISOString(),
        completed: true,
        ...call,
      },
    });
  const read = async <T>(path: string) => {
    const response = await app.inject({
      method: 'GET',
      url: `/v1/workspaces/${graph.workspace.id}/simulations${path}`,
      headers: { authorization: 'Bearer test-access-token' },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };
  const header = async () =>
    (await read<{ usage: Record<string, unknown> }>(`/${run.id}`)).usage;
  return { app, runtime, graph, run, claim, report, read, header };
}

/** Codex's second and third answers and OpenCode's title call, as captured. */
const CALLS = [
  {
    model: 'gpt-6-luna',
    inputTokens: 3,
    outputTokens: 88,
    cacheReadTokens: 0,
    cacheWriteTokens: 11_714,
    reasoningTokens: 0,
  },
  {
    model: 'gpt-6-luna',
    inputTokens: 3,
    outputTokens: 128,
    cacheReadTokens: 11_714,
    cacheWriteTokens: 113,
    reasoningTokens: 45,
  },
  {
    model: 'gpt-5.4-nano-2026-03-17',
    inputTokens: 548,
    outputTokens: 13,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  },
] as const;

describe('what a run spent', () => {
  it('adds each call to its attempt under the model that served it, priced as it arrives', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, graph, report, header } = await claimedRun(runtime);

      const delivery = {
        ...gatewayStamp(),
        [SIMULATION_MODEL_CALL_HEADER]: '123e4567-e89b-42d3-a456-426614174000',
      };
      for (const [call, headers] of [
        [
          { ...CALLS[0], answeredAt: '2026-10-03T23:59:59.000Z' },
          {
            ...gatewayStamp(),
            [SIMULATION_MODEL_CALL_HEADER]:
              '123e4567-e89b-42d3-a456-426614174001',
          },
        ],
        [
          CALLS[1],
          {
            ...gatewayStamp(),
            [SIMULATION_MODEL_CALL_HEADER]:
              '123e4567-e89b-42d3-a456-426614174002',
          },
        ],
        [CALLS[2], delivery],
        [CALLS[2], delivery],
      ] as const) {
        const recorded = await report(call, headers);
        expect(recorded.statusCode, recorded.body).toBe(200);
      }

      // gpt-6-luna at $0.10 / $0.50 / $0.01 / $0.125 per million input,
      // output, cache read and cache write: $0.00150855 + $0.000195565. The
      // dated nano is priced as gpt-5.4-nano, $0.20 / $1.25: $0.00012585.
      expect(await header()).toStrictEqual({
        tokensIn: '554',
        tokensOut: '229',
        cacheReadTokens: '11714',
        cacheWriteTokens: '11827',
        reasoningTokens: '45',
        totalTokens: '24324',
        providerCalls: 3,
        cost: '0.001829965',
        byModel: [
          {
            provider: 'openai',
            model: 'gpt-5.4-nano-2026-03-17',
            tokensIn: '548',
            tokensOut: '13',
            cacheReadTokens: '0',
            cacheWriteTokens: '0',
            reasoningTokens: '0',
            totalTokens: '561',
            providerCalls: 1,
            cost: '0.00012585',
          },
          {
            provider: 'openai',
            model: 'gpt-6-luna',
            tokensIn: '6',
            tokensOut: '216',
            cacheReadTokens: '11714',
            cacheWriteTokens: '11827',
            reasoningTokens: '45',
            totalTokens: '23763',
            providerCalls: 2,
            cost: '0.001704115',
          },
        ],
      });

      // One spend row per call: the redelivered nano report added none.
      const spend = await runtime.db
        .selectFrom('model_spend')
        .select(['source', 'model', 'occurred_at', 'estimated_usd'])
        .where('org_id', '=', graph.organization.id)
        .orderBy('occurred_at')
        .orderBy('model', 'desc')
        .execute();
      expect(
        spend.map((row) => ({
          ...row,
          occurred_at: row.occurred_at.toISOString(),
          estimated_usd: Number(row.estimated_usd),
        })),
      ).toStrictEqual([
        {
          source: 'agent',
          model: 'gpt-6-luna',
          occurred_at: '2026-10-03T23:59:59.000Z',
          estimated_usd: 0.00150855,
        },
        {
          source: 'agent',
          model: 'gpt-6-luna',
          occurred_at: expect.any(String) as string,
          estimated_usd: 0.000195565,
        },
        {
          source: 'agent',
          model: 'gpt-5.4-nano-2026-03-17',
          occurred_at: expect.any(String) as string,
          estimated_usd: 0.00012585,
        },
      ]);

      // A model models.dev does not price: its tokens count, and the run's
      // cost becomes unknown rather than a sum that leaves it out.
      const unpriced = await report({
        model: 'a-model-nobody-prices',
        inputTokens: 10,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: null,
      });
      expect(unpriced.statusCode, unpriced.body).toBe(200);
      expect(await header()).toMatchObject({
        tokensIn: '564',
        providerCalls: 4,
        cost: null,
      });

      await app.close();
    });
  }, 120_000);

  // Fails if judging only records spend after it accepts the model's answer.
  it('counts a judge response with reported usage even when it cannot be used', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, run } = await claimedRun(runtime);
      const provider = createServer((request, response) => {
        request.resume();
        response.writeHead(200, {
          'content-type': 'application/json',
          'x-request-id': 'judging-refusal',
        });
        response.end(
          JSON.stringify({
            model: 'gpt-6-luna',
            usage: {
              prompt_tokens: 100,
              completion_tokens: 20,
              prompt_tokens_details: { cached_tokens: 80 },
            },
            choices: [
              {
                finish_reason: 'stop',
                message: { content: null, refusal: 'Declined' },
              },
            ],
          }),
        );
      });
      try {
        await new Promise<void>((resolve) =>
          provider.listen(0, '127.0.0.1', resolve),
        );
        const address = provider.address();
        if (address === null || typeof address === 'string')
          throw new Error('Expected a TCP listener');
        const client = createOpenAiChatClient({
          provider: 'openai',
          baseUrl: `http://127.0.0.1:${address.port}/`,
          apiKey: 'test-key',
          requestTimeoutMs: 1_000,
        });
        const record = createModelCallRecorder({
          database: runtime.db,
          now: () => NOW,
        });
        const models: ModelRouter = {
          clientFor: (_route, attribution) =>
            attribution === null
              ? client
              : {
                  provider: client.provider,
                  ask: recordingAsk(
                    (asked) => client.ask(asked),
                    client.provider,
                    { record, attribution },
                  ),
                },
          agentAccessFor: () => ({ notSet: 'unused' }),
        };
        const judging = createSimulationJudgingService({
          database: runtime.db,
          storageProfile: 'local',
          store: undefined,
          snapshots: {
            readVaultSnapshot: () =>
              Promise.reject(new Error('Unexpected vault read')),
            currentVersionId: () =>
              Promise.reject(new Error('Unexpected vault lookup')),
          },
          models,
          now: () => NOW,
        });
        const scope = {
          orgId: run.org_id,
          workspaceId: run.workspace_id,
          runId: run.id,
        };
        const question = {
          key: 'reason_against',
          subject: {
            kind: 'product',
            product: { kind: 'workspace_product', key: 'ledgerline' },
          },
          question: {
            kind: 'reason_against',
            input: {
              request: 'Compare options',
              product: 'Ledgerline',
              said: [],
            },
          },
        } as const;
        // The same provider request asked twice -- a step retried -- is one
        // row: its request id is the call's key.
        for (let asked = 0; asked < 2; asked += 1) {
          const outcome = await judging.ask(scope, question, () => undefined);
          expect(outcome.kind).toBe('failed');
        }

        const spend = await runtime.db
          .selectFrom('model_spend')
          .select(['source', 'call_id', 'provider', 'model', 'estimated_usd'])
          .where('org_id', '=', run.org_id)
          .execute();
        expect(
          spend.map((row) => ({
            ...row,
            estimated_usd: Number(row.estimated_usd),
          })),
        ).toStrictEqual([
          {
            source: 'judge',
            call_id: 'openai:judging-refusal',
            provider: 'openai',
            model: 'gpt-6-luna',
            estimated_usd: 0.0000128,
          },
        ]);
      } finally {
        await new Promise<void>((resolve) => provider.close(() => resolve()));
        await app.close();
      }
    });
  }, 120_000);

  // Fails if someone stores reasoning tokens as output or adds them to it,
  // replaces a row's count with the latest call's instead of summing, adds a
  // call that did not say with a plain `+` (the row turns null), or turns a
  // model's null into 0.
  it('stores reasoning tokens beside the output, summed per model, null only while no call said', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, run, report } = await claimedRun(runtime);

      for (const call of [
        // Codex's third and fourth answers on its WebSocket, as captured.
        ...CALLS.slice(1, 2),
        {
          model: 'gpt-6-luna',
          inputTokens: 3,
          outputTokens: 89,
          cacheReadTokens: 11_827,
          cacheWriteTokens: 181,
          reasoningTokens: 53,
        },
        // Claude Code's captured answer, as the gateway reads it after its
        // first event (no thinking count yet) and then in full.
        {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 16,
          cacheReadTokens: 0,
          cacheWriteTokens: 28_831,
          reasoningTokens: null,
        },
        {
          provider: 'anthropic',
          model: 'claude-sonnet-5-5',
          inputTokens: 2,
          outputTokens: 177,
          cacheReadTokens: 0,
          cacheWriteTokens: 28_831,
          reasoningTokens: 0,
        },
        // The captured thinking reply, read after its first event only.
        {
          provider: 'anthropic',
          model: 'claude-haiku-5-5',
          inputTokens: 492,
          outputTokens: 7,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: null,
        },
      ]) {
        const recorded = await report(call);
        expect(recorded.statusCode, recorded.body).toBe(200);
      }

      const rows = await runtime.db
        .selectFrom('simulation_execution_usage')
        .select(['model', 'output_tokens', 'reasoning_tokens'])
        .where('run_id', '=', run.id)
        .orderBy('model')
        .execute();
      expect(rows).toStrictEqual([
        {
          model: 'claude-haiku-5-5',
          output_tokens: '7',
          reasoning_tokens: null,
        },
        {
          model: 'claude-sonnet-5-5',
          output_tokens: '193',
          reasoning_tokens: '0',
        },
        { model: 'gpt-6-luna', output_tokens: '217', reasoning_tokens: '98' },
      ]);

      await app.close();
    });
  }, 120_000);

  it("lists a run with its current attempt's spend, and each attempt with its own", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, run, claim, report, read } = await claimedRun(runtime);
      const [first, , second] = CALLS;
      expect((await report(first)).statusCode).toBe(200);

      // The runner stops reporting: the sweep ends the first attempt, the run
      // waits again, and the next claim is its second attempt.
      const sweep = createSimulationExecutionService({
        // Nothing here is judged; the send has its own test in simulation-execution.integration.test.ts.
        judging: { request: () => Promise.resolve() },
        snapshots: undefined,
        testCredentialKey: Buffer.alloc(32, 7),
        // The sweep reports the lease it closes; this test reads only spend.
        reportFailure: () => undefined,
        database: runtime.db,
        leaseSeconds: 60,
        maxAttempts: 3,
        runTokenSecret: RUN_TOKEN_SECRET,
        gatewayBaseUrl: 'http://gateway.test:3002',
        now: () => new Date(Date.now() + 120_000),
      });
      expect(await sweep.expireDeadLeases()).toBe(1);
      const retried = await claim();
      expect(
        (await report({ ...second, executionId: retried })).statusCode,
      ).toBe(200);

      // gpt-6-luna's first answer: $0.00150855. The dated nano's: $0.00012585.
      const firstSpent = {
        tokensIn: '3',
        tokensOut: '88',
        cacheReadTokens: '0',
        cacheWriteTokens: '11714',
        reasoningTokens: '0',
        totalTokens: '11805',
        providerCalls: 1,
        cost: '0.00150855',
        byModel: [
          {
            provider: 'openai',
            model: 'gpt-6-luna',
            tokensIn: '3',
            tokensOut: '88',
            cacheReadTokens: '0',
            cacheWriteTokens: '11714',
            reasoningTokens: '0',
            totalTokens: '11805',
            providerCalls: 1,
            cost: '0.00150855',
          },
        ],
      };
      const secondSpent = {
        tokensIn: '548',
        tokensOut: '13',
        cacheReadTokens: '0',
        cacheWriteTokens: '0',
        reasoningTokens: '0',
        totalTokens: '561',
        providerCalls: 1,
        cost: '0.00012585',
        byModel: [
          {
            provider: 'openai',
            model: 'gpt-5.4-nano-2026-03-17',
            tokensIn: '548',
            tokensOut: '13',
            cacheReadTokens: '0',
            cacheWriteTokens: '0',
            reasoningTokens: '0',
            totalTokens: '561',
            providerCalls: 1,
            cost: '0.00012585',
          },
        ],
      };
      const listed = await read<{
        items: Array<{ runId: string; usage: unknown }>;
      }>('');
      expect(
        listed.items.find((item) => item.runId === run.id)?.usage,
      ).toStrictEqual(secondSpent);
      const { attempts } = await read<{
        attempts: Array<{ attempt: number; usage: unknown }>;
      }>(`/${run.id}/attempts`);
      expect(
        attempts.map(({ attempt, usage }) => ({ attempt, usage })),
      ).toStrictEqual([
        { attempt: 1, usage: firstSpent },
        { attempt: 2, usage: secondSpent },
      ]);

      await app.close();
    });
  }, 120_000);

  it('takes usage only from the gateway, and refuses an attempt that does not exist', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, report } = await claimedRun(runtime);
      const call = CALLS[0];

      for (const { name, headers, status } of [
        { name: 'no stamp', headers: {}, status: 401 },
        {
          // What a container could make: it holds a run token, never the
          // secret that signed it.
          name: 'a stamp made with another secret',
          headers: gatewayStamp('a-secret-a-container-could-have-0123456789'),
          status: 401,
        },
      ]) {
        const refused = await report({ ...call }, headers);
        expect(refused.statusCode, name).toBe(status);
      }

      const unknown = await report({
        ...call,
        executionId: '0193f8c2-e7c2-7000-8000-00000000c0de',
      });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toStrictEqual({ kind: 'unknown_execution' });

      await app.close();
    });
  }, 120_000);
});
