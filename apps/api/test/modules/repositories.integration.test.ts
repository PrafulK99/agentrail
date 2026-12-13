import type { StarterRepositoryPage } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import type { AuthTenantDependencies } from '../../src/modules/routes.js';
import type { ApiConfig } from '../../src/plugins/config.js';
import { insertActiveOrganizationGraph } from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import { createExternalAuthStub } from '../support/external-auth.js';
import {
  insertStarter,
  markStarterBuilt,
  seededStarter,
} from '../support/simulation-builders.js';

/** Our starter repositories as any member reads them. */

const NOW = new Date('2026-10-04T10:00:00.000Z');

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
};

describe('starter repositories', () => {
  it('says whether each starter can start a run, and never says how it is set up', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const graph = await insertActiveOrganizationGraph(runtime.db);
      // Built, then queued again behind its image: it can still run.
      const nextjs = await markStarterBuilt(runtime.db, {
        id: (await seededStarter(runtime.db)).id,
      });
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ preparation_state: 'queued', setup_command: 'npm ci' })
        .where('id', '=', nextjs.id)
        .execute();
      const building = await insertStarter(runtime.db, 'building');
      const failed = await insertStarter(runtime.db, 'failed');
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ preparation_state: null, preparation_failed_at: NOW })
        .where('id', '=', failed.id)
        .execute();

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
              externalAuthSessionId: 'session-starters-test',
              tokenId: 'token-starters-test',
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

      const listed = await app.inject({
        method: 'GET',
        url: '/v1/simulation-starter-repositories',
        headers: { authorization: 'Bearer test-access-token' },
      });
      expect(listed.statusCode, listed.body).toBe(200);
      const items = listed.json<{ items: Record<string, unknown>[] }>().items;
      expect(items.map((item) => ({ id: item.id, state: item.state }))).toEqual(
        [
          { id: nextjs.id, state: 'ready' },
          { id: building.id, state: 'preparing' },
          { id: failed.id, state: 'failed' },
        ],
      );
      expect(items.every((item) => !('setupCommand' in item))).toBe(true);

      // Paged by number. Fails if the count stops leaving out a retired
      // starter the rows hide (a total of 4), or the order loses its
      // tie-break on id: starters registered in one instant would repeat.
      const retired = await insertStarter(runtime.db, 'retired');
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ deleted_at: NOW })
        .where('id', '=', retired.id)
        .execute();
      await runtime.db
        .updateTable('simulation_starter_repositories')
        .set({ created_at: NOW })
        .execute();
      const pages = await Promise.all(
        [1, 2, 3].map(async (page) => {
          const response = await app.inject({
            method: 'GET',
            url: `/v1/simulation-starter-repositories?pageSize=2&page=${page}`,
            headers: { authorization: 'Bearer test-access-token' },
          });
          expect(response.statusCode, response.body).toBe(200);
          return response.json<StarterRepositoryPage>();
        }),
      );
      expect(pages.map((page) => page.total)).toEqual([3, 3, 3]);
      expect(pages.map((page) => page.items.length)).toEqual([2, 1, 0]);
      expect(
        new Set(pages.flatMap((page) => page.items.map((item) => item.id))),
      ).toEqual(new Set([nextjs.id, building.id, failed.id]));

      await app.close();
    });
  }, 120_000);
});
