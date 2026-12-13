import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import type { AuthenticatedPrincipal } from '../../src/ports/external-auth-access-token.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';

/**
 * A workspace's simulation settings at the HTTP boundary: who may read and
 * change them, and that they stay inside their organization.
 */

const NOW = new Date('2026-10-05T10:00:00.000Z');
const AUTHORIZATION = { authorization: 'Bearer test-access-token' };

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
    runTokenSecret: 'a-secret-long-enough-for-an-hmac-0123456789',
    runnerSecret: 'another-secret-long-enough-for-an-hmac-0123',
    testCredentialKey: Buffer.alloc(32, 7),
    gatewayBaseUrl: 'http://gateway.test:3002',
    recordRoot: '/tmp/argus/records-unused-by-this-test',
    recordStorageProfile: 'local',
  },
};

function principal(input: {
  externalAuthUserId: string;
  externalAuthOrgId: string;
}): AuthenticatedPrincipal {
  return {
    mode: 'direct_user',
    caller: { type: 'user', externalAuthUserId: input.externalAuthUserId },
    authority: { externalAuthUserId: input.externalAuthUserId },
    externalAuthOrgId: input.externalAuthOrgId,
    externalAuthSessionId: 'session-simulation-settings',
    tokenId: 'token-simulation-settings',
    issuedAt: new Date('2026-10-05T09:00:00.000Z'),
    expiresAt: new Date('2026-10-05T11:00:00.000Z'),
  };
}

describe('simulation settings', () => {
  it('reads the defaults, lets an Admin change them, refuses a member, and stays in its organization', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-settings-user',
        orgExternalAuthId: 'external-settings-org',
      });
      const other = await insertActiveOrganizationGraph(runtime.db, {
        userExternalAuthId: 'external-settings-other-user',
        orgExternalAuthId: 'external-settings-other-org',
      });
      const authTenant: AuthTenantDependencies = {
        accessTokenVerifier: {
          verifyAccessToken: () =>
            Promise.resolve(
              principal({
                externalAuthUserId: graph.user.external_auth_id,
                externalAuthOrgId: graph.organization.external_auth_id ?? '',
              }),
            ),
        },
        externalAuth: createExternalAuthStub(),
        now: () => NOW,
      };
      const app = await buildApp({
        config,
        database: { ...runtime, close: () => Promise.resolve() },
        authTenant,
      });
      const send = (
        method: 'GET' | 'PATCH',
        workspaceId: string,
        payload?: Record<string, unknown>,
      ) =>
        app.inject({
          method,
          url: `/v1/workspaces/${workspaceId}/simulations/settings`,
          headers: AUTHORIZATION,
          ...(payload === undefined ? {} : { payload }),
        });
      const asRole = (role: 'admin' | 'member') =>
        runtime.db
          .updateTable('organization_memberships')
          .set({ role })
          .where('id', '=', graph.membership.id)
          .execute();

      const before = await send('GET', graph.workspace.id);
      expect(before.statusCode, before.body).toBe(200);
      expect(before.json()).toEqual({ samples: 1, cadence: 'daily' });

      const changed = await send('PATCH', graph.workspace.id, { samples: 3 });
      expect(changed.statusCode, changed.body).toBe(200);
      expect(changed.json()).toEqual({ samples: 3, cadence: 'daily' });
      const audited = await runtime.db
        .selectFrom('audit_events')
        .select(['resource_id', 'metadata'])
        .where('action', '=', 'simulation_settings.updated')
        .execute();
      expect(audited).toEqual([
        {
          resource_id: graph.workspace.id,
          metadata: expect.objectContaining({
            workspaceId: graph.workspace.id,
            samples: 3,
            cadence: 'daily',
          }) as unknown,
        },
      ]);

      await asRole('member');
      const read = await send('GET', graph.workspace.id);
      expect(read.json()).toEqual({ samples: 3, cadence: 'daily' });
      const refused = await send('PATCH', graph.workspace.id, {
        cadence: 'weekly',
      });
      expect(refused.statusCode, refused.body).toBe(403);
      await asRole('admin');

      for (const method of ['GET', 'PATCH'] as const) {
        const elsewhere = await send(
          method,
          other.workspace.id,
          method === 'PATCH' ? { samples: 2 } : undefined,
        );
        expect(elsewhere.statusCode, elsewhere.body).toBe(404);
      }
    });
  }, 120_000);
});
