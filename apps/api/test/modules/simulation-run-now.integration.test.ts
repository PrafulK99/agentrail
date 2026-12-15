import type {
  Scenario,
  WorkflowDetail,
  SimulationBulkRunResponse,
} from '@agentrail/contracts';
import type {
  DatabaseExecutor,
  DatabaseRuntime,
  WorkflowVersionStatus,
} from '@agentrail/db';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import type { CurrentFact } from '../../src/modules/brand-vaults/research/candidate.js';
import type { SnapshotEntity } from '../../src/modules/brand-vaults/snapshot.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import { encryptToken } from '../../src/modules/integrations/token-cipher.js';
import {
  insertCredential,
  takeCredentialId,
} from '../../src/modules/simulation-credentials/repository.js';
import { unlimitedExecutionQuota } from '../../src/modules/simulations/execution-quota.js';
import { organizationLimitQuota } from '../support/quota.js';
import { createSimulationExecutionService } from '../../src/modules/simulations/execution-service.js';
import { createSimulationRunNowService } from '../../src/modules/simulations/run-now-service.js';
import { findDuePairs } from '../../src/modules/simulations/prompt-schedule-repository.js';
import {
  listJobScenarios,
  listJobVersionsInUse,
} from '../../src/modules/journey-alerts/replay-repository.js';
import { simulationRunNowRoutes } from '../../src/modules/simulations/run-now-routes.js';
import {
  createScenarioManagementService,
  scenarioModule,
} from '../../src/modules/scenarios/index.js';
import { createWorkflowManagementService } from '../../src/modules/workflows/management-service.js';
import { workflowRoutes } from '../../src/modules/workflows/routes.js';
import { accessContextService } from '../../src/access/access-context-service.js';
import { authenticationPlugin } from '../../src/plugins/authentication.js';
import { databasePlugin } from '../../src/plugins/database.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import {
  insertActiveOrganizationGraph,
  membershipBuilder,
  userBuilder,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import {
  MAILER,
  MAILER_FACT,
  mailerFacts,
  mailerSnapshot,
  vaultFact,
  vaultFactId,
} from '../support/brand-vault-snapshots.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { SEND_EMAIL_CONTENT } from '../support/judged-runs.js';
import {
  endedRunFingerprints,
  markStarterBuilt,
  seededStarter,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from '../support/simulation-builders.js';
import { memberContextFor } from '../support/simulation-judging-builders.js';
import {
  reconcileRunLedger,
  recordRunsLaunched,
} from '../../src/modules/simulations/run-ledger.js';

/**
 * Running one scenario now over a
 * real database: Mailer's "Send an email" scenario, narrowed to Claude Code
 * and Codex, in a workspace whose samples are 2.
 */

const NOW = new Date('2026-11-15T10:00:00.000Z');
/** The key the claim decrypts test credentials with. */
const TEST_CREDENTIAL_KEY = Buffer.alloc(32, 7);

/**
 * Mailer's scenario. `status` is its workflow version's ("Send an email");
 * with `'none'` the scenario has no workflow, as a topic's or a
 * head-to-head's has, and starts from the seeded starter. `vault` is the
 * vault version's facts and any entities beyond Mailer's own.
 */
async function mailerScenario(
  executor: DatabaseExecutor,
  status: WorkflowVersionStatus | 'none',
  agentModelIds: readonly string[],
  vault: {
    readonly role?: 'admin' | 'member';
    readonly facts?: readonly CurrentFact[];
    readonly entities?: readonly SnapshotEntity[];
  } = {},
) {
  const graph = await insertActiveOrganizationGraph(executor, {
    userExternalAuthId: 'external-user',
    ...(vault.role === undefined ? {} : { role: vault.role }),
  });
  const scope = {
    org_id: graph.organization.id,
    workspace_id: graph.workspace.id,
  };
  await executor
    .insertInto('simulation_settings')
    .values({ ...scope, samples: 2, cadence: 'daily' })
    .execute();
  const version = await executor
    .insertInto('brand_vault_versions')
    .values(scope)
    .returning('id')
    .executeTakeFirstOrThrow();
  let workflowId: string | null = null;
  if (status === 'none') {
    await markStarterBuilt(executor, {
      id: (await seededStarter(executor)).id,
    });
  } else {
    const workflow = await executor
      .insertInto('workflows')
      .values({ ...scope, product_key: 'mailer', title: 'Send an email' })
      .returning('id')
      .executeTakeFirstOrThrow();
    workflowId = workflow.id;
    await executor
      .insertInto('workflow_versions')
      .values({
        ...scope,
        workflow_id: workflow.id,
        version: 1,
        content: JSON.stringify(SEND_EMAIL_CONTENT),
        brand_vault_version_id: version.id,
        product_start: 'none',
        status,
      })
      .execute();
  }
  const topic = await executor
    .insertInto('topics')
    .values({
      ...scope,
      name: 'Transactional email',
      created_by: graph.user.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const scenario = await seedMailerScenario(
    executor,
    {
      ...scope,
      topic_id: topic.id,
      workflow_id: workflowId,
    },
    agentModelIds,
  );
  const snapshots: SnapshotReader = {
    currentVersionId: () => Promise.resolve(version.id),
    readVaultSnapshot: (_scope, versionId) =>
      Promise.resolve(
        mailerSnapshot(
          vault.facts ?? mailerFacts(),
          vault.entities ?? [],
          versionId,
        ),
      ),
  };
  return {
    graph,
    scope,
    workflowId,
    topicId: topic.id,
    scenarioId: scenario.id,
    snapshots,
  };
}

async function seedMailerScenario(
  executor: DatabaseExecutor,
  input: {
    org_id: string;
    workspace_id: string;
    topic_id: string;
    workflow_id: string | null;
    held_out?: boolean;
  },
  agentModelIds: readonly string[],
) {
  const scope = { org_id: input.org_id, workspace_id: input.workspace_id };
  const scenario = await executor
    .insertInto('scenarios')
    .values({
      ...input,
      product_key: 'mailer',
      kind: 'not_named',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await executor
    .insertInto('scenario_versions')
    .values({
      ...scope,
      scenario_id: scenario.id,
      version: 1,
      ask_text: 'Send a welcome email to new sign-ups from my Next.js app.',
    })
    .execute();
  if (agentModelIds.length > 0)
    await executor
      .insertInto('scenario_agent_models')
      .values(
        agentModelIds.map((agent_model_id) => ({
          ...scope,
          scenario_id: scenario.id,
          agent_model_id,
        })),
      )
      .execute();
  return scenario;
}

async function agentModels(executor: DatabaseExecutor) {
  const claude = await simulationAgentBuilder({ name: 'claude-code' }).insert(
    executor,
  );
  const codex = await simulationAgentBuilder({ name: 'codex' }).insert(
    executor,
  );
  const sonnet = await simulationAgentModelBuilder({
    agentId: claude.id,
    model: 'claude-sonnet-5-5',
  }).insert(executor);
  const sol = await simulationAgentModelBuilder({
    agentId: codex.id,
    model: 'gpt-6.1-sol',
  }).insert(executor);
  const haiku = await simulationAgentModelBuilder({
    agentId: claude.id,
    model: 'claude-haiku-5-5',
  }).insert(executor);
  return { sonnet, sol, haiku };
}

describe('running a scenario now', () => {
  // Fails if someone removes quota admission from preview or launch, or
  // sends a generic conflict instead of the quota refusal over HTTP.
  it("refuses preview and Run now at the organization's ten counted executions in the UTC month", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'ready', [sonnet.id]);

      const context = memberContextFor(mailer.graph);
      const workspaceId = mailer.graph.workspace.id;
      const input = {
        scenarioId: mailer.scenarioId,
        agentModelId: sonnet.id,
        mcpSetting: 'found',
      } as const;
      const runNow = createSimulationRunNowService({
        database: db,
        quota: organizationLimitQuota((id) =>
          id === mailer.graph.organization.id ? 10 : null,
        ),
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });
      const first = await runNow.launch(context, workspaceId, input);
      if (first.kind !== 'launched') throw new Error('Expected a seeded run.');
      const row = await db
        .selectFrom('simulation_runs')
        .selectAll()
        .where('workspace_id', '=', workspaceId)
        .executeTakeFirstOrThrow();
      const { id: originalRunId, ...seed } = row;
      const start = new Date('2026-11-01T00:00:00.000Z');
      const copies = await db
        .insertInto('simulation_runs')
        .values(
          Array.from({ length: 9 }, () => ({ ...seed, created_at: start })),
        )
        .returning('id')
        .execute();
      // Counted as a launch counts them: by their ledger rows.
      await recordRunsLaunched(db, {
        orgId: seed.org_id,
        runIds: copies.map(({ id }) => id),
      });
      expect(originalRunId).toBe(first.value.runs[0]?.id);

      const app = Fastify();
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      await app.register(requestContextPlugin);
      await app.register(errorHandlerPlugin, {
        telemetry: {
          captureException: () => undefined,
          startCheckIn: () => 'check-in',
          checkIn: () => undefined,
          flush: () => Promise.resolve(true),
        },
      });
      app.decorateRequest('organizationContext', null);
      app.decorate('requireOrganizationMember', (request) => {
        request.organizationContext = context;
        return Promise.resolve();
      });
      await app.register(simulationRunNowRoutes, { runNow });
      try {
        const response = await app.inject({
          method: 'POST',
          url: `/v1/workspaces/${workspaceId}/scenarios/${mailer.scenarioId}/runs`,
          payload: { agentModelId: sonnet.id },
        });
        expect(response.statusCode, response.body).toBe(403);
        expect(response.json()).toMatchObject({
          code: 'EXECUTION_QUOTA_EXCEEDED',
        });
        expect(await runNow.preview(context, workspaceId, input)).toEqual({
          kind: 'quota_exceeded',
          used: 10,
          limit: 10,
          resetsAt: '2026-12-01T00:00:00.000Z',
          bookingUrl: null,
        });
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone includes a test, gate, baseline, journey replay, or
  // infrastructure failure, drops finished runs, or shifts either UTC bound.
  it('counts only ordinary scenario runs inside the UTC month', async () => {
    await withApiDatabaseTestFixture(async ({ runtime: { db } }) => {
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'ready', [sonnet.id]);
      const orgId = mailer.graph.organization.id;
      const workspaceId = mailer.graph.workspace.id;
      const scope = { org_id: orgId, workspace_id: workspaceId };
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });
      const launch = await runNow.launch(
        memberContextFor(mailer.graph),
        workspaceId,
        {
          scenarioId: mailer.scenarioId,
          agentModelId: sonnet.id,
          mcpSetting: 'found',
        },
      );
      if (launch.kind !== 'launched') throw new Error('Expected a seeded run.');
      const { id: seededRunId, ...seed } = await db
        .selectFrom('simulation_runs')
        .selectAll()
        .where('org_id', '=', orgId)
        .where('workspace_id', '=', workspaceId)
        .executeTakeFirstOrThrow();
      const workflow = await db
        .selectFrom('workflows')
        .select('id')
        .where('org_id', '=', orgId)
        .where('workspace_id', '=', workspaceId)
        .executeTakeFirstOrThrow();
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
      const replay = await db
        .insertInto('simulation_runs')
        .values(seed)
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('journey_alert_stops')
        .values({
          ...scope,
          kind: 'job',
          workflow_id: workflow.id,
          stop_key: 'send-email',
          first_journey_id: 'mailer-journey',
          first_seen_at: NOW,
          replay_state: 'running',
          replay_run_ids: [replay.id],
        })
        .execute();

      const finished = {
        ...seed,
        ...endedRunFingerprints,
        state: 'ended',
        ended_at: NOW,
      } as const;
      const others = await db
        .insertInto('simulation_runs')
        .values([
          { ...seed, test_id: test.id, test_side: 'a' },
          {
            ...seed,
            run_kind: 'gate',
            gate_run: 'known_good',
            scenario_kind: null,
            scenario_version_id: null,
          },
          {
            ...seed,
            run_kind: 'baseline',
            brand_vault_version_id: null,
            workflow_version_id: null,
            scenario_kind: null,
            scenario_version_id: null,
            product_key: null,
          },
          {
            ...finished,
            ending: 'finished',
            ending_cause: 'Agent completed the scenario',
          },
          {
            ...finished,
            ending: 'could_not_start',
            ending_cause: 'Starter unavailable',
          },
          {
            ...finished,
            ending: 'interrupted',
            ending_cause: 'Runner stopped',
          },
          { ...seed, created_at: new Date('2026-10-31T23:59:59.999Z') },
          { ...seed, created_at: new Date('2026-12-01T00:00:00.000Z') },
        ])
        .returning('id')
        .execute();
      // Every launch path but a journey alert's replay writes the launch row;
      // the ledger writers decide which runs count and in which month.
      const runIds = others.map(({ id }) => id);
      await recordRunsLaunched(db, { orgId, runIds });
      await reconcileRunLedger(db, { orgId, runIds });
      expect(await unlimitedExecutionQuota.read(db, orgId, NOW)).toEqual({
        tier: 'free',
        used: 2,
        limit: null,
        remaining: null,
        resetsAt: '2026-12-01T00:00:00.000Z',
        bookingUrl: null,
        isCapped: false,
      });
      expect(seededRunId).toBe(launch.value.runs[0]?.id);
    });
  });

  // Fails if someone brings back the samples loop, launches on an agent model
  // the scenario does not run on, or attributes the run to the system; or
  // puts the ready-only join back: the workflow's only version is still
  // gating, which is its version in use (workflows LLD D11).
  it('starts exactly one run on the agent model named, attributed to the person', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet, sol, haiku } = await agentModels(db);
      const mailer = await mailerScenario(db, 'gating', [sonnet.id, sol.id]);
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });
      const context = memberContextFor(mailer.graph);
      const workspaceId = mailer.graph.workspace.id;

      // A retired/deleted agent model is refused and nothing is written.
      await db
        .updateTable('simulation_agent_models')
        .set({ deleted_at: NOW })
        .where('id', '=', haiku.id)
        .execute();
      expect(
        await runNow.launch(context, workspaceId, {
          scenarioId: mailer.scenarioId,
          agentModelId: haiku.id,
          mcpSetting: 'found',
        }),
      ).toEqual({ kind: 'agent_model_not_offered', agentModelId: haiku.id });

      const outcome = await runNow.launch(context, workspaceId, {
        scenarioId: mailer.scenarioId,
        agentModelId: sol.id,
        mcpSetting: 'found',
      });
      expect(outcome.kind).toBe('launched');

      const runs = await db
        .selectFrom('simulation_runs')
        .select(['agent_model_id', 'run_kind'])
        .where('workspace_id', '=', workspaceId)
        .execute();
      expect(runs).toEqual([{ agent_model_id: sol.id, run_kind: 'scenario' }]);
      const audits = await db
        .selectFrom('audit_events')
        .select('authority_user_id')
        .where('org_id', '=', mailer.graph.organization.id)
        .where('action', '=', 'simulation.run_launched')
        .execute();
      expect(audits).toEqual([{ authority_user_id: mailer.graph.user.id }]);
    });
  }, 120_000);

  // Fails if someone lets a scenario run whose workflow has no version in
  // use (every version superseded). A version still gating is in use and
  // runs (workflows LLD D11).
  it('refuses a scenario whose workflow has no version in use, and writes nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'superseded', [sonnet.id]);
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });

      expect(
        await runNow.launch(
          memberContextFor(mailer.graph),
          mailer.graph.workspace.id,
          {
            scenarioId: mailer.scenarioId,
            agentModelId: sonnet.id,
            mcpSetting: 'found',
          },
        ),
      ).toEqual({ kind: 'not_ready' });
      expect(
        await db.selectFrom('simulation_runs').select('id').execute(),
      ).toEqual([]);
    });
  }, 120_000);
});

/** Claims the one queued run, with the vault the scenario's run stamped. */
async function claimOne(
  database: DatabaseRuntime['db'],
  snapshots: SnapshotReader,
) {
  const reported: Error[] = [];
  const service = createSimulationExecutionService({
    judging: { request: () => Promise.resolve() },
    snapshots,
    testCredentialKey: TEST_CREDENTIAL_KEY,
    reportFailure: (error) => reported.push(error),
    database,
    leaseSeconds: 60,
    maxAttempts: 3,
    runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
    gatewayBaseUrl: 'http://gateway.test:3002',
    now: () => NOW,
  });
  const assignments = await service.claim({
    runnerId: 'runner-a/boot-1',
    capacity: 1,
  });
  return { assignments, reported };
}

/**
 * Mailer's facts with its MCP server's sign-in, without some of them, or with
 * more. `keyed` adds the variable Mailer's key goes in, linked to its API
 * (synthetic: Mailer's docs name `MAILER_API_KEY`, but no captured first fill
 * holds the fact), and the scheme the MCP server's `Authorization` header
 * takes.
 */
function mailerMcp(input: {
  readonly signIn?: { method: 'oauth' | 'header'; name?: string };
  readonly keyed?: { readonly mcpScheme: string };
  readonly without?: (fact: CurrentFact) => boolean;
  readonly more?: readonly CurrentFact[];
}): CurrentFact[] {
  return [
    ...mailerFacts().filter((fact) => !input.without?.(fact)),
    ...(input.signIn
      ? [vaultFact(vaultFactId(0x40), MAILER.mcp, 'sign_in', input.signIn)]
      : []),
    ...(input.keyed
      ? [
          vaultFact(
            vaultFactId(0x41),
            MAILER.sdk,
            'key_variable',
            { name: 'MAILER_API_KEY' },
            MAILER.api,
          ),
          vaultFact(vaultFactId(0x42), MAILER.mcp, 'auth_scheme', {
            scheme: input.keyed.mcpScheme,
          }),
        ]
      : []),
    ...(input.more ?? []),
  ];
}

/** A second remote MCP server of Mailer's (synthetic), named as `name`. */
const MAILER_SSE = {
  kind: 'mcp_server',
  key: 'https://mcp.mailer.test/sse',
} as const;
function secondServer(
  name: string,
  url: string = MAILER_SSE.key,
): {
  facts: CurrentFact[];
  entities: SnapshotEntity[];
} {
  return {
    facts: mailerMcp({
      more: [
        vaultFact(
          vaultFactId(0x50),
          MAILER_SSE,
          'belongs_to',
          {},
          MAILER.product,
        ),
        vaultFact(vaultFactId(0x51), MAILER_SSE, 'transport', {
          kind: 'remote',
          transport: 'sse',
          url,
        }),
        vaultFact(vaultFactId(0x52), MAILER_SSE, 'server_name', { name }),
      ],
    }),
    entities: [{ id: '0194a1d8-2b3c-7d4e-8f50-000000000200', ...MAILER_SSE }],
  };
}

/** A live test key on Mailer's API surface, stored as Setup stores one. */
async function storeMailerKey(
  executor: DatabaseExecutor,
  graph: Awaited<ReturnType<typeof mailerScenario>>['graph'],
  key: string,
) {
  const scope = {
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
  };
  const surface = await executor
    .insertInto('brand_entities')
    .values({
      org_id: scope.orgId,
      workspace_id: scope.workspaceId,
      kind: 'api',
      key: MAILER.api.key,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const id = await takeCredentialId(executor);
  await insertCredential(executor, {
    ...scope,
    id,
    surfaceEntityId: surface.id,
    values: {
      kind: 'api_key',
      secret: encryptToken(key, TEST_CREDENTIAL_KEY, id),
      login: null,
      signInUrl: null,
    },
    maker: { createdBy: graph.user.id },
    now: NOW,
  });
}

describe("running a scenario now with its product's MCP servers preinstalled", () => {
  // Fails if someone makes the claim take a run's product from its workflow
  // version again: a scenario with no workflow (every test product's) would
  // be launched preinstalled and claimed with no MCP server at all.
  it("gives a scenario with no workflow its product's public MCP server", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'none', [sonnet.id]);
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });

      const outcome = await runNow.launch(
        memberContextFor(mailer.graph),
        mailer.graph.workspace.id,
        {
          scenarioId: mailer.scenarioId,
          agentModelId: sonnet.id,
          mcpSetting: 'preinstalled',
        },
      );
      expect(outcome.kind).toBe('launched');
      expect(
        await db
          .selectFrom('simulation_runs')
          .select(['workflow_version_id', 'mcp_setting', 'key_placement'])
          .execute(),
      ).toEqual([
        {
          workflow_version_id: null,
          mcp_setting: 'preinstalled',
          key_placement: null,
        },
      ]);

      const { assignments, reported } = await claimOne(db, mailer.snapshots);
      expect(reported).toEqual([]);
      expect(assignments).toHaveLength(1);
      // Mailer's remote server at mcp.mailer.test, which signs in with nothing.
      expect(assignments[0]?.mcpConfig).toEqual({
        mcpServers: {
          mailer: { type: 'http', url: 'https://mcp.mailer.test/mcp' },
        },
      });
    });
  }, 120_000);

  // Fails if someone has the launch check as if no key were given (every
  // keyed scenario whose server signs in with a header would be refused), or
  // gives the MCP server the real key where the proxy swaps a placeholder.
  it("gives a keyed scenario's MCP server the run's placeholder, never its key", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'ready', [sonnet.id], {
        facts: mailerMcp({
          signIn: { method: 'header', name: 'Authorization' },
          keyed: { mcpScheme: 'Bearer' },
        }),
      });
      // Synthetic: a test key in the shape Mailer issues.
      const key = 're_test_9Hq2LmVwXc4RtYb8NpKs3Df';
      await storeMailerKey(db, mailer.graph, key);
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });

      const outcome = await runNow.launch(
        memberContextFor(mailer.graph),
        mailer.graph.workspace.id,
        {
          scenarioId: mailer.scenarioId,
          agentModelId: sonnet.id,
          mcpSetting: 'preinstalled',
        },
      );
      expect(outcome.kind).toBe('launched');

      const { assignments, reported } = await claimOne(db, mailer.snapshots);
      expect(reported).toEqual([]);
      const [assignment] = assignments;
      const swap = assignment?.proxy.keySwap;
      expect(swap?.value).toBe(key);
      // The proxy swaps the key in on the MCP server's host too.
      expect(swap?.hosts).toContain('mcp.mailer.test');
      expect(assignment?.mcpConfig).toEqual({
        mcpServers: {
          mailer: {
            type: 'http',
            url: 'https://mcp.mailer.test/mcp',
            headers: { Authorization: `Bearer ${String(swap?.placeholder)}` },
          },
        },
      });
      expect(JSON.stringify(assignment?.mcpConfig)).not.toContain(key);
    });
  }, 120_000);

  // Fails if someone drops the launch's check, so a run whose MCP servers
  // cannot be built is written and then fails at every claim instead; the
  // unknown scheme's row fails too if the launch lets `authHeader` throw.
  it.each([
    {
      case: 'the product has no MCP server',
      status: 'none',
      facts: mailerMcp({
        without: (fact) =>
          fact.entity.key === MAILER.mcp.key || fact.id === MAILER_FACT.sendMcp,
      }),
      problem: { kind: 'no_server' },
    },
    {
      case: 'its MCP server signs in by OAuth',
      status: 'none',
      facts: mailerMcp({ signIn: { method: 'oauth' } }),
      problem: {
        kind: 'oauth',
        server: MAILER.mcp.key,
        name: 'mailer',
      },
    },
    {
      case: 'its MCP server has no transport',
      status: 'none',
      facts: mailerMcp({
        without: (fact) => fact.id === MAILER_FACT.mcpTransport,
      }),
      problem: {
        kind: 'no_transport',
        server: MAILER.mcp.key,
        name: 'mailer',
      },
    },
    {
      case: 'its MCP server takes a header key, and the run is given none',
      status: 'none',
      facts: mailerMcp({
        signIn: { method: 'header', name: 'Authorization' },
      }),
      problem: { kind: 'no_key', server: MAILER.mcp.key, name: 'mailer' },
    },
    {
      case: 'its MCP server takes the key in an auth scheme with no rule',
      status: 'ready',
      holdsKey: true,
      facts: mailerMcp({
        signIn: { method: 'header', name: 'Authorization' },
        keyed: { mcpScheme: 'Digest' },
      }),
      problem: {
        kind: 'unknown_scheme',
        server: MAILER.mcp.key,
        name: 'mailer',
      },
    },
    {
      case: 'its MCP server has an address that is not a URL',
      status: 'none',
      facts: mailerMcp({
        without: (fact) => fact.id === MAILER_FACT.mcpTransport,
        more: [
          vaultFact(vaultFactId(0x43), MAILER.mcp, 'transport', {
            kind: 'remote',
            transport: 'streamable-http',
            url: 'mcp.mailer.test/mcp',
          }),
        ],
      }),
      problem: { kind: 'unusable', server: MAILER.mcp.key, name: 'mailer' },
    },
    {
      case: 'its MCP server has an empty server name',
      status: 'none',
      facts: mailerMcp({
        without: (fact) => fact.id === MAILER_FACT.mcpServerName,
        more: [
          vaultFact(vaultFactId(0x44), MAILER.mcp, 'server_name', {
            name: '',
          }),
        ],
      }),
      problem: { kind: 'unnamed', server: MAILER.mcp.key },
    },
    {
      // Two servers: the same name on another host. Mailer's own /sse beside
      // its /mcp is one server, taken over streamable HTTP.
      case: 'two of its MCP servers have the same name',
      status: 'none',
      ...secondServer('mailer', 'https://mcp.mailer.example/sse'),
      problem: { kind: 'same_name', name: 'mailer' },
    },
  ] as const)(
    'refuses, and writes nothing, when $case',
    async ({ status, problem, ...vault }) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const db = runtime.db;
        const { sonnet } = await agentModels(db);
        const mailer = await mailerScenario(db, status, [sonnet.id], vault);
        // A run is given the key only when the workspace holds one.
        if ('holdsKey' in vault)
          await storeMailerKey(
            db,
            mailer.graph,
            're_test_9Hq2LmVwXc4RtYb8NpKs3Df',
          );
        const runNow = createSimulationRunNowService({
          database: db,
          quota: unlimitedExecutionQuota,
          snapshots: mailer.snapshots,
          timeBudgetSeconds: 1800,
          now: () => NOW,
        });
        const input = {
          scenarioId: mailer.scenarioId,
          agentModelId: sonnet.id,
          mcpSetting: 'preinstalled',
        } as const;
        const context = memberContextFor(mailer.graph);
        const refusal = { kind: 'mcp_not_preinstallable', problem };

        // The card a person approves is refused too, before it is shown.
        expect(
          await runNow.preview(context, mailer.graph.workspace.id, input),
        ).toEqual(refusal);
        expect(
          await runNow.launch(context, mailer.graph.workspace.id, input),
        ).toEqual(refusal);
        expect(
          await db.selectFrom('simulation_runs').select('id').execute(),
        ).toEqual([]);
        // The same scenario still runs with the server left to be found.
        expect(
          (
            await runNow.launch(context, mailer.graph.workspace.id, {
              ...input,
              mcpSetting: 'found',
            })
          ).kind,
        ).toBe('launched');
      });
    },
    120_000,
  );
});

/** Mailer's dashboard as a web app surface (synthetic: no capture holds it). */
const MAILER_APP = {
  kind: 'web_app',
  key: 'https://mailer.test/emails',
} as const;

describe('the network record of a run with no workflow', () => {
  // Fails if someone hands a run with no workflow no product hosts again: its
  // record would keep no MCP body, so its exchanges read as `mcp.request`
  // with no tool or JSON-RPC id, and run truth could claim none of its MCP
  // calls. The proxy keeps an exchange whole on these hosts
  // (exchange-record.test.ts), the reader takes the call's kind, tool and id
  // from a kept body (journey-run-truth-record.test.ts), and the matcher
  // claims on them (journey-run-truth-match.test.ts): this is the link those
  // tests leave out.
  it("keeps headers and bodies on its product's API, web app and MCP hosts, and nowhere else", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'none', [sonnet.id], {
        facts: mailerMcp({
          more: [
            vaultFact(
              vaultFactId(0x60),
              MAILER_APP,
              'belongs_to',
              {},
              MAILER.product,
            ),
            vaultFact(vaultFactId(0x61), MAILER_APP, 'host', {
              host: 'mailer.test',
            }),
          ],
        }),
        entities: [
          { id: '0194a1d8-2b3c-7d4e-8f50-000000000201', ...MAILER_APP },
        ],
      });
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });

      const outcome = await runNow.launch(
        memberContextFor(mailer.graph),
        mailer.graph.workspace.id,
        {
          scenarioId: mailer.scenarioId,
          agentModelId: sonnet.id,
          mcpSetting: 'found',
        },
      );
      expect(outcome.kind).toBe('launched');

      const { assignments, reported } = await claimOne(db, mailer.snapshots);
      expect(reported).toEqual([]);
      const [assignment] = assignments;
      // Its SDK and CLI name no host, and its docs and website are not
      // among the product's surfaces.
      expect([...(assignment?.proxy.productHosts ?? [])].sort()).toEqual([
        'api.mailer.test',
        'mailer.test',
        'mcp.mailer.test',
      ]);
      // Found: the agent is handed no server.
      expect(assignment?.mcpConfig).toBeUndefined();
    });
  }, 120_000);

  // Fails if someone makes a product the vault no longer holds fail the
  // build: the schedule still launches such a scenario, which has no workflow
  // to need its product (prompt-schedule-service.ts), and each of its runs
  // would be requeued until its attempts ran out instead of running.
  it('still runs when its vault version no longer holds its product, with no product hosts', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const { sonnet } = await agentModels(db);
      const mailer = await mailerScenario(db, 'none', [sonnet.id]);
      // An Admin moved the scenario to a product the vault does not hold.
      await db
        .updateTable('scenarios')
        .set({ product_key: 'mailer-broadcasts' })
        .where('id', '=', mailer.scenarioId)
        .execute();
      const runNow = createSimulationRunNowService({
        database: db,
        quota: unlimitedExecutionQuota,
        snapshots: mailer.snapshots,
        timeBudgetSeconds: 1800,
        now: () => NOW,
      });
      expect(
        (
          await runNow.launch(
            memberContextFor(mailer.graph),
            mailer.graph.workspace.id,
            {
              scenarioId: mailer.scenarioId,
              agentModelId: sonnet.id,
              mcpSetting: 'found',
            },
          )
        ).kind,
      ).toBe('launched');

      const { assignments, reported } = await claimOne(db, mailer.snapshots);
      expect(reported).toEqual([]);
      expect(assignments.map(({ proxy }) => proxy.productHosts)).toEqual([[]]);
    });
  }, 120_000);
});

async function bulkFixture(
  runtime: DatabaseRuntime,
  options: {
    snapshotsReady?: () => Promise<void>;
    omitSnapshots?: boolean;
    allowance?: () => number;
  } = {},
) {
  const db = runtime.db;
  const { sonnet, sol, haiku } = await agentModels(db);
  const mailer = await mailerScenario(db, 'ready', [sonnet.id, sol.id], {
    role: 'member',
  });
  const { scope, topicId, workflowId, graph } = mailer;
  if (workflowId === null) throw new Error('Expected a workflow');
  const { principal } = memberContextFor(graph);
  if (principal.mode !== 'direct_user')
    throw new Error('Expected a direct user');
  const admin = await userBuilder().insert(db);
  await membershipBuilder({ orgId: scope.org_id, userId: admin.id }).insert(db);
  const standalone = await seedMailerScenario(
    db,
    {
      ...scope,
      topic_id: topicId,
      workflow_id: null,
    },
    [sonnet.id],
  );
  await markStarterBuilt(db, { id: (await seededStarter(db)).id });
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(databasePlugin, {
    database: { ...runtime, close: () => Promise.resolve() },
  });
  await app.register(requestContextPlugin);
  await app.register(errorHandlerPlugin, {
    telemetry: {
      captureException: () => undefined,
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
  });
  await app.register(authenticationPlugin, {
    verifier: {
      verifyAccessToken(token) {
        if (token !== 'bulk-admin') return Promise.resolve(principal);
        const externalAuthUserId = admin.external_auth_id;
        return Promise.resolve({
          ...principal,
          caller: { type: 'user', externalAuthUserId },
          authority: { externalAuthUserId },
        });
      },
    },
    accessContext: accessContextService,
  });
  let wakes = 0;
  await app.register(simulationRunNowRoutes, {
    runNow: createSimulationRunNowService({
      database: db,
      quota: organizationLimitQuota((id) =>
        id === scope.org_id ? (options.allowance?.() ?? null) : null,
      ),
      snapshots: options.omitSnapshots
        ? undefined
        : {
            ...mailer.snapshots,
            async readVaultSnapshot(scope, versionId) {
              await options.snapshotsReady?.();
              return mailer.snapshots.readVaultSnapshot(scope, versionId);
            },
          },
      timeBudgetSeconds: 1800,
      now: () => NOW,
      wakeRunner: () => {
        wakes += 1;
        return Promise.resolve();
      },
    }),
  });
  await app.register(scenarioModule, {
    scenarioService: createScenarioManagementService({
      database: db,
      snapshots: mailer.snapshots,
      askTurnedOn: { askTurnedOn: () => Promise.resolve() },
      now: () => NOW,
    }),
  });
  await app.register(workflowRoutes, {
    workflowService: createWorkflowManagementService({
      database: db,
      snapshots: mailer.snapshots,
      publisher: { publish: () => Promise.resolve() },
      now: () => NOW,
    }),
  });
  const url = `/v1/workspaces/${scope.workspace_id}`;
  const headers = { authorization: 'Bearer bulk-member' };
  const adminHeaders = { authorization: 'Bearer bulk-admin' };
  const start = (payload: object, key: string, workspaceUrl = url) =>
    app.inject({
      method: 'POST',
      url: `${workspaceUrl}/simulations/runs/bulk`,
      headers: { ...headers, 'idempotency-key': key },
      payload,
    });
  return {
    app,
    url,
    headers,
    adminHeaders,
    start,
    graph,
    scope,
    topicId,
    workflowId,
    scenarioId: mailer.scenarioId,
    standaloneId: standalone.id,
    sonnet,
    sol,
    haiku,
    wakes: () => wakes,
  };
}

describe('workflow and scenario bulk actions over HTTP', () => {
  // Fails if someone removes either pause predicate from the schedule or counts
  // a repeated pause as another mutation.
  it('pauses and resumes at both levels, recording only actual changes', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const f = await bulkFixture(runtime);
      const {
        app,
        url,
        headers,
        adminHeaders,
        workflowId,
        scenarioId,
        standaloneId,
      } = f;
      const scope = {
        orgId: f.scope.org_id,
        workspaceId: f.scope.workspace_id,
      };
      const due = async (id: string) =>
        findDuePairs(db, {
          now: NOW,
          limit: 20,
          scenario: { ...scope, id, agentModelIds: [f.sonnet.id, f.sol.id] },
        });
      const pauseWorkflow = (paused: boolean, auth = headers) =>
        app.inject({
          method: 'POST',
          url: `${url}/workflows/pause`,
          headers: auth,
          payload: { workflowIds: [workflowId], paused },
        });
      const pauseScenarios = (
        scenarioIds: string[],
        paused: boolean,
        auth = headers,
      ) =>
        app.inject({
          method: 'POST',
          url: `${url}/scenarios/pause`,
          headers: auth,
          payload: { scenarioIds, paused },
        });
      try {
        expect(await due(standaloneId)).toHaveLength(1);
        expect(await due(scenarioId)).toHaveLength(2);
        const paused = await pauseWorkflow(true);
        expect(paused.statusCode, paused.body).toBe(200);
        expect(paused.json()).toEqual({
          paused: true,
          updatedWorkflowIds: [workflowId],
          unchangedWorkflowIds: [],
        });
        expect((await pauseWorkflow(true, adminHeaders)).json()).toEqual({
          paused: true,
          updatedWorkflowIds: [],
          unchangedWorkflowIds: [workflowId],
        });
        expect(await due(scenarioId)).toEqual([]);
        expect(await due(standaloneId)).toHaveLength(1);
        expect(
          await listJobVersionsInUse(db, {
            ...scope,
            workflowIds: [workflowId],
          }),
        ).toEqual([]);
        const scenarios = await pauseScenarios(
          [scenarioId, standaloneId],
          true,
          adminHeaders,
        );
        expect(scenarios.statusCode, scenarios.body).toBe(200);
        expect(scenarios.json()).toEqual({
          paused: true,
          updatedScenarioIds: [scenarioId, standaloneId],
          unchangedScenarioIds: [],
        });
        const workflow = await app.inject({
          url: `${url}/workflows/${workflowId}`,
          headers,
        });
        expect(workflow.statusCode, workflow.body).toBe(200);
        expect(workflow.json<WorkflowDetail>()).toMatchObject({
          paused: true,
          scenarios: [{ id: scenarioId, paused: true }],
        });
        expect(workflow.body).not.toContain('pausedAt');
        const standalone = await app.inject({
          url: `${url}/scenarios/${standaloneId}`,
          headers,
        });
        expect(standalone.statusCode, standalone.body).toBe(200);
        expect(standalone.json<Scenario>()).toMatchObject({ paused: true });
        expect(standalone.body).not.toContain('paused_at');
        expect(await due(standaloneId)).toEqual([]);
        const resumed = await pauseWorkflow(false, adminHeaders);
        expect(resumed.statusCode, resumed.body).toBe(200);
        expect(await due(scenarioId)).toEqual([]);
        expect(
          await listJobScenarios(db, { ...scope, workflowIds: [workflowId] }),
        ).toEqual([]);
        const resumedScenarios = await pauseScenarios(
          [scenarioId, standaloneId],
          false,
        );
        expect(resumedScenarios.statusCode, resumedScenarios.body).toBe(200);
        expect(resumedScenarios.json()).toEqual({
          paused: false,
          updatedScenarioIds: [scenarioId, standaloneId],
          unchangedScenarioIds: [],
        });
        expect(await due(scenarioId)).toHaveLength(2);
        expect(await due(standaloneId)).toHaveLength(1);
        expect(
          await listJobScenarios(db, { ...scope, workflowIds: [workflowId] }),
        ).toHaveLength(1);
        const audit = await db
          .selectFrom('audit_events')
          .select(['action', 'actor_user_id'])
          .where('org_id', '=', scope.orgId)
          .where('action', 'in', [
            'workflow.paused',
            'workflow.resumed',
            'scenario.paused',
            'scenario.resumed',
          ])
          .execute();
        expect(audit).toHaveLength(6);
        expect(
          audit.filter(({ action }) => action === 'workflow.paused'),
        ).toEqual([
          { action: 'workflow.paused', actor_user_id: f.graph.user.id },
        ]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone drops the workspace predicate or appends models instead
  // of replacing the selected scenarios' full model links.
  it('replaces model links for visible scenarios and checks all IDs', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      const f = await bulkFixture(runtime);
      const {
        app,
        url,
        headers,
        scope,
        topicId,
        workflowId,
        scenarioId,
        standaloneId,
        haiku,
      } = f;
      const attached = await seedMailerScenario(
        db,
        { ...scope, topic_id: topicId, workflow_id: workflowId },
        [f.sonnet.id],
      );
      const heldOut = await seedMailerScenario(
        db,
        {
          ...scope,
          topic_id: topicId,
          workflow_id: workflowId,
          held_out: true,
        },
        [f.sonnet.id],
      );
      const other = await workspaceBuilder({
        orgId: scope.org_id,
        createdBy: f.graph.user.id,
      }).insert(db);
      const otherScope = { org_id: scope.org_id, workspace_id: other.id };
      const foreignWorkflow = await db
        .insertInto('workflows')
        .values({
          ...otherScope,
          product_key: 'mailer',
          title: 'Read email delivery',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const otherTopic = await db
        .insertInto('topics')
        .values({
          ...otherScope,
          name: 'Deliverability',
          created_by: f.graph.user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const foreign = await seedMailerScenario(
        db,
        {
          ...otherScope,
          topic_id: otherTopic.id,
          workflow_id: foreignWorkflow.id,
        },
        [f.sonnet.id],
      );
      const modelsOf = async (id: string) => {
        const response = await app.inject({
          url: `${url}/scenarios/${id}`,
          headers,
        });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<Scenario>().agentModelIds;
      };
      try {
        const forbiddenWorkflow = await app.inject({
          method: 'POST',
          url: `${url}/workflows/pause`,
          headers,
          payload: {
            workflowIds: [workflowId, foreignWorkflow.id],
            paused: true,
          },
        });
        expect(forbiddenWorkflow.statusCode, forbiddenWorkflow.body).toBe(404);
        const forbiddenScenario = await app.inject({
          method: 'POST',
          url: `${url}/scenarios/pause`,
          headers,
          payload: { scenarioIds: [scenarioId, foreign.id], paused: true },
        });
        expect(forbiddenScenario.statusCode, forbiddenScenario.body).toBe(404);
        const rejectModels = await app.inject({
          method: 'PATCH',
          url: `${url}/scenarios/agent-models`,
          headers,
          payload: {
            scenarioIds: [scenarioId, foreign.id],
            agentModelIds: [haiku.id],
          },
        });
        expect(rejectModels.statusCode, rejectModels.body).toBe(404);
        expect(await modelsOf(scenarioId)).toHaveLength(2);

        const replace = await app.inject({
          method: 'PATCH',
          url: `${url}/scenarios/agent-models`,
          headers,
          payload: {
            workflowIds: [workflowId],
            agentModelIds: [haiku.id, haiku.id],
          },
        });
        expect(replace.statusCode, replace.body).toBe(200);
        expect(replace.json()).toEqual({
          updatedScenarioIds: [scenarioId, attached.id],
        });
        expect(await modelsOf(scenarioId)).toEqual([haiku.id]);
        expect(await modelsOf(attached.id)).toEqual([haiku.id]);
        expect(await modelsOf(heldOut.id)).toEqual([f.sonnet.id]);

        const clear = await app.inject({
          method: 'PATCH',
          url: `${url}/scenarios/agent-models`,
          headers,
          payload: { scenarioIds: [standaloneId], agentModelIds: [] },
        });
        expect(clear.statusCode, clear.body).toBe(200);
        expect(await modelsOf(standaloneId)).toEqual([]);
        const archived = await app.inject({
          method: 'DELETE',
          url: `${url}/workflows/${workflowId}`,
          headers,
        });
        expect(archived.statusCode, archived.body).toBe(403);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone lets Members delete attached scenarios or requires Admin
  // for every deletion.
  it('lets Members delete standalone scenarios and Admins delete either kind', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const {
        app,
        url,
        headers,
        adminHeaders,
        standaloneId,
        scenarioId,
        scope,
        topicId,
      } = await bulkFixture(runtime);
      const otherStandalone = await seedMailerScenario(
        runtime.db,
        { ...scope, topic_id: topicId, workflow_id: null },
        [],
      );
      const remove = (id: string, auth: typeof headers) =>
        app.inject({
          method: 'DELETE',
          url: `${url}/scenarios/${id}`,
          headers: auth,
        });
      try {
        const forbidden = await remove(scenarioId, headers);
        expect(forbidden.statusCode, forbidden.body).toBe(403);
        const memberStandalone = await remove(standaloneId, headers);
        expect(memberStandalone.statusCode, memberStandalone.body).toBe(200);
        const adminAttached = await remove(scenarioId, adminHeaders);
        expect(adminAttached.statusCode, adminAttached.body).toBe(200);
        const adminStandalone = await remove(otherStandalone.id, adminHeaders);
        expect(adminStandalone.statusCode, adminStandalone.body).toBe(200);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if Run again can start a scenario that was deleted after the
  // original run was shown.
  it('rejects single-run submission for a deleted scenario', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, url, headers, standaloneId, sonnet, wakes } =
        await bulkFixture(runtime);
      const scenarioUrl = `${url}/scenarios/${standaloneId}`;
      try {
        const removed = await app.inject({
          method: 'DELETE',
          url: scenarioUrl,
          headers,
        });
        expect(removed.statusCode, removed.body).toBe(200);
        const rerun = await app.inject({
          method: 'POST',
          url: `${scenarioUrl}/runs`,
          headers,
          payload: { agentModelId: sonnet.id },
        });
        expect(rerun.statusCode, rerun.body).toBe(404);
        expect(wakes()).toBe(0);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone drops the selection validation and launches the IDs that exist.
  it.each(['workflowIds', 'scenarioIds'] as const)(
    'rejects the entire batch when %s contains an unknown ID',
    async (selector) => {
      await withApiDatabaseTestFixture(async ({ runtime }) => {
        const { app, start, workflowId, scenarioId, wakes } =
          await bulkFixture(runtime);
        try {
          const existingId =
            selector === 'workflowIds' ? workflowId : scenarioId;
          const missingId = '01a1fb7c-de8e-7775-9c12-2bb1a9988444';
          const response = await start(
            { [selector]: [existingId, missingId] },
            'mailer-unknown',
          );
          expect(response.statusCode, response.body).toBe(404);
          expect(wakes()).toBe(0);
        } finally {
          await app.close();
        }
      });
    },
  );

  // Fails if someone filters out held-out scenarios in the direct selection query.
  it('reports a directly selected held-out scenario in skipped', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, start, scope, topicId, workflowId, scenarioId, sonnet } =
        await bulkFixture(runtime);
      const heldOut = await seedMailerScenario(
        runtime.db,
        {
          ...scope,
          topic_id: topicId,
          workflow_id: workflowId,
          held_out: true,
        },
        [sonnet.id],
      );
      try {
        const response = await start(
          { scenarioIds: [scenarioId, heldOut.id] },
          'mailer-held',
        );
        expect(response.statusCode, response.body).toBe(201);
        const batch = response.json<SimulationBulkRunResponse>();
        expect(batch.skipped.map(({ scenarioId }) => scenarioId)).toEqual([
          heldOut.id,
        ]);
        expect(batch.skipped[0]?.reason).toContain('held out of runs');
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone converts missing service configuration into a stored 409.
  it('reports a missing snapshot reader as a server error without storing a batch', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const { app, start, scope, scenarioId } = await bulkFixture(runtime, {
        omitSnapshots: true,
      });
      try {
        const response = await start(
          { scenarioIds: [scenarioId] },
          'mailer-no-reader',
        );
        expect(response.statusCode, response.body).toBe(500);
        const batches = await runtime.db
          .selectFrom('simulation_run_batches')
          .select('idempotency_key')
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .execute();
        expect(batches).toEqual([]);
      } finally {
        await app.close();
      }
    });
  });

  // Fails if someone stops looking up an existing batch inside the workspace
  // lock, applies the automatic pause filter to manual runs, or aborts a
  // whole selection as soon as one scenario has no model.
  it('launches paused selections once, skips unrunnable scenarios and isolates replay keys', async () => {
    await withApiDatabaseTestFixture(
      async ({ runtime }) => {
        const db = runtime.db;
        // Both requests pass the optimistic lookup before either can acquire
        // the transaction lock. The second lookup must consume the stored batch.
        const ready = Promise.withResolvers<void>();
        let snapshots = 0;
        const f = await bulkFixture(runtime, {
          snapshotsReady: () => {
            snapshots += 1;
            if (snapshots === 2) ready.resolve();
            return ready.promise;
          },
        });
        const {
          app,
          url,
          headers,
          start,
          scope,
          topicId,
          workflowId,
          scenarioId,
          standaloneId,
        } = f;
        const unrunnable = await seedMailerScenario(
          db,
          { ...scope, topic_id: topicId, workflow_id: workflowId },
          [],
        );
        const unreadyWorkflow = await db
          .insertInto('workflows')
          .values({
            ...scope,
            product_key: 'mailer',
            title: 'Read delivery history',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const unready = await seedMailerScenario(
          db,
          {
            ...scope,
            topic_id: topicId,
            workflow_id: unreadyWorkflow.id,
          },
          [f.sonnet.id],
        );
        const other = await workspaceBuilder({
          orgId: scope.org_id,
          createdBy: f.graph.user.id,
        }).insert(db);
        const otherUrl = `/v1/workspaces/${other.id}`;
        try {
          const workflow = await app.inject({
            method: 'POST',
            url: `${url}/workflows/pause`,
            headers,
            payload: { workflowIds: [workflowId], paused: true },
          });
          expect(workflow.statusCode, workflow.body).toBe(200);
          const scenario = await app.inject({
            method: 'POST',
            url: `${url}/scenarios/pause`,
            headers,
            payload: { scenarioIds: [standaloneId], paused: true },
          });
          expect(scenario.statusCode, scenario.body).toBe(200);
          const [first, retry] = await Promise.all([
            start(
              { workflowIds: [workflowId, unreadyWorkflow.id] },
              'mailer-workflow',
            ),
            start(
              { workflowIds: [unreadyWorkflow.id, workflowId, workflowId] },
              'mailer-workflow',
            ),
          ]);
          expect(first.statusCode, first.body).toBe(201);
          expect(retry.statusCode, retry.body).toBe(201);
          expect(retry.body).toBe(first.body);
          const batch = first.json<SimulationBulkRunResponse>();
          expect(
            batch.runs.map(({ agentModelId }) => agentModelId).sort(),
          ).toEqual([f.sonnet.id, f.sol.id].sort());
          expect(batch.skipped).toHaveLength(2);
          const skipReasons = new Map(
            batch.skipped.map(({ scenarioId, reason }) => [scenarioId, reason]),
          );
          expect(skipReasons.get(unrunnable.id)).toContain(
            'no runnable agent models',
          );
          expect(skipReasons.get(unready.id)).toContain('no version to run');
          const pausedRun = await start(
            { scenarioIds: [standaloneId] },
            'mailer-standalone',
          );
          expect(pausedRun.statusCode, pausedRun.body).toBe(201);
          expect(pausedRun.json<SimulationBulkRunResponse>().runs).toHaveLength(
            1,
          );
          const mismatch = await start(
            { scenarioIds: [standaloneId] },
            'mailer-workflow',
          );
          expect(mismatch.statusCode, mismatch.body).toBe(409);
          const empty = await start(
            { scenarioIds: [unrunnable.id, unready.id] },
            'mailer-empty',
          );
          expect(empty.statusCode, empty.body).toBe(409);
          expect(empty.body).toContain('no runnable agent models');
          expect(empty.body).toContain('no version to run');
          const foreign = await start(
            { workflowIds: [workflowId] },
            'mailer-workflow',
            otherUrl,
          );
          expect(foreign.statusCode, foreign.body).toBe(404);
          const foreignScenario = await start(
            { scenarioIds: [standaloneId] },
            'mailer-standalone',
            otherUrl,
          );
          expect(foreignScenario.statusCode, foreignScenario.body).toBe(404);
          expect(foreign.body).not.toContain(batch.runs[0]?.id);
          expect(f.wakes()).toBe(2);
          const runs = await db
            .selectFrom('simulation_runs')
            .select('mcp_setting')
            .where('org_id', '=', scope.org_id)
            .where('workspace_id', '=', scope.workspace_id)
            .execute();
          expect(runs).toEqual([
            { mcp_setting: 'found' },
            { mcp_setting: 'found' },
            { mcp_setting: 'found' },
          ]);
          const pausedRows = await db
            .selectFrom('scenarios')
            .select(['id', 'paused_at'])
            .where('org_id', '=', scope.org_id)
            .where('workspace_id', '=', scope.workspace_id)
            .where('id', 'in', [standaloneId, scenarioId])
            .execute();
          expect(pausedRows).toEqual(
            expect.arrayContaining([
              { id: standaloneId, paused_at: NOW },
              { id: scenarioId, paused_at: null },
            ]),
          );
        } finally {
          await app.close();
        }
      },
      { maxConnections: 2 },
    );
  });

  // Fails if bulk Run lets a batch cross the organization's monthly execution
  // quota, launches partial runs, or stores a refused batch under the key.
  it('blocks a bulk Run that would cross the monthly execution quota and does not store a batch', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const db = runtime.db;
      let allowance = 1;
      const f = await bulkFixture(runtime, { allowance: () => allowance });
      const { app, start, scope, workflowId } = f;
      try {
        // workflowId has 1 visible scenario with 2 linked models -> needs 2 runs, limit is 1.
        const blocked = await start(
          { workflowIds: [workflowId] },
          'quota-batch-key',
        );
        expect(blocked.statusCode, blocked.body).toBe(403);
        expect(blocked.json<{ code: string; message: string }>()).toMatchObject(
          {
            code: 'EXECUTION_QUOTA_EXCEEDED',
          },
        );
        expect(blocked.body).toContain('needs 2 runs');
        expect(blocked.body).toContain('only 1');
        expect(f.wakes()).toBe(0);
        const launchedBefore = await db
          .selectFrom('simulation_runs')
          .select('id')
          .where('org_id', '=', scope.org_id)
          .where('workspace_id', '=', scope.workspace_id)
          .execute();
        expect(launchedBefore).toHaveLength(0);
        // Raising the quota lets the same idempotency key succeed without replay conflict.
        allowance = 5;
        const allowed = await start(
          { workflowIds: [workflowId] },
          'quota-batch-key',
        );
        expect(allowed.statusCode, allowed.body).toBe(201);
        expect(allowed.json<SimulationBulkRunResponse>().runs).toHaveLength(2);
      } finally {
        await app.close();
      }
    });
  });
});
