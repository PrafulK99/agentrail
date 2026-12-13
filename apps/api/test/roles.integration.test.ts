import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { DatabaseRuntime } from '@agentrail/db';
import { Inngest } from 'inngest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accessContextService } from '../src/access/access-context-service.js';
import * as generationAdapter from '../src/adapters/openai/setup-generation-model.js';
import { versionKey } from '../src/modules/brand-vaults/snapshot-reader.js';
import { mailerSnapshot } from './support/brand-vault-snapshots.js';
import { readinessConfig, storeEvidence } from './support/readiness.js';
import { buildApp } from '../src/app.js';
import {
  createToolHandlerSlot,
  type ToolHandlerSlot,
} from '../src/modules/ask-agentrail/index.js';
import type { ApiConfig, ArgusRole } from '../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from './support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from './support/database.js';
import { createExternalAuthStub } from './support/external-auth.js';

/**
 * What each API role serves, built whole against a real database: the
 * worker answers Ask Agentrail's jobs without the routes that once built
 * their handlers, web keeps the capture routes its own recorders send to
 * but no longer serves Inngest, and ingest serves capture with no sign-in
 * machinery at all.
 */

const NOW = new Date('2026-11-22T12:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
const COMPONENT = {
  name: '@agentrail/edge',
  version: '0.1.0',
  surfaces: ['edge'],
  hashKeyId: '0123456789abcdef',
} as const;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
  roots.length = 0;
});

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

async function configFor(role: ArgusRole): Promise<ApiConfig> {
  const recordRoot = await mkdtemp(join(tmpdir(), 'argus-roles-'));
  roots.push(recordRoot);
  return {
    appEnv: 'test',
    role,
    host: '0.0.0.0',
    port: 3001,
    corsAllowedOrigins: ['http://localhost:3000'],
    database: {
      connectionString: 'postgresql://unused',
      maxConnections: 1,
      connectionTimeoutMs: 1_000,
      idleTimeoutMs: 1_000,
    },
    // The tool services Ask Agentrail's handlers act through need the
    // simulation services, which every deployed environment has.
    simulations: {
      timeBudgetSeconds: 1800,
      leaseSeconds: 60,
      maxAttempts: 3,
      runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
      runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
      testCredentialKey: Buffer.alloc(32, 7),
      gatewayBaseUrl: 'http://gateway.test:3002',
      recordRoot,
      recordStorageProfile: 'local',
    },
    askAgentrail: {
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      apiKey: 'unused',
    },
  };
}

function principalOf(graph: Graph): AuthenticatedPrincipal {
  const userExternalAuthId = graph.user.external_auth_id;
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: userExternalAuthId },
    authority: { externalAuthUserId: userExternalAuthId },
    externalAuthOrgId: graph.organization.external_auth_id!,
    externalAuthSessionId: 'session-roles-test',
    tokenId: 'token-roles-test',
    issuedAt: new Date('2026-11-22T11:00:00.000Z'),
    expiresAt: new Date('2026-11-22T13:00:00.000Z'),
  };
}

/** Answers an event send as Inngest does; nothing runs what is sent. */
const inngestFetch: typeof fetch = () =>
  Promise.resolve(Response.json({ ids: ['event'], status: 200 }));

async function roleApp(
  runtime: DatabaseRuntime,
  graph: Graph,
  role: ArgusRole,
  handlers: ToolHandlerSlot = createToolHandlerSlot(),
  options: Pick<ApiConfig, 'setupGeneration' | 'readiness'> = {},
  inngestClient = new Inngest({
    id: 'argus-api',
    isDev: true,
    fetch: inngestFetch,
  }),
) {
  return buildApp({
    config: { ...(await configFor(role)), ...options },
    database: { ...runtime, close: () => Promise.resolve() },
    inngestClient,
    askAgentrailHandlers: handlers,
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.resolve(principalOf(graph)),
      },
      externalAuth: createExternalAuthStub(),
      now: () => NOW,
    },
  });
}

type RoleApp = Awaited<ReturnType<typeof roleApp>>;

/** One request an edge saw, as it sends it. */
function edgeEvent(id: string) {
  const start = NOW.getTime();
  return {
    schemaVersion: 1,
    id,
    surface: 'edge',
    kind: 'http.request',
    start,
    end: start + 12.5,
    clock: 'edge',
    emittedBy: 'argus',
    resource: { serviceName: 'www', serviceInstanceId: null },
    span: null,
    session: { id: 'session-1', previousId: null },
    http: {
      method: 'GET',
      host: 'www.example.test',
      path: '/pricing',
      status: 200,
      location: null,
      contentType: 'text/html',
      linksOut: [],
      requestBytes: null,
      responseBytes: null,
      tool: null,
    },
    actor: {
      egress: 'egress-hash-1',
      userAgent: 'Claude-User',
      client: null,
      clientVersion: null,
      protocol: null,
      accept: null,
      fetchMetadata: null,
      network: null,
      signature: null,
      verifiedBot: null,
      transport: null,
    },
    principal: null,
    registration: null,
    markers: { served: [], seen: [] },
    content: null,
    redactions: [],
  };
}

function send(app: RoleApp, secret: string, id: string) {
  return app.inject({
    method: 'POST',
    url: '/ingest/events',
    headers: { authorization: `Bearer ${secret}` },
    payload: { component: COMPONENT, events: [edgeEvent(id)] },
  });
}

function sourcesUrl(graph: Graph) {
  return `/v1/workspaces/${graph.workspace.id}/journey-sources`;
}

/** An edge source, created through the web role's Admin route. */
async function edgeSource(web: RoleApp, graph: Graph): Promise<string> {
  const created = await web.inject({
    method: 'POST',
    url: sourcesUrl(graph),
    headers: AUTHORIZATION,
    payload: { kind: 'edge', label: 'www edge' },
  });
  expect(created.statusCode, created.body).toBe(201);
  return created.json<{ secret: string }>().secret;
}

async function statusOf(app: RoleApp, method: 'GET' | 'POST', url: string) {
  return (await app.inject({ method, url, headers: AUTHORIZATION })).statusCode;
}

function storedEventIds(runtime: DatabaseRuntime) {
  return runtime.db
    .selectFrom('journey_events')
    .select('event_id')
    .orderBy('event_id')
    .execute()
    .then((rows) => rows.map((row) => row.event_id));
}

describe('API roles', () => {
  // Fails if the worker loses the workflow goal writer or discovery publisher.
  it('creates a workflow goal and requests attempts through the worker tools', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      const workspaceId = graph.workspace.id;
      const scope = {
        org_id: graph.organization.id,
        workspace_id: workspaceId,
      };
      const vault = await runtime.db
        .insertInto('brand_vault_versions')
        .values(scope)
        .returning('id')
        .executeTakeFirstOrThrow();
      await runtime.db
        .insertInto('brand_entities')
        .values({ ...scope, kind: 'product', key: 'mailer' })
        .execute();
      const readiness = await readinessConfig();
      roots.push(readiness.evidenceRoot);
      await storeEvidence(readiness, '', {
        [versionKey(workspaceId, vault.id)]: JSON.stringify(
          mailerSnapshot(undefined, [], vault.id),
        ),
      });
      const model = { provider: 'anthropic', id: 'claude-opus-5' } as const;
      const inngest = new Inngest({ id: 'argus-api', isDev: true });
      const sent = vi
        .spyOn(inngest, 'send')
        .mockResolvedValue({ ids: ['event'] });
      const adapter = vi
        .spyOn(generationAdapter, 'createOpenAiSetupGenerationModel')
        .mockReturnValue({
          provider: 'azure',
          ask: () =>
            Promise.resolve({
              finished: true,
              stopReason: 'stop',
              usage: null,
              requestId: 'goal-request',
              model: 'gpt-6-luna',
              text: JSON.stringify({
                title: 'Export bounced emails',
                outcome: 'The bounced email list was exported.',
                starter: 'none',
              }),
            }),
        });
      const handlers = createToolHandlerSlot();
      try {
        const worker = await roleApp(
          runtime,
          graph,
          'worker',
          handlers,
          {
            readiness: {
              ...readiness,
              models: {
                ...readiness.models,
                providers: {
                  ...readiness.models.providers,
                  azureOpenAiBaseUrl: 'https://example.com/openai/v1/',
                  azureOpenAiApiKey: 'unused',
                },
              },
            },
            setupGeneration: {
              model,
              askCheckModel: model,
              apiKey: 'unused',
              maxTokens: 1000,
            },
          },
          inngest,
        );
        try {
          const context = await accessContextService.requireOrganization(
            runtime.db,
            principalOf(graph),
          );
          const tools = handlers.handlers();
          expect(
            await tools.evaluations_create_workflow!(context, {
              workspaceId,
              productKey: 'mailer',
              job: 'export bounced emails',
              surfaces: ['api'],
            }),
          ).toMatchObject({ kind: 'result' });
          const workflow = await runtime.db
            .selectFrom('workflows')
            .innerJoin(
              'workflow_versions',
              'workflow_versions.workflow_id',
              'workflows.id',
            )
            .select(['workflows.id', 'workflow_versions.basis'])
            .where('workflows.org_id', '=', scope.org_id)
            .where('workflows.workspace_id', '=', workspaceId)
            .executeTakeFirstOrThrow();
          expect(workflow.basis).toBe('goal_only');
          const attempt = (reason: string, surface: string) => ({
            name: 'brand-vault/attempts.requested',
            data: { reason, workspaceId, scope: { surface } },
          });
          expect(sent.mock.calls.map(([event]) => event)).toMatchObject([
            attempt('workflow_added', 'api'),
            {
              name: 'workflows/generation.requested',
              data: { workflowId: workflow.id },
            },
            { name: 'workflows/version.ready' },
          ]);
          const input = { workspaceId, workflowId: workflow.id };
          sent.mockClear();
          await tools.evaluations_change_workflow_surface!(context, {
            ...input,
            surface: 'cli',
          });
          expect(sent.mock.calls[0]?.[0]).toMatchObject(
            attempt('workflow_added', 'cli'),
          );
          sent.mockClear();
          await tools.evaluations_regenerate_workflow!(context, input);
          expect(sent.mock.calls[0]?.[0]).toMatchObject(
            attempt('regenerate', 'cli'),
          );
        } finally {
          await worker.close();
        }
      } finally {
        adapter.mockRestore();
      }
    });
  });

  // Fails if someone fills Ask Agentrail's handlers in route registration
  // again (the worker serves no such route, so every answer it ran would
  // throw), stops the worker serving /api/inngest, or lets web routes or
  // the capture routes onto it.
  it('lets the worker answer Ask Agentrail and serve Inngest, and nothing a person or a source calls', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-roles-worker',
        orgExternalAuthId: 'external-roles-worker-org',
      });
      const handlers = createToolHandlerSlot();
      const worker = await roleApp(runtime, graph, 'worker', handlers);

      expect(Object.keys(handlers.handlers())).toEqual(
        expect.arrayContaining(['workspaces_list']),
      );
      expect(await statusOf(worker, 'GET', '/api/inngest')).toBe(200);
      expect(await statusOf(worker, 'GET', '/ready')).toBe(200);
      expect(await statusOf(worker, 'POST', '/ingest/events')).toBe(404);
      expect(await statusOf(worker, 'GET', sourcesUrl(graph))).toBe(404);
      expect(
        await statusOf(
          worker,
          'GET',
          `/v1/workspaces/${graph.workspace.id}/ask-agentrail/conversations`,
        ),
      ).toBe(404);
      await worker.close();
    });
  });

  // Fails if someone drops the capture routes from web (its own recorders
  // send to its own process, and rolling back sends it everything again),
  // or registers /api/inngest on web once roles are split, so Inngest would
  // run every function on web's tasks too.
  it("keeps web's own capture routes and leaves Inngest to the worker", async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-roles-web',
        orgExternalAuthId: 'external-roles-web-org',
      });
      const handlers = createToolHandlerSlot();
      const web = await roleApp(runtime, graph, 'web', handlers);
      const secret = await edgeSource(web, graph);

      const sent = await send(web, secret, 'web-1');
      expect(sent.statusCode, sent.body).toBe(200);
      expect(await storedEventIds(runtime)).toEqual(['web-1']);
      expect(await statusOf(web, 'GET', '/api/inngest')).toBe(404);
      expect(await statusOf(web, 'GET', '/agentrail.js')).toBe(200);
      expect(Object.keys(handlers.handlers())).toEqual(
        expect.arrayContaining(['workspaces_list']),
      );
      await web.close();
    });
  });

  // Fails if someone mounts the whole collector on ingest, whose source
  // routes need the sign-in decorators ingest never registers (it would not
  // start), or lets Inngest or a person's routes onto it.
  it('serves capture on ingest, with no sign-in, sources, script or Inngest', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-roles-ingest',
        orgExternalAuthId: 'external-roles-ingest-org',
      });
      const web = await roleApp(runtime, graph, 'web');
      const secret = await edgeSource(web, graph);
      await web.close();

      const ingest = await roleApp(runtime, graph, 'ingest');
      const sent = await send(ingest, secret, 'ingest-1');
      expect(sent.statusCode, sent.body).toBe(200);
      expect(await storedEventIds(runtime)).toEqual(['ingest-1']);
      expect(await statusOf(ingest, 'GET', '/ready')).toBe(200);
      expect(await statusOf(ingest, 'GET', sourcesUrl(graph))).toBe(404);
      expect(await statusOf(ingest, 'GET', '/agentrail.js')).toBe(404);
      expect(await statusOf(ingest, 'GET', '/api/inngest')).toBe(404);
      await ingest.close();
    });
  });

  // Fails if the ingest worker without its queue configured refuses to
  // start, answers anything but its liveness check, or serves /ready, which
  // ECS would then use to replace it during a store's outage.
  it('runs the ingest worker without a queue: healthy, and consuming nothing', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-roles-ingest-worker',
        orgExternalAuthId: 'external-roles-ingest-worker-org',
      });
      const worker = await roleApp(runtime, graph, 'ingest-worker');
      expect(await statusOf(worker, 'GET', '/health')).toBe(200);
      expect(await statusOf(worker, 'GET', '/ready')).toBe(404);
      expect(await statusOf(worker, 'POST', '/ingest/events')).toBe(404);
      expect(await statusOf(worker, 'GET', '/api/inngest')).toBe(404);
      await worker.close();
    });
  });

  // Fails if someone lets a role that serves none of the routes the
  // recorder records start with its settings, which would then claim
  // Agentrail records itself where nothing is recorded.
  it.each(['ingest', 'worker', 'ingest-worker'] as const)(
    'refuses to build the %s role with the self-recorder set',
    async (role) => {
      await expect(
        buildApp({
          config: {
            ...(await configFor(role)),
            journeyRecorder: {
              endpoint: 'http://127.0.0.1:3001',
              secret: 'ajs_recorder',
              hashKey: 'recorder-hash-key',
              firstPartySecret: 'a-first-party-secret-of-32-characters',
            },
          },
          // Refused before the database is touched.
          database: {} as never,
        }),
      ).rejects.toThrow(
        `The ${role} role records no journeys: leave JOURNEY_RECORDER_* and JOURNEY_SHADOW_* unset for it`,
      );
    },
  );
});
