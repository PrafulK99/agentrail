import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';
import {
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify from 'fastify';

import { accessContextService } from '../../src/access/access-context-service.js';
import { recordedSetupGenerationModel } from '../../src/adapters/models/recording-model.js';
import { errorHandlerPlugin } from '../../src/errors/error-handler.js';
import {
  apiKeyModule,
  createApiKeyService,
} from '../../src/modules/api-keys/index.js';
import type { SnapshotReader } from '../../src/modules/brand-vaults/index.js';
import {
  createCustomerApiService,
  customerApiModule,
} from '../../src/modules/customer-api/index.js';
import { createModelCallRecorder } from '../../src/modules/model-spend/index.js';
import { createScenarioManagementService } from '../../src/modules/scenarios/index.js';
import {
  createProviderCredentialService,
  providerCredentialModule,
} from '../../src/modules/provider-credentials/index.js';
import {
  createTestCredentialService,
  testCredentialModule,
} from '../../src/modules/simulation-credentials/index.js';
import { createSimulationRunNowService } from '../../src/modules/simulations/run-now-service.js';
import { unlimitedExecutionQuota } from '../../src/modules/simulations/execution-quota.js';
import { createSimulationRunReadService } from '../../src/modules/simulations/run-read-service.js';
import { simulationRunNowRoutes } from '../../src/modules/simulations/run-now-routes.js';
import { createTopicService } from '../../src/modules/topics/index.js';
import { createWorkflowManagementService } from '../../src/modules/workflows/management-service.js';
import { workflowRoutes } from '../../src/modules/workflows/routes.js';
import { authenticationPlugin } from '../../src/plugins/authentication.js';
import { databasePlugin } from '../../src/plugins/database.js';
import { rateLimitPlugin } from '../../src/plugins/rate-limit.js';
import { requestContextPlugin } from '../../src/plugins/request-context.js';
import type { DirectUserPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from './auth-tenancy-builders.js';
import { mailerFacts, mailerSnapshot } from './brand-vault-snapshots.js';
import { SEND_EMAIL_CONTENT } from './judged-runs.js';
import {
  markStarterBuilt,
  seededStarter,
  simulationAgentBuilder,
  simulationAgentModelBuilder,
} from './simulation-builders.js';

/** A workspace ready for the Customer API: Mailer's vault, a workflow, scenarios. */
async function seedWorkspace(
  db: DatabaseExecutor,
  userExternalAuthId: string,
  agentModelIds: readonly string[],
) {
  const graph = await insertActiveOrganizationGraph(db, {
    role: 'admin',
    userExternalAuthId,
  });
  const scope = {
    org_id: graph.organization.id,
    workspace_id: graph.workspace.id,
  };
  await db
    .insertInto('simulation_settings')
    .values({ ...scope, samples: 2, cadence: 'daily' })
    .execute();
  const vault = await db
    .insertInto('brand_vault_versions')
    .values(scope)
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('brand_entities')
    .values({ ...scope, kind: 'product', key: 'mailer' })
    .execute();
  const workflow = await db
    .insertInto('workflows')
    .values({ ...scope, product_key: 'mailer', title: 'Send an email' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('workflow_versions')
    .values({
      ...scope,
      workflow_id: workflow.id,
      version: 1,
      content: JSON.stringify(SEND_EMAIL_CONTENT),
      brand_vault_version_id: vault.id,
      product_start: 'none',
      status: 'ready',
    })
    .execute();
  const topic = await db
    .insertInto('topics')
    .values({
      ...scope,
      name: 'Transactional email',
      created_by: graph.user.id,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const scenario = async (heldOut: boolean, ask: string) => {
    const row = await db
      .insertInto('scenarios')
      .values({
        ...scope,
        topic_id: topic.id,
        workflow_id: workflow.id,
        product_key: 'mailer',
        kind: 'not_named',
        held_out: heldOut,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('scenario_versions')
      .values({ ...scope, scenario_id: row.id, version: 1, ask_text: ask })
      .execute();
    await db
      .insertInto('scenario_agent_models')
      .values(
        agentModelIds.map((agent_model_id) => ({
          ...scope,
          scenario_id: row.id,
          agent_model_id,
        })),
      )
      .execute();
    return row.id;
  };
  const visibleScenarioId = await scenario(
    false,
    'Send a welcome email to new sign-ups from my Next.js app.',
  );
  const heldOutScenarioId = await scenario(
    true,
    'Send a receipt email after a payment from my Next.js app.',
  );
  const snapshots: SnapshotReader = {
    currentVersionId: () => Promise.resolve(vault.id),
    readVaultSnapshot: (_scope, versionId) =>
      Promise.resolve(mailerSnapshot(mailerFacts(), [], versionId)),
  };
  const principal: DirectUserPrincipal = {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: graph.user.external_auth_id },
    authority: { externalAuthUserId: graph.user.external_auth_id },
    externalAuthOrgId: graph.organization.external_auth_id ?? '',
    externalAuthSessionId: `session-${userExternalAuthId}`,
    tokenId: `token-${userExternalAuthId}`,
    issuedAt: new Date('2026-12-01T00:00:00.000Z'),
    expiresAt: new Date('2027-12-01T00:00:00.000Z'),
  };
  return {
    graph,
    orgId: graph.organization.id,
    workspaceId: graph.workspace.id,
    vaultId: vault.id,
    workflowId: workflow.id,
    topicId: topic.id,
    visibleScenarioId,
    heldOutScenarioId,
    snapshots,
    principal,
  };
}

/**
 * Two organizations, each with one workspace, an Admin and Mailer's vault;
 * one app serving the Customer API, its key routes, and two web app routes
 * an API key must never reach.
 */
export async function customerApiFixture(runtime: DatabaseRuntime) {
  const db = runtime.db;
  const claude = await simulationAgentBuilder({ name: 'claude-code' }).insert(
    db,
  );
  const codex = await simulationAgentBuilder({ name: 'codex' }).insert(db);
  const sonnet = await simulationAgentModelBuilder({
    agentId: claude.id,
    model: 'claude-sonnet-5-5',
  }).insert(db);
  const sol = await simulationAgentModelBuilder({
    agentId: codex.id,
    model: 'gpt-6.1-sol',
  }).insert(db);
  await markStarterBuilt(db, { id: (await seededStarter(db)).id });
  const ours = await seedWorkspace(db, 'customer-admin', [sonnet.id, sol.id]);
  const theirs = await seedWorkspace(db, 'other-admin', [sonnet.id]);

  const sessions = new Map([
    ['ours-session', ours.principal],
    ['theirs-session', theirs.principal],
  ]);
  const verified: string[] = [];
  const snapshots: SnapshotReader = {
    currentVersionId: (scope) =>
      scope.workspaceId === theirs.workspaceId
        ? theirs.snapshots.currentVersionId(scope)
        : ours.snapshots.currentVersionId(scope),
    readVaultSnapshot: (scope, versionId) =>
      ours.snapshots.readVaultSnapshot(scope, versionId),
  };
  const workflows = createWorkflowManagementService({
    database: db,
    snapshots,
    publisher: { publish: () => Promise.resolve() },
    attempts: { attemptRequested: () => Promise.resolve() },
    goalModelFor: (attribution) =>
      recordedSetupGenerationModel(
        {
          provider: 'azure',
          ask: () =>
            Promise.resolve({
              finished: true,
              stopReason: 'stop',
              text: JSON.stringify({
                title: 'Export the list of bounced emails',
                outcome:
                  'A list of the emails Mailer could not deliver was exported.',
                starter: 'none',
              }),
              model: 'gpt-6-luna',
              requestId: 'req_goal',
              usage: {
                inputTokens: 1_000,
                outputTokens: 100,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
              },
            }),
        },
        { record: createModelCallRecorder({ database: db }), attribution },
      ),
  });
  const scenarios = createScenarioManagementService({
    database: db,
    snapshots,
    askTurnedOn: { askTurnedOn: () => Promise.resolve() },
  });
  const runNow = createSimulationRunNowService({
    database: db,
    quota: unlimitedExecutionQuota,
    snapshots,
    timeBudgetSeconds: 1800,
  });
  const reported: Error[] = [];

  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(databasePlugin, {
    database: { ...runtime, close: () => Promise.resolve() },
  });
  await app.register(requestContextPlugin);
  const captured: unknown[] = [];
  await app.register(errorHandlerPlugin, {
    telemetry: {
      captureException: (error) => {
        captured.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    },
  });
  await app.register(rateLimitPlugin);
  await app.register(authenticationPlugin, {
    verifier: {
      verifyAccessToken(token) {
        verified.push(token);
        const principal = sessions.get(token);
        return principal === undefined
          ? Promise.reject(new Error('unknown test session'))
          : Promise.resolve(principal);
      },
    },
    accessContext: accessContextService,
    apiKeys: createApiKeyService({ database: db }),
    reportFailure: (error) => {
      reported.push(error);
    },
  });
  await app.register(apiKeyModule, {
    apiKeyService: createApiKeyService({ database: db }),
  });
  await app.register(workflowRoutes, { workflowService: workflows });
  await app.register(simulationRunNowRoutes, { runNow });
  const providerCredentials = createProviderCredentialService({
    database: db,
    tokenKey: Buffer.alloc(32, 7),
  });
  await app.register(providerCredentialModule, {
    providerCredentialService: providerCredentials,
    runTokenSecret: 'test-run-token-secret',
  });
  await app.register(testCredentialModule, {
    testCredentialService: createTestCredentialService({
      database: db,
      tokenKey: Buffer.alloc(32, 7),
      events: {
        gettingIn: { publish: () => Promise.resolve() },
        attempts: { publish: () => Promise.resolve() },
      },
    }),
  });
  await app.register(customerApiModule, {
    customerApi: createCustomerApiService({
      database: db,
      snapshots,
      workflows,
      scenarios,
      topics: createTopicService({ database: db }),
      runNow,
      runs: createSimulationRunReadService({
        database: db,
        store: undefined,
        storageProfile: 'local',
        snapshots,
      }),
      quota: unlimitedExecutionQuota,
    }),
  });
  await app.ready();

  /** An API key the Admin of `ours` creates through the key page. */
  async function createKey(
    permissions: readonly string[],
    options: {
      session?: string;
      workspaceId?: string;
      expiresAt?: string;
    } = {},
  ) {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/workspaces/${options.workspaceId ?? ours.workspaceId}/api-keys`,
      headers: { authorization: `Bearer ${options.session ?? 'ours-session'}` },
      payload: {
        name: 'GitHub Actions',
        permissions,
        ...(options.expiresAt === undefined
          ? {}
          : { expiresAt: options.expiresAt }),
      },
    });
    if (response.statusCode !== 201)
      throw new Error(`Creating a key answered ${response.body}`, {
        cause: captured.at(-1),
      });
    return response.json<{ id: string; secret: string; keyPrefix: string }>();
  }

  return {
    app,
    db,
    ours,
    theirs,
    agentModels: { sonnet, sol },
    verified,
    reported,
    /** Every failure the error handler reported, as Sentry would get it. */
    captured,
    createKey,
  };
}

export const ALL_PERMISSIONS = [
  'workflows:read',
  'workflows:write',
  'scenarios:read',
  'scenarios:write',
  'executions:read',
  'executions:write',
] as const;

export function bearer(secret: string) {
  return { authorization: `Bearer ${secret}` };
}
