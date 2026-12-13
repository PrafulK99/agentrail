import type { DatabaseRuntime } from '@agentrail/db';
import { expect } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { ApiExtension } from '../../src/extensions/api-extension.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import type { insertActiveOrganizationGraph } from './auth-tenancy-builders.js';
import { createExternalAuthStub } from './external-auth.js';

// The feedback module's tests: an app with the feedback hostname configured,
// a clock and a signed-in person each test can change, and helpers for the
// requests every feedback test makes.

export const NOW = new Date('2026-10-09T12:00:00.000Z');
export const HOUR_MS = 3_600_000;
export const AUTHORIZATION = { authorization: 'Bearer test-access-token' };
export const FEEDBACK_HOST = 'feedback.test';
export const API_HOST = 'api.test';
// What the load balancer connects from; the client is the address it appends.
export const LOAD_BALANCER = '10.0.0.2';
/** The admin panel's secret, for the tests that act as an operator. */
export const ADMIN_SECRET = 'an-admin-panel-secret-long-enough-for-an-hmac-01';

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
  feedback: { publicUrl: `https://${FEEDBACK_HOST}`, host: FEEDBACK_HOST },
  admin: { secret: ADMIN_SECRET },
};

type Graph = Awaited<ReturnType<typeof insertActiveOrganizationGraph>>;

export function principalOf(
  graph: Graph,
  userExternalAuthId = graph.user.external_auth_id,
): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: userExternalAuthId },
    authority: { externalAuthUserId: userExternalAuthId },
    externalAuthOrgId: graph.organization.external_auth_id!,
    externalAuthSessionId: 'session-feedback-test',
    tokenId: 'token-feedback-test',
    issuedAt: new Date('2026-10-09T11:00:00.000Z'),
    expiresAt: new Date('2026-10-09T13:00:00.000Z'),
  };
}

/**
 * Marks a workspace's Setup done, as it is for any workspace whose Admins
 * create feedback projects.
 */
export async function setupDone(runtime: DatabaseRuntime, workspaceId: string) {
  const workspace = await runtime.db
    .selectFrom('workspaces')
    .select(['org_id', 'created_by'])
    .where('id', '=', workspaceId)
    .executeTakeFirstOrThrow();
  await runtime.db
    .insertInto('onboarding')
    .values({
      org_id: workspace.org_id,
      workspace_id: workspaceId,
      step: 'done',
      started_by: workspace.created_by,
    })
    .onConflict((conflict) =>
      conflict.columns(['org_id', 'workspace_id']).doNothing(),
    )
    .execute();
}

function databaseWithoutClose(runtime: DatabaseRuntime): DatabaseRuntime {
  return { ...runtime, close: () => Promise.resolve() };
}

/**
 * The app with a clock and a signed-in person each test can change, and the
 * extensions a hosted product's test adds (its admin panel's routes).
 */
export async function feedbackApp(
  runtime: DatabaseRuntime,
  signedIn: Graph,
  extensions: readonly ApiExtension[] = [],
) {
  const state = { now: NOW, principal: principalOf(signedIn) };
  const authTenant: AuthTenantDependencies = {
    accessTokenVerifier: {
      verifyAccessToken: () => Promise.resolve(state.principal),
    },
    externalAuth: createExternalAuthStub(),
    now: () => state.now,
  };
  const app = await buildApp({
    extensions,
    config,
    database: databaseWithoutClose(runtime),
    authTenant,
  });

  async function createProject(
    workspaceId: string,
    body: Record<string, unknown>,
  ) {
    await setupDone(runtime, workspaceId);
    return app.inject({
      method: 'POST',
      url: `/v1/workspaces/${workspaceId}/feedback-projects`,
      headers: { ...AUTHORIZATION, host: API_HOST },
      payload: body,
    });
  }

  async function project(workspaceId: string, slug: string) {
    const response = await createProject(workspaceId, { slug, name: 'Acme' });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string; slug: string }>();
  }

  function submit(
    slug: string,
    body: Record<string, unknown>,
    forwardedFor = '203.0.113.1',
  ) {
    return app.inject({
      method: 'POST',
      url: `/v1/feedback/${slug}/reports`,
      remoteAddress: LOAD_BALANCER,
      headers: { host: FEEDBACK_HOST, 'x-forwarded-for': forwardedFor },
      payload: body,
    });
  }

  return { app, state, createProject, project, submit };
}

export function reportRows(runtime: DatabaseRuntime, projectId: string) {
  return runtime.db
    .selectFrom('feedback_reports')
    .selectAll()
    .where('project_id', '=', projectId)
    .orderBy('created_at')
    .execute();
}

export const REPORT = {
  observation: 'I found CSV export but could not find PDF export.',
  goal: 'Export a report as PDF',
  outcome: 'blocked',
  reference: 'export_report',
  surface: 'mcp',
} as const;
