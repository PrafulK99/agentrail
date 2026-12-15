import { readdirSync, readFileSync } from 'node:fs';

import { publicErrorResponseSchema } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import Fastify from 'fastify';
import { exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildApp } from '../src/app.js';
import type { AuthTenantDependencies } from '../src/modules/routes.js';
import { createExternalAuthStub } from './support/external-auth.js';
import type { Telemetry } from '../src/observability/reporter.js';
import type { ApiConfig } from '../src/plugins/config.js';
import { isPublicApiPath, openapiPlugin } from '../src/plugins/openapi.js';
import { READINESS_TEST_MODELS } from './support/readiness.js';

function database(): DatabaseRuntime {
  return {
    db: {} as DatabaseRuntime['db'],
    poolStats: () => ({ total: 0, idle: 0, waiting: 0 }),
    close: () => Promise.resolve(),
  };
}

const FEEDBACK = {
  publicUrl: 'https://feedback.example.com',
  host: 'feedback.example.com',
} as const;

function config(appEnv: ApiConfig['appEnv']): ApiConfig {
  return {
    appEnv,
    host: '0.0.0.0',
    port: 3001,
    corsAllowedOrigins: ['http://localhost:3000'],
    database: {
      connectionString: 'postgresql://argus:argus@localhost:5432/argus',
      maxConnections: 5,
      connectionTimeoutMs: 5000,
      idleTimeoutMs: 30000,
    },
  };
}

describe('OpenAPI routes', () => {
  it('documents bearer and webhook-signature security and exposes 429 only on rate-limited routes', async () => {
    const authTenant: AuthTenantDependencies = {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.reject(new Error('not called')),
      },
      externalAuth: createExternalAuthStub(),
      // Core's own sign-in routes, which a self-hosted deployment serves.
      localAuth: unusedLocalAuth,
      agentAuth: {
        resource: 'https://api.example.com/',
        authorizationServer: 'https://example.authkit.test/',
        authMdSourceUrl: 'https://example.authkit.test/auth.md',
        authMdTimeoutMs: 1_000,
      },
    };
    const app = await buildApp({
      config: { ...config('local'), feedback: FEEDBACK },
      database: database(),
      authTenant,
    });
    await app.ready();
    let specification: unknown;
    try {
      specification = app.swagger();
    } catch (error) {
      throw new Error(error instanceof Error ? error.stack : String(error));
    }
    expect(specification).toBeDefined();
    const documentResponse = await app.inject({
      method: 'GET',
      url: '/docs/json',
    });
    expect(documentResponse.statusCode, documentResponse.body).toBe(200);
    const document = JSON.parse(documentResponse.body) as {
      components: {
        securitySchemes: Record<string, unknown>;
        schemas?: Record<string, unknown>;
      };
      paths: Record<
        string,
        Record<
          string,
          {
            responses: Record<
              string,
              { content?: unknown; description?: string }
            >;
            security?: Array<Record<string, string[]>>;
          }
        >
      >;
    };

    expect(document.components.securitySchemes).toMatchObject({
      bearerAuth: { type: 'http', scheme: 'bearer' },
      workosWebhookSignature: {
        type: 'apiKey',
        in: 'header',
        name: 'workos-signature',
      },
    });
    expect(
      document.paths['/.well-known/oauth-protected-resource']?.get?.responses[
        '200'
      ],
    ).toBeDefined();
    expect(
      document.paths['/.well-known/oauth-protected-resource']?.get?.security,
    ).toBeUndefined();
    expect(document.paths['/auth.md']?.get?.responses['200']).toBeDefined();
    expect(document.paths['/auth.md']?.get?.security).toBeUndefined();
    const rateLimitedOperations = new Set([
      'POST /ingest/events',
      'POST /ingest/browser',
      'POST /ingest/browser/payloads',
      'POST /v1/auth/bootstrap',
      'POST /v1/organizations',
      'POST /v1/organization-switches/prepare',
      'POST /v1/organizations/{orgId}/invitations',
      'POST /v1/invitations/accept',
      'POST /v1/invitations/{invitationId}/decline',
      'POST /v1/organizations/{orgId}/invitations/{invitationId}/revoke',
      'POST /v1/organizations/{orgId}/invitations/{invitationId}/resend',
      'PATCH /v1/organizations/{orgId}/memberships/{membershipId}',
      'DELETE /v1/organizations/{orgId}/memberships/{membershipId}',
      'POST /v1/organizations/{orgId}/leave',
      'PUT /v1/organizations/{orgId}/agent-access',
      'DELETE /v1/organizations/{orgId}/connected-apps/{connectedAppId}',
      'POST /v1/feedback/{slug}/reports',
      'POST /v1/me/invite-code-redemptions',
      'POST /v1/me/invite-request',
      'POST /v1/me/invite-code',
      'POST /v1/workspaces/{workspaceId}/trace-connections/clickhouse',
      'POST /v1/workspaces/{workspaceId}/trace-connections/clickhouse/{connectionId}/validate',
      'DELETE /v1/workspaces/{workspaceId}/trace-connections/clickhouse/{connectionId}',
      'POST /v1/workspaces/{workspaceId}/api-keys',
      'DELETE /v1/workspaces/{workspaceId}/api-keys/{apiKeyId}',
    ]);
    const replayAwareResponses = new Map<string, readonly string[]>([
      ['POST /v1/organizations', ['200', '201', '202']],
      ['PATCH /v1/organizations/{orgId}', ['200']],
      [
        'PATCH /v1/organizations/{orgId}/memberships/{membershipId}',
        ['200', '202'],
      ],
      ['DELETE /v1/organizations/{orgId}/memberships/{membershipId}', ['200']],
      ['POST /v1/organizations/{orgId}/leave', ['200']],
      ['POST /v1/organizations/{orgId}/invitations', ['200', '201', '202']],
      ['POST /v1/invitations/accept', ['200', '202']],
      ['POST /v1/invitations/{invitationId}/decline', ['200']],
      [
        'POST /v1/organizations/{orgId}/invitations/{invitationId}/revoke',
        ['200'],
      ],
      [
        'POST /v1/organizations/{orgId}/invitations/{invitationId}/resend',
        ['200', '201', '202'],
      ],
    ]);

    for (const [pathName, path] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(path)) {
        const operationName = `${method.toUpperCase()} ${pathName}`;
        // A feedback project's public routes take no credential,
        // nor do the leaderboard's, except a company's history,
        // read signed in.
        if (
          ['/v1/feedback/', '/v1/leaderboard'].some((prefix) =>
            pathName.startsWith(prefix),
          ) &&
          pathName !== '/v1/leaderboard/companies/{domain}/history'
        ) {
          expect(operation.security, operationName).toEqual([]);
        } else if (pathName.startsWith('/v1/auth/local/')) {
          expect(operation.security, operationName).toEqual(
            ['/v1/auth/local/refresh', '/v1/auth/local/logout'].includes(
              pathName,
            )
              ? [
                  { localSession: [], csrfToken: [] },
                  { localLoopbackSession: [], csrfToken: [] },
                ]
              : [],
          );
        } else if (pathName.startsWith('/v1/')) {
          expect(operation.security).toEqual([{ bearerAuth: [] }]);
        }
        if (pathName === '/webhooks/workos') {
          expect(operation.security).toEqual([{ workosWebhookSignature: [] }]);
        }
        if (
          pathName.startsWith('/v1/auth/local/') ||
          rateLimitedOperations.has(operationName)
        ) {
          expect(operation.responses['429']?.content).toMatchObject({
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['code', 'message', 'requestId'],
              },
            },
          });
        } else {
          expect(operation.responses['429']).toBeUndefined();
        }
        const expectedReplayStatuses = replayAwareResponses.get(operationName);
        if (expectedReplayStatuses) {
          const actualSuccessStatuses = Object.keys(operation.responses)
            .filter((status) => status.startsWith('2'))
            .sort();
          expect(actualSuccessStatuses, operationName).toEqual(
            [...expectedReplayStatuses].sort(),
          );
        }
      }
    }
    await app.close();
  });

  it.each([
    ['local', 200],
    ['dev', 200],
    ['test', 404],
    ['prod', 404],
  ] as const)(
    'registers documentation only in local and dev: %s answers %i',
    async (appEnv, status) => {
      const app = await buildApp({
        config: config(appEnv),
        database: database(),
      });
      expect(
        (await app.inject({ method: 'GET', url: '/docs' })).statusCode,
      ).toBe(status);
      expect(
        (await app.inject({ method: 'GET', url: '/docs/json' })).statusCode,
      ).toBe(status);
      await app.close();
    },
  );
});

/**
 * The application with every module that has public routes registered. The
 * committed description describes this complete API; a deployment with an
 * optional module off (Agent Registration, simulations, readiness) serves the same
 * description without that module's paths.
 */
const notCalled = () => Promise.reject(new Error('not called'));
const unusedLocalAuth: NonNullable<AuthTenantDependencies['localAuth']> = {
  cookiePolicy: 'https',
  signUp: notCalled,
  logIn: notCalled,
  refresh: notCalled,
  logOut: notCalled,
  resendVerification: notCalled,
  verifyEmail: notCalled,
  requestPasswordReset: notCalled,
  confirmPasswordReset: notCalled,
};

async function buildCompleteApp(
  appEnv: ApiConfig['appEnv'],
  telemetry?: Telemetry,
) {
  // Agentrail's own sign-in server, for the approval page's routes.
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const signingJwk = { ...(await exportJWK(privateKey)), kid: 'openapi-test' };
  return buildApp({
    ...(telemetry ? { telemetry } : {}),
    config: {
      ...config(appEnv),
      simulations: {
        timeBudgetSeconds: 60,
        leaseSeconds: 60,
        maxAttempts: 1,
        runTokenSecret: 'r'.repeat(48),
        runnerSecret: 's'.repeat(48),
        testCredentialKey: Buffer.alloc(32, 7),
        gatewayBaseUrl: 'http://credential-gateway.test:3002',
        recordRoot: '/tmp/argus-openapi-records',
        recordStorageProfile: 'local',
      },
      readiness: {
        workerSecret: 'w'.repeat(48),
        leaderboardRescanIntervalDays: 7,
        lookups: { requestTimeoutMs: 1_000 },
        models: READINESS_TEST_MODELS,
        siteFacts: {
          models: {
            api: 'cloudflare:clef',
            style: 'cloudflare:clef',
            developer: 'cloudflare:clef',
            paid: 'cloudflare:clef',
          },
          requestTimeoutMs: 1_000,
        },
        checkQuestions: {
          models: {
            'public-api-docs': 'cloudflare:clef',
            'developer-portal': 'cloudflare:clef',
            'onboarding-signals': 'cloudflare:clef',
          },
        },
        evidenceRoot: '/tmp/argus-openapi-readiness',
      },
      agentJourneys: {
        vercel: { token: 'unused', teamId: 'unused', projectId: 'unused' },
        reportSecret: 'j'.repeat(48),
        publicUrl: 'https://api.example.com',
        anthropicApiKey: 'unused',
      },
      feedback: FEEDBACK,
      askAgentrail: {
        provider: 'anthropic',
        model: 'claude-haiku-5-5',
        apiKey: 'unused',
      },
      integrations: {
        tokenKey: Buffer.alloc(32, 1),
        webAppUrl: 'https://app.example.com',
        requestTimeoutMs: 1_000,
        slack: {
          clientId: 'unused',
          clientSecret: 'unused',
          signingSecret: 'unused',
        },
      },
    },
    database: database(),
    journeySandboxes: {
      start: () => Promise.reject(new Error('not called')),
      stop: () => Promise.reject(new Error('not called')),
    },
    authTenant: {
      accessTokenVerifier: {
        verifyAccessToken: () => Promise.reject(new Error('not called')),
      },
      externalAuth: createExternalAuthStub(),
      // Core's own sign-in routes, which a self-hosted deployment serves.
      localAuth: unusedLocalAuth,
      agentAuth: {
        resource: 'https://api.example.com/',
        authorizationServer: 'https://example.authkit.test/',
        authMdSourceUrl: 'https://example.authkit.test/auth.md',
        authMdTimeoutMs: 1_000,
      },
      mcp: {
        resource: 'https://mcp.test/mcp',
        readOnlyResource: 'https://mcp.test/mcp/readonly',
        authorizationServer: 'https://mcp.test',
        allowedOrigins: [],
        webAppUrl: 'http://localhost:3000',
        cliEnvironment: null,
        scope: 'mcp',
        ownServer: {
          signingJwk: signingJwk as never,
          cookieKeys: ['k'.repeat(32)],
          cliClientId: 'client_01OPENAPITEST',
        },
      },
    },
  });
}

describe('Public API description', () => {
  // Regenerate after an intended change to a public route:
  // pnpm --filter @agentrail/api exec vitest run test/openapi.integration.test.ts -u
  // Every Customer API operation names the API key scheme alone,
  // and says it can answer 429, since each is limited per key.
  it('documents the Customer API with the apiKeyAuth scheme and its rate limit', async () => {
    const app = await buildCompleteApp('local');
    const response = await app.inject({ method: 'GET', url: '/openapi.json' });
    const document = JSON.parse(response.body) as {
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<
        string,
        Record<
          string,
          {
            operationId: string;
            security?: Array<Record<string, string[]>>;
            responses: Record<string, { content?: unknown }>;
          }
        >
      >;
    };
    await app.close();
    expect(document.components.securitySchemes['apiKeyAuth']).toEqual({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'API Key',
    });
    const customer = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.entries(methods)
        .filter(([, operation]) => operation.operationId.startsWith('customer'))
        .map(([method, operation]) => ({
          name: `${method.toUpperCase()} ${path}`,
          operation,
        })),
    );
    expect(customer.map(({ name }) => name).sort()).toEqual([
      'DELETE /v1/scenarios/{scenarioId}',
      'GET /v1/executions',
      'GET /v1/executions/{executionId}',
      'GET /v1/executions/{executionId}/logs',
      'GET /v1/executions/{executionId}/result',
      'GET /v1/models',
      'GET /v1/scenarios',
      'GET /v1/scenarios/{scenarioId}',
      'GET /v1/starter-repositories',
      'GET /v1/workflows',
      'GET /v1/workflows/{workflowId}',
      'GET /v1/workspace',
      'PATCH /v1/scenarios/{scenarioId}',
      'POST /v1/executions',
      'POST /v1/scenarios',
      'POST /v1/scenarios/archive',
      'POST /v1/scenarios/bulk',
      'POST /v1/topics',
      'POST /v1/workflows',
    ]);
    for (const { name, operation } of customer) {
      expect(operation.security, name).toEqual([{ apiKeyAuth: [] }]);
      expect(operation.responses['429']?.content, name).toMatchObject({
        'application/json': {
          schema: { required: ['code', 'message', 'requestId'] },
        },
      });
    }
    // The other public operations never name the API key scheme.
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        if (operation.operationId.startsWith('customer')) continue;
        expect(
          operation.security ?? [],
          `${method.toUpperCase()} ${path}`,
        ).not.toContainEqual({ apiKeyAuth: [] });
      }
    }
  });

  it('matches the committed agentrail/apps/api/openapi.json', async () => {
    const app = await buildCompleteApp('local');
    const response = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(response.statusCode).toBe(200);
    const document = JSON.parse(response.body) as unknown;
    await expect(`${JSON.stringify(document, null, 2)}\n`).toMatchFileSnapshot(
      '../openapi.json',
    );
    await app.close();
  });

  // An agent reading the description resolves every reference in it, and a
  // single one that points nowhere makes it refuse the whole document (the
  // readiness scan's OpenAPI check did, for `#/components/schemas/schema0`).
  it('has no reference that points nowhere', () => {
    const document = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    ) as Record<string, unknown>;
    const dangling: string[] = [];
    const visit = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      const ref = (node as { $ref?: unknown }).$ref;
      if (typeof ref === 'string') {
        const target = ref
          .replace(/^#\//, '')
          .split('/')
          .reduce<unknown>(
            (at, part) =>
              typeof at === 'object' && at !== null
                ? (at as Record<string, unknown>)[
                    part.replaceAll('~1', '/').replaceAll('~0', '~')
                  ]
                : undefined,
            document,
          );
        if (!ref.startsWith('#/') || target === undefined) dangling.push(ref);
      }
      Object.values(node).forEach(visit);
    };
    visit(document);
    expect([...new Set(dangling)]).toEqual([]);
  });

  // The committed description covers only the modules buildCompleteApp
  // registers. A module left out of it would drop out of the description and,
  // with it, out of the agent tool coverage check, with every test passing.
  // A customer response carries what its screen shows, never an audit fact:
  // who did something, or when a record changed.
  // An auth-sync
  // operation (the object with an `operationId`) exposes the status times
  // the web app polls. The plugin list's Updated column shows the latest
  // plugin or release creation, a product timestamp derived at read time.
  it('returns no audit field in any customer response', () => {
    const AUDIT_FIELDS = new Set([
      'updatedAt',
      'statusChangedAt',
      'deletedAt',
      'createdBy',
      'updatedBy',
      'deletedBy',
      'endedBy',
      'requestedBy',
    ]);
    const pluginLists = new Set([
      'GET /v1/workspaces/{workspaceId}/plugins',
      'GET /v1/product-tour/plugins',
    ]);
    type Schema = {
      $ref?: string;
      properties?: Record<string, Schema>;
      items?: Schema;
      additionalProperties?: Schema | boolean;
      anyOf?: Schema[];
      oneOf?: Schema[];
      allOf?: Schema[];
    };
    const committed = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    ) as {
      components: { schemas: Record<string, Schema> };
      paths: Record<
        string,
        Record<
          string,
          {
            responses: Record<
              string,
              { content?: Record<string, { schema: Schema }> }
            >;
          }
        >
      >;
    };
    const found = new Set<string>();
    const visit = (schema: Schema, at: string, seen: Set<string>): void => {
      if (schema.$ref) {
        const name = schema.$ref.split('/').at(-1) ?? schema.$ref;
        if (seen.has(name)) return;
        const target = committed.components.schemas[name];
        if (target) visit(target, at, new Set([...seen, name]));
        return;
      }
      const operation = schema.properties?.operationId !== undefined;
      for (const [field, value] of Object.entries(schema.properties ?? {})) {
        const polled =
          operation && (field === 'updatedAt' || field === 'statusChangedAt');
        const pluginUpdated = field === 'updatedAt' && pluginLists.has(at);
        if (AUDIT_FIELDS.has(field) && !polled && !pluginUpdated)
          found.add(`${at}: ${field}`);
        visit(value, at, seen);
      }
      for (const child of [
        schema.items,
        typeof schema.additionalProperties === 'object'
          ? schema.additionalProperties
          : undefined,
        ...(schema.anyOf ?? []),
        ...(schema.oneOf ?? []),
        ...(schema.allOf ?? []),
      ]) {
        if (child) visit(child, at, seen);
      }
    };
    for (const [path, operations] of Object.entries(committed.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (!status.startsWith('2')) continue;
          for (const content of Object.values(response.content ?? {})) {
            visit(content.schema, `${method.toUpperCase()} ${path}`, new Set());
          }
        }
      }
    }
    expect(
      [...found],
      'drop the field from the response: its screen does not show it',
    ).toEqual([]);
  });

  it('includes every operation the route source declares', () => {
    const roots = [new URL('../src/modules/', import.meta.url)];
    const declared = new Set<string>();
    for (const modules of roots) {
      for (const file of readdirSync(modules, { recursive: true })) {
        if (!String(file).endsWith('.ts')) continue;
        const source = readFileSync(new URL(String(file), modules), 'utf8');
        for (const [, id] of source.matchAll(/operationId: '(\w+)'/g)) {
          if (id) declared.add(id);
        }
      }
    }
    const committed = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    ) as { paths: Record<string, Record<string, { operationId: string }>> };
    const described = new Set(
      Object.values(committed.paths).flatMap((path) =>
        Object.values(path).map((operation) => operation.operationId),
      ),
    );
    expect(
      [...declared].filter((id) => !described.has(id)),
      'register the module in buildCompleteApp, then regenerate agentrail/apps/api/openapi.json',
    ).toEqual([]);
  });

  it.each(['local', 'dev', 'test', 'prod'] as const)(
    'is served in %s with public paths only',
    async (appEnv) => {
      const app = await buildCompleteApp(appEnv);
      const response = await app.inject({
        method: 'GET',
        url: '/openapi.json',
      });
      expect(response.statusCode).toBe(200);
      const paths = Object.keys(
        (JSON.parse(response.body) as { paths: Record<string, unknown> }).paths,
      );
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.filter((path) => !isPublicApiPath(path))).toEqual([]);
      await app.close();
    },
  );

  it('refuses to start with a public route that lacks an operation ID or reuses one', async () => {
    const startWith = async (
      routes: { url: string; operationId?: string }[],
    ) => {
      const app = Fastify();
      await app.register(openapiPlugin, { appEnv: 'test' });
      // The shape every module's routes plugin has.
      await app.register((scope) => {
        for (const { url, operationId } of routes) {
          scope.get(
            url,
            {
              schema: operationId
                ? { operationId, summary: 'A route' }
                : { summary: 'A route' },
            },
            () => ({}),
          );
        }
        return Promise.resolve();
      });
      await app.ready();
      await app.close();
    };

    await expect(startWith([{ url: '/v1/things' }])).rejects.toThrow(
      'GET /v1/things is in the public API description and needs schema.operationId and schema.summary',
    );
    await expect(
      startWith([
        { url: '/v1/things', operationId: 'listThings' },
        { url: '/v1/other-things', operationId: 'listThings' },
      ]),
    ).rejects.toThrow('reuses operationId listThings');
    await expect(startWith([{ url: '/internal/things' }])).resolves.toBe(
      undefined,
    );
  });
});

describe('Every documented route', () => {
  // A body a client cannot have meant -- text where JSON belongs, JSON that is
  // empty, nothing at all -- is the client's mistake on every route, answered
  // before the route runs and never reported. A new route, or a new body
  // reader, that ends one of these as a 5xx fails here.
  it('answers an unreadable or absent body as a client mistake', async () => {
    const reported: unknown[] = [];
    const app = await buildCompleteApp('local', {
      captureException: (error) => {
        reported.push(error);
      },
      startCheckIn: () => 'check-in',
      checkIn: () => undefined,
      flush: () => Promise.resolve(true),
    });
    await app.ready();
    const document = app.swagger() as {
      paths: Record<string, Record<string, unknown>>;
    };
    const bodies = [
      {
        name: 'text that is not JSON',
        headers: { 'content-type': 'text/plain' },
        payload: 'not json',
      },
      {
        name: 'an empty JSON body',
        headers: { 'content-type': 'application/json' },
      },
      { name: 'no body at all', headers: {} },
    ];
    const answeredAsFailure: string[] = [];
    for (const [path, operations] of Object.entries(document.paths)) {
      // Inngest's own endpoint speaks Inngest's protocol: a PUT asks the SDK
      // to register with Inngest, and its answers are Inngest's. How it reads
      // a body is tested on its own (error-handler.integration.test.ts).
      if (path === '/api/inngest') continue;
      const url = path.replaceAll(
        /\{[^}]+\}/g,
        '00000000-0000-4000-8000-000000000000',
      );
      for (const method of Object.keys(operations)) {
        if (!['post', 'put', 'patch', 'delete'].includes(method)) continue;
        for (const body of bodies) {
          const response = await app.inject({
            method: method.toUpperCase() as 'POST',
            url,
            headers: body.headers,
            ...(body.payload === undefined ? {} : { payload: body.payload }),
          });
          const enveloped =
            response.statusCode < 400 ||
            (path === '/ingest/otlp/v1/traces' ||
            path === '/ingest/otlp/v1/logs'
              ? z
                  .object({ message: z.string().min(1) })
                  .safeParse(response.json()).success
              : publicErrorResponseSchema.safeParse(response.json()).success);
          if (response.statusCode >= 500 || !enveloped) {
            answeredAsFailure.push(
              `${method.toUpperCase()} ${path} with ${body.name}: ${String(response.statusCode)}`,
            );
          }
        }
      }
    }
    expect(answeredAsFailure).toEqual([]);
    expect(reported).toEqual([]);
    await app.close();
  });
});

describe("Core's API description", () => {
  // Fails if someone registers one of the hosted product's modules in Core
  // again: they are its extension's, and the
  // self-hosted API serves none of them.
  it("describes none of the hosted product's routes", () => {
    const committed = JSON.parse(
      readFileSync(new URL('../openapi.json', import.meta.url), 'utf8'),
    ) as { paths: Record<string, unknown> };
    const cloud = [
      '/v1/usage',
      '/v1/leaderboard',
      '/v1/me/invite-code',
      '/v1/me/invite-request',
      '/v1/trust/',
      '/actor-trust',
      '/hosting',
      '/admin',
      '/clickhouse-connections',
      '/raw-pipeline',
      '/journey-lab',
    ];
    const workspaceScoped =
      /^\/v1\/workspaces\/\{workspaceId\}\/(trust|hosting|plugins\/\{pluginId\}\/kit|trace-connections\/clickhouse)(\/|$)/;
    expect(
      Object.keys(committed.paths).filter(
        (path) =>
          cloud.some((prefix) => path.startsWith(prefix)) ||
          workspaceScoped.test(path),
      ),
    ).toEqual([]);
  });
});
