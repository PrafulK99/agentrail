import type {
  CustomerExecutionLaunchResponse,
  CustomerExecutionListResponse,
  CustomerModelsListResponse,
  CustomerScenario,
  CustomerScenarioBulkCreateResponse,
  CustomerScenarioListResponse,
  CustomerStarterRepositoryListResponse,
  CustomerTopic,
  CustomerWorkflowCreateResponse,
  CustomerWorkflowDetail,
  CustomerWorkflowListResponse,
  CustomerWorkspaceResponse,
  ManualTestCredential,
  ManualTestCredentialListResponse,
  OrganizationProviderCredential,
  OrganizationProviderCredentialListResponse,
} from '@agentrail/contracts';
import type { DatabaseExecutor } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  ALL_PERMISSIONS,
  bearer,
  customerApiFixture,
} from '../support/customer-api.js';

/**
 * The thirteen Customer API routes end to end over a real database,
 * as a customer's release job calls them.
 */

async function runCount(db: DatabaseExecutor, workspaceId: string) {
  const rows = await db
    .selectFrom('simulation_runs')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .execute();
  return rows.length;
}

/** Runs the Customer API must never show: a gate run, an A/B side, a held-out scenario's. */
async function insertInternalRuns(
  db: DatabaseExecutor,
  input: { runId: string; heldOutScenarioId: string },
) {
  const row = await db
    .selectFrom('simulation_runs')
    .selectAll()
    .where('id', '=', input.runId)
    .executeTakeFirstOrThrow();
  const seed = Object.fromEntries(
    Object.entries(row).filter(([column]) => column !== 'id'),
  ) as Omit<typeof row, 'id'>;
  const scope = { org_id: seed.org_id, workspace_id: seed.workspace_id };
  const check = await db
    .insertInto('pr_checks')
    .values({
      ...scope,
      repository: 'mailer/mailer-node',
      repository_id: '650221443',
      pr_number: 1193,
      pr_title: 'Add domain activation methods',
      head_sha: 'a'.repeat(40),
      base_ref: 'main',
      base_sha: 'b'.repeat(40),
      state: 'testing',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const test = await db
    .insertInto('simulation_tests')
    .values({ ...scope, pr_check_id: check.id, plan: {}, rules: null })
    .returning('id')
    .executeTakeFirstOrThrow();
  const heldOutVersion = await db
    .selectFrom('scenario_versions')
    .select('id')
    .where('scenario_id', '=', input.heldOutScenarioId)
    .executeTakeFirstOrThrow();
  const [gate, testSide, heldOut] = await Promise.all([
    db
      .insertInto('simulation_runs')
      .values({
        ...seed,
        run_kind: 'gate',
        gate_run: 'known_good',
        scenario_kind: null,
        scenario_version_id: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow(),
    db
      .insertInto('simulation_runs')
      .values({ ...seed, test_id: test.id, test_side: 'a' })
      .returning('id')
      .executeTakeFirstOrThrow(),
    db
      .insertInto('simulation_runs')
      .values({ ...seed, scenario_version_id: heldOutVersion.id })
      .returning('id')
      .executeTakeFirstOrThrow(),
  ]);
  return { gate: gate.id, testSide: testSide.id, heldOut: heldOut.id };
}

describe('the Customer API', () => {
  // Fails if someone breaks a route's mapping, lets a held-out scenario or an
  // internal run through, or launches twice on a repeated
  // Idempotency-Key.
  it('creates, launches and reads as a release job does', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      const { ours } = f;
      const { sonnet, sol } = f.agentModels;
      try {
        const key = await f.createKey([...ALL_PERMISSIONS]);
        const call = (
          method: 'GET' | 'POST',
          url: string,
          payload?: object,
          headers: Record<string, string> = {},
        ) =>
          f.app.inject({
            method,
            url,
            headers: { ...bearer(key.secret), ...headers },
            ...(payload === undefined ? {} : { payload }),
          });

        // 1. Which workspace the key reaches.
        const workspace = await call('GET', '/v1/workspace');
        expect(workspace.statusCode, workspace.body).toBe(200);
        const summary = workspace.json<CustomerWorkspaceResponse>();
        expect(summary.workspace.id).toBe(ours.workspaceId);
        expect(summary.products).toEqual([
          expect.objectContaining({ key: 'mailer', name: 'Mailer' }),
        ]);
        expect(summary.topics).toEqual([
          { id: ours.topicId, name: 'Transactional email', description: null },
        ]);
        expect(summary.agentModels.map(({ id }) => id).sort()).toEqual(
          [sonnet.id, sol.id].sort(),
        );
        // Core counts runs and caps none (`unlimitedExecutionQuota`).
        expect(summary.quota).toEqual({
          used: 0,
          limit: null,
          resetsAt: expect.any(String) as string,
        });

        // 2. A topic, a workflow and a scenario.
        const topic = await call('POST', '/v1/topics', { name: 'Onboarding' });
        expect(topic.statusCode, topic.body).toBe(201);
        const topicId = topic.json<CustomerTopic>().id;

        const added = await call('POST', '/v1/workflows', {
          job: 'export the list of bounced emails',
          productKey: 'mailer',
          surfaces: ['api'],
        });
        expect(added.statusCode, added.body).toBe(201);
        const [addedItem] = added.json<CustomerWorkflowCreateResponse>().items;
        expect(addedItem).toMatchObject({
          created: true,
          workflow: {
            title: 'Export the list of bounced emails',
            productKey: 'mailer',
            surface: 'api',
            goal: {
              job: 'export the list of bounced emails',
              outcome:
                'A list of the emails Mailer could not deliver was exported.',
            },
            scenarios: [],
          },
        });

        const workflows = await call('GET', '/v1/workflows');
        expect(workflows.statusCode, workflows.body).toBe(200);
        const listedWorkflows = workflows.json<CustomerWorkflowListResponse>();
        expect(listedWorkflows.items.map(({ id }) => id).sort()).toEqual(
          [ours.workflowId, addedItem?.workflow.id].sort(),
        );
        expect(
          listedWorkflows.items.find(({ id }) => id === ours.workflowId),
        ).toMatchObject({ scenarioCount: 1, ready: true });

        const workflow = await call('GET', `/v1/workflows/${ours.workflowId}`);
        expect(workflow.statusCode, workflow.body).toBe(200);
        const detail = workflow.json<CustomerWorkflowDetail>();
        expect(detail.scenarios.map(({ id }) => id)).toEqual([
          ours.visibleScenarioId,
        ]);
        expect(detail.scenarioCount).toBe(1);

        const scenario = await call('POST', '/v1/scenarios', {
          productKey: 'mailer',
          topicId,
          kind: 'named',
          ask: 'Use Mailer to send the welcome message.',
          agentModelIds: [sonnet.id],
        });
        expect(scenario.statusCode, scenario.body).toBe(201);
        const created = scenario.json<CustomerScenario>();
        expect(created).toEqual({
          id: created.id,
          workflowId: null,
          productKey: 'mailer',
          topicId,
          kind: 'named',
          competitorKey: null,
          ask: 'Use Mailer to send the welcome message.',
          persona: null,
          judgeInstructions: null,
          surface: 'any',
          starterRepository: 'auto',
          browser: true,
          paused: false,
          agentModelIds: [sonnet.id],
        });
        const stored = await f.db
          .selectFrom('scenarios')
          .select(['held_out', 'created_by'])
          .where('id', '=', created.id)
          .executeTakeFirstOrThrow();
        expect(stored).toEqual({ held_out: false, created_by: null });

        // 3. Held-out scenarios do not exist on the Customer API.
        const scenarios = await call('GET', '/v1/scenarios');
        const listedScenarios = scenarios
          .json<CustomerScenarioListResponse>()
          .items.map(({ id }) => id);
        expect(listedScenarios.sort()).toEqual(
          [ours.visibleScenarioId, created.id].sort(),
        );
        const inWorkflow = await call(
          'GET',
          `/v1/scenarios?workflowId=${ours.workflowId}`,
        );
        expect(
          inWorkflow
            .json<CustomerScenarioListResponse>()
            .items.map(({ id }) => id),
        ).toEqual([ours.visibleScenarioId]);
        const one = await call(
          'GET',
          `/v1/scenarios/${ours.visibleScenarioId}`,
        );
        expect(one.statusCode, one.body).toBe(200);
        const heldOut = await call(
          'GET',
          `/v1/scenarios/${ours.heldOutScenarioId}`,
        );
        expect(heldOut.statusCode, heldOut.body).toBe(404);
        const heldOutLaunch = await call('POST', '/v1/executions', {
          scenarioId: ours.heldOutScenarioId,
          agentModelId: sonnet.id,
        });
        expect(heldOutLaunch.statusCode, heldOutLaunch.body).toBe(404);

        // 4. One execution, retried with the same Idempotency-Key.
        const single = {
          scenarioId: ours.visibleScenarioId,
          agentModelId: sonnet.id,
        };
        const launched = await call('POST', '/v1/executions', single, {
          'idempotency-key': 'release-1',
        });
        expect(launched.statusCode, launched.body).toBe(201);
        const first = launched.json<CustomerExecutionLaunchResponse>();
        expect(first).toEqual({
          batchId: null,
          executions: [
            {
              id: expect.any(String) as string,
              scenarioId: ours.visibleScenarioId,
              agentModelId: sonnet.id,
              agent: 'claude-code',
              model: 'claude-sonnet-5-5',
              status: 'waiting',
            },
          ],
          skipped: [],
        });
        expect(await runCount(f.db, ours.workspaceId)).toBe(1);
        const replayed = await call('POST', '/v1/executions', single, {
          'idempotency-key': 'release-1',
        });
        expect(replayed.statusCode, replayed.body).toBe(201);
        expect(replayed.json()).toEqual(first);
        expect(await runCount(f.db, ours.workspaceId)).toBe(1);
        const mismatched = await call(
          'POST',
          '/v1/executions',
          { ...single, agentModelId: sol.id },
          { 'idempotency-key': 'release-1' },
        );
        expect(mismatched.statusCode, mismatched.body).toBe(409);
        expect(await runCount(f.db, ours.workspaceId)).toBe(1);

        // 5. A batch over the workflow: its visible scenario on both models,
        // and the held-out one neither run nor named.
        const batch = await call(
          'POST',
          '/v1/executions',
          { workflowIds: [ours.workflowId] },
          { 'idempotency-key': 'release-2' },
        );
        expect(batch.statusCode, batch.body).toBe(201);
        const batchBody = batch.json<CustomerExecutionLaunchResponse>();
        expect(
          batchBody.executions
            .map(
              ({ scenarioId, agentModelId }) => `${scenarioId}:${agentModelId}`,
            )
            .sort(),
        ).toEqual(
          [
            `${ours.visibleScenarioId}:${sonnet.id}`,
            `${ours.visibleScenarioId}:${sol.id}`,
          ].sort(),
        );
        expect(batch.body).not.toContain(ours.heldOutScenarioId);
        expect(await runCount(f.db, ours.workspaceId)).toBe(3);
        const batchReplay = await call(
          'POST',
          '/v1/executions',
          { workflowIds: [ours.workflowId] },
          { 'idempotency-key': 'release-2' },
        );
        expect(batchReplay.json()).toEqual(batchBody);
        expect(await runCount(f.db, ours.workspaceId)).toBe(3);

        // 6. Listing shows the three launched runs and nothing internal.
        const firstRunId = first.executions[0]?.id ?? '';
        const internal = await insertInternalRuns(f.db, {
          runId: firstRunId,
          heldOutScenarioId: ours.heldOutScenarioId,
        });
        const listed = await call('GET', '/v1/executions');
        expect(listed.statusCode, listed.body).toBe(200);
        const executions = listed.json<CustomerExecutionListResponse>();
        expect(executions.items.map(({ id }) => id).sort()).toEqual(
          [firstRunId, ...batchBody.executions.map(({ id }) => id)].sort(),
        );
        expect(executions.items[0]).toMatchObject({
          scenarioId: ours.visibleScenarioId,
          workflowId: ours.workflowId,
          status: 'waiting',
          judgingStatus: null,
        });
        const byScenario = await call(
          'GET',
          `/v1/executions?scenarioId=${ours.visibleScenarioId}&agentModelId=${sol.id}`,
        );
        expect(
          byScenario
            .json<CustomerExecutionListResponse>()
            .items.map(({ id }) => id),
        ).toEqual(
          batchBody.executions
            .filter(({ agentModelId }) => agentModelId === sol.id)
            .map(({ id }) => id),
        );
        const byWorkflow = await call(
          'GET',
          `/v1/executions?workflowId=${ours.workflowId}&limit=2`,
        );
        const pageOne = byWorkflow.json<CustomerExecutionListResponse>();
        expect(pageOne.items).toHaveLength(2);
        expect(pageOne.nextCursor).not.toBeNull();
        const pageTwo = await call(
          'GET',
          `/v1/executions?workflowId=${ours.workflowId}&limit=2&cursor=${encodeURIComponent(pageOne.nextCursor ?? '')}`,
        );
        expect(
          pageTwo.json<CustomerExecutionListResponse>().items,
        ).toHaveLength(1);

        // 7. One execution, its result and its log; internal runs are 404.
        const execution = await call('GET', `/v1/executions/${firstRunId}`);
        expect(execution.statusCode, execution.body).toBe(200);
        expect(execution.json()).toMatchObject({
          id: firstRunId,
          scenarioId: ours.visibleScenarioId,
          workflowId: ours.workflowId,
          status: 'waiting',
          agent: 'claude-code',
          model: 'claude-sonnet-5-5',
          currentAttempt: null,
          attempts: [],
        });
        for (const absent of [
          'evaluation',
          'storageKey',
          'agentImageDigest',
          'createdBy',
          'testSide',
        ])
          expect(execution.body).not.toContain(absent);

        const result = await call('GET', `/v1/executions/${firstRunId}/result`);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json()).toMatchObject({
          attempt: null,
          judgingStatus: null,
          conclusion: null,
          state: 'not_judged',
        });

        const logs = await call('GET', `/v1/executions/${firstRunId}/logs`);
        expect(logs.statusCode, logs.body).toBe(200);
        expect(logs.json()).toMatchObject({
          status: 'waiting',
          attempt: null,
          rows: [],
          nextSeq: null,
          unavailable: expect.any(String) as string,
        });

        for (const runId of Object.values(internal)) {
          for (const suffix of ['', '/result', '/logs']) {
            const hidden = await call(
              'GET',
              `/v1/executions/${runId}${suffix}`,
            );
            expect(hidden.statusCode, `${runId}${suffix}`).toBe(404);
          }
        }
      } finally {
        await f.app.close();
      }
    });
  }, 120_000);

  // Fails if someone drops the per-key write limit, or answers it outside
  // the public error envelope or without Retry-After.
  it('limits each key’s writes and answers 429 with Retry-After', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      try {
        const key = await f.createKey(['scenarios:write']);
        const other = await f.createKey(['scenarios:write']);
        const create = (secret: string, index: number) =>
          f.app.inject({
            method: 'POST',
            url: '/v1/topics',
            headers: bearer(secret),
            payload: { name: `Topic ${String(index)}` },
          });
        for (let index = 0; index < 60; index += 1) {
          const response = await create(key.secret, index);
          expect(response.statusCode, response.body).toBe(201);
        }
        const limited = await create(key.secret, 60);
        expect(limited.statusCode, limited.body).toBe(429);
        expect(limited.json()).toEqual({
          code: 'RATE_LIMITED',
          message:
            'Too many requests in a short time. Wait a moment and try again.',
          requestId: expect.any(String) as string,
        });
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        // Another key has its own bucket.
        expect((await create(other.secret, 61)).statusCode).toBe(201);
        // Reads have their own bucket too.
        const read = await f.app.inject({
          method: 'GET',
          url: '/v1/workspace',
          headers: bearer(key.secret),
        });
        expect(read.statusCode, read.body).toBe(200);
      } finally {
        await f.app.close();
      }
    });
  }, 120_000);

  // Fails if catalog routes, smart defaults, bulk scenario CRUD/archive,
  // matrix model-override launches with batchId filtering, surface credentials,
  // or org BYOK provider credentials break or leak across tenants.
  it('supports catalog discovery, frictionless bulk scenarios, matrix batches, surface keys, and BYOK', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const f = await customerApiFixture(runtime);
      const { sonnet, sol } = f.agentModels;
      try {
        const key = await f.createKey([...ALL_PERMISSIONS]);
        const otherKey = await f.createKey([...ALL_PERMISSIONS], {
          session: 'theirs-session',
          workspaceId: f.theirs.workspaceId,
        });
        const call = (
          method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
          url: string,
          payload?: object,
          headers: Record<string, string> = {},
          secret = key.secret,
        ) =>
          f.app.inject({
            method,
            url,
            headers: { ...bearer(secret), ...headers },
            ...(payload === undefined ? {} : { payload }),
          });

        // 1. Catalog routes: GET /v1/models and GET /v1/starter-repositories
        const modelsRes = await call('GET', '/v1/models');
        expect(modelsRes.statusCode, modelsRes.body).toBe(200);
        const models = modelsRes.json<CustomerModelsListResponse>();
        expect(models.harnesses.length).toBeGreaterThanOrEqual(2);
        expect(
          models.harnesses.flatMap((h) => h.models.map((m) => m.id)),
        ).toEqual(expect.arrayContaining([sonnet.id, sol.id]));

        const startersRes = await call('GET', '/v1/starter-repositories');
        expect(startersRes.statusCode, startersRes.body).toBe(200);
        const starters =
          startersRes.json<CustomerStarterRepositoryListResponse>();
        expect(starters.items.length).toBeGreaterThanOrEqual(1);

        // 2. Smart defaults on POST /v1/scenarios (no productKey, topicId, or kind)
        const quickCreate = await call('POST', '/v1/scenarios', {
          ask: 'Send a transactional email using Mailer SDK.',
          surface: 'api',
          starterRepository: 'empty',
          judgeInstructions: 'Verify an email API call succeeded with 200.',
        });
        expect(quickCreate.statusCode, quickCreate.body).toBe(201);
        const quick = quickCreate.json<CustomerScenario>();
        expect(quick.productKey).toBe('mailer');
        expect(quick.kind).toBe('named');
        expect(quick.surface).toBe('api');
        expect(quick.starterRepository).toBe('empty');
        expect(quick.judgeInstructions).toBe(
          'Verify an email API call succeeded with 200.',
        );

        // 3. Atomic bulk scenario creation (POST /v1/scenarios/bulk)
        const firstStarterId = starters.items[0]?.id ?? 'empty';
        const bulkCreate = await call('POST', '/v1/scenarios/bulk', {
          scenarios: [
            {
              ask: 'Verify Mailer webhook signature in Express.',
              surface: 'api',
              starterRepository: 'empty',
              judgeInstructions: 'Check both valid and tampered signatures.',
              agentModelIds: [sonnet.id],
            },
            {
              ask: 'Create an audience contact with Mailer.',
              surface: 'cli',
              starterRepository: firstStarterId,
              agentModelIds: [sonnet.id],
            },
          ],
        });
        expect(bulkCreate.statusCode, bulkCreate.body).toBe(201);
        const bulk = bulkCreate.json<CustomerScenarioBulkCreateResponse>();
        expect(bulk.items).toHaveLength(2);
        const [firstBulk, secondBulk] = bulk.items;
        expect(firstBulk?.judgeInstructions).toBe(
          'Check both valid and tampered signatures.',
        );
        expect(secondBulk?.starterRepository).toBe(firstStarterId);

        // 4. PATCH /v1/scenarios/:id updates judgeInstructions & browser
        const patched = await call('PATCH', `/v1/scenarios/${firstBulk!.id}`, {
          judgeInstructions: 'Updated judge rubric.',
          browser: true,
        });
        expect(patched.statusCode, patched.body).toBe(200);
        expect(patched.json<CustomerScenario>()).toMatchObject({
          id: firstBulk!.id,
          judgeInstructions: 'Updated judge rubric.',
          browser: true,
        });

        // 5. Matrix launch with agentModelIds override (includes `sol`, NOT linked to firstBulk/secondBulk!)
        const matrixLaunch = await call(
          'POST',
          '/v1/executions',
          {
            scenarioIds: [firstBulk!.id, secondBulk!.id],
            agentModelIds: [sonnet.id, sol.id],
          },
          { 'idempotency-key': 'matrix-batch-1' },
        );
        expect(matrixLaunch.statusCode, matrixLaunch.body).toBe(201);
        const launched = matrixLaunch.json<CustomerExecutionLaunchResponse>();
        expect(launched.batchId).toBeTruthy();
        expect(launched.executions).toHaveLength(4);
        expect(launched.skipped).toEqual([]);

        // Filter GET /v1/executions?batchId=... returns exactly the 4 matrix executions
        // and surface filtering isolates the 2 API runs vs 2 CLI runs.
        const batchList = await call(
          'GET',
          `/v1/executions?batchId=${encodeURIComponent(launched.batchId!)}`,
        );
        expect(batchList.statusCode, batchList.body).toBe(200);
        const listedBatch = batchList.json<CustomerExecutionListResponse>();
        expect(listedBatch.items).toHaveLength(4);
        expect(
          listedBatch.items.every((item) => item.batchId === launched.batchId),
        ).toBe(true);
        const apiBatchList = await call(
          'GET',
          `/v1/executions?batchId=${encodeURIComponent(launched.batchId!)}&surface=api`,
        );
        expect(apiBatchList.statusCode, apiBatchList.body).toBe(200);
        expect(
          apiBatchList.json<CustomerExecutionListResponse>().items,
        ).toHaveLength(2);

        // Cross-tenant isolation: another workspace's API key sees zero runs from our batch.
        const otherBatchList = await call(
          'GET',
          `/v1/executions?batchId=${encodeURIComponent(launched.batchId!)}`,
          undefined,
          {},
          otherKey.secret,
        );
        expect(otherBatchList.statusCode, otherBatchList.body).toBe(200);
        expect(
          otherBatchList.json<CustomerExecutionListResponse>().items,
        ).toEqual([]);

        // 6. Unified custom test credentials are Admin-only (not exposed on Customer API)
        expect((await call('GET', '/v1/surface-credentials')).statusCode).toBe(
          404,
        );
        expect((await call('GET', '/v1/provider-credentials')).statusCode).toBe(
          404,
        );

        const credCreate = await f.app.inject({
          method: 'POST',
          url: `/v1/workspaces/${f.ours.workspaceId}/test-credentials/custom`,
          headers: bearer('ours-session'),
          payload: {
            name: 'Mailer sandbox key',
            envVar: 'MAILER_TEST_KEY',
            targetHosts: ['https://api.mailer.test/v1'],
            secret: 're_test_1234567890abcdef',
          },
        });
        expect(credCreate.statusCode, credCreate.body).toBe(201);
        const cred = credCreate.json<ManualTestCredential>();
        expect(cred.targetHosts).toEqual(['api.mailer.test']);
        expect(credCreate.body).not.toContain('re_test_1234567890abcdef');

        const credList = await f.app.inject({
          method: 'GET',
          url: `/v1/workspaces/${f.ours.workspaceId}/test-credentials/custom`,
          headers: bearer('ours-session'),
        });
        expect(credList.statusCode, credList.body).toBe(200);
        expect(
          credList
            .json<ManualTestCredentialListResponse>()
            .items.map((item) => item.id),
        ).toEqual([cred.id]);

        // Reserved runtime envVar names are rejected (cannot override gateway/proxy vars)
        const reservedEnv = await f.app.inject({
          method: 'POST',
          url: `/v1/workspaces/${f.ours.workspaceId}/test-credentials/custom`,
          headers: bearer('ours-session'),
          payload: {
            name: 'Bad Env',
            envVar: 'OPENAI_BASE_URL',
            targetHosts: ['api.example.com'],
            secret: 'sk_test_bad',
          },
        });
        expect(reservedEnv.statusCode).toBe(400);

        const credDelete = await f.app.inject({
          method: 'DELETE',
          url: `/v1/workspaces/${f.ours.workspaceId}/test-credentials/custom/${cred.id}`,
          headers: bearer('ours-session'),
        });
        expect(credDelete.statusCode, credDelete.body).toBe(200);

        // 7. Simplified Organization BYOK provider credentials (org-admin only, 3 fields)
        // SSRF baseUrls (HTTP / metadata IPs) and Cursor custom baseUrls are rejected.
        const ssrfByok = await f.app.inject({
          method: 'PUT',
          url: `/v1/organizations/${f.ours.orgId}/provider-credentials/openai`,
          headers: bearer('ours-session'),
          payload: {
            baseUrl: 'http://169.254.169.254/latest/meta-data/',
            apiKey: 'sk-byok-bad',
          },
        });
        expect(ssrfByok.statusCode).toBe(400);

        const cursorBaseUrl = await f.app.inject({
          method: 'PUT',
          url: `/v1/organizations/${f.ours.orgId}/provider-credentials/cursor`,
          headers: bearer('ours-session'),
          payload: {
            baseUrl: 'https://proxy.example.com/v1',
            apiKey: 'cur-byok-bad',
          },
        });
        expect(cursorBaseUrl.statusCode).toBe(400);

        const byokPut = await f.app.inject({
          method: 'PUT',
          url: `/v1/organizations/${f.ours.orgId}/provider-credentials/openai`,
          headers: bearer('ours-session'),
          payload: {
            apiKey: 'sk-byok-secret-example-value',
          },
        });
        expect(byokPut.statusCode, byokPut.body).toBe(200);
        const byok = byokPut.json<OrganizationProviderCredential>();
        expect(byok.provider).toBe('openai');
        expect(byok.baseUrl).toBeNull();
        expect(byokPut.body).not.toContain('sk-byok-secret-example-value');

        const byokList = await f.app.inject({
          method: 'GET',
          url: `/v1/organizations/${f.ours.orgId}/provider-credentials`,
          headers: bearer('ours-session'),
        });
        expect(
          byokList
            .json<OrganizationProviderCredentialListResponse>()
            .items.map((item) => item.provider),
        ).toEqual(['openai']);

        const byokDelete = await f.app.inject({
          method: 'DELETE',
          url: `/v1/organizations/${f.ours.orgId}/provider-credentials/openai`,
          headers: bearer('ours-session'),
        });
        expect(byokDelete.statusCode, byokDelete.body).toBe(200);

        // 8. Soft-delete single scenario (DELETE) and bulk archive (POST /v1/scenarios/archive)
        const delSingle = await call('DELETE', `/v1/scenarios/${quick.id}`);
        expect(delSingle.statusCode, delSingle.body).toBe(200);

        const archiveRes = await call('POST', '/v1/scenarios/archive', {
          scenarioIds: [firstBulk!.id, secondBulk!.id],
        });
        expect(archiveRes.statusCode, archiveRes.body).toBe(200);
        expect(archiveRes.json()).toEqual({
          archivedScenarioIds: expect.arrayContaining([
            firstBulk!.id,
            secondBulk!.id,
          ]) as string[],
        });

        // Archived scenarios disappear from GET /v1/scenarios/:id
        expect(
          (await call('GET', `/v1/scenarios/${firstBulk!.id}`)).statusCode,
        ).toBe(404);
      } finally {
        await f.app.close();
      }
    });
  }, 120_000);
});
