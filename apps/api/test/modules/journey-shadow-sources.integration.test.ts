import { expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

import { verifyJourneyShadowSources } from '../../src/modules/journey-ingest/shadow-service.js';
import { insertSource } from '../../src/modules/journey-ingest/repository.js';
import { storedSecret } from '../../src/modules/journey-ingest/service.js';
import {
  insertActiveOrganizationGraph,
  workspaceBuilder,
} from '../support/auth-tenancy-builders.js';
import { withApiDatabaseTestFixture } from '../support/database.js';

it('refuses a revoked, wrong-kind, same-workspace or mismatched-key shadow source before capture starts', async () => {
  await withApiDatabaseTestFixture(async ({ runtime }) => {
    const graph = await insertActiveOrganizationGraph(runtime.db);
    const workspace = await workspaceBuilder({
      orgId: graph.organization.id,
      createdBy: graph.user.id,
    }).insert(runtime.db);
    const canonical = {
      secret: 'ajs_synthetic_canonical',
      hashKey: graph.workspace.hash_key,
    };
    const shadow = {
      secret: 'ajs_synthetic_shadow',
      hashKey: workspace.hash_key,
    };
    const source = async (
      workspaceId: string,
      secret: string,
      kind: 'node' | 'edge',
    ) =>
      insertSource(runtime.db, {
        orgId: graph.organization.id,
        workspaceId,
        kind,
        label: 'Synthetic shadow preflight',
        ...storedSecret(kind, secret),
        createdBy: graph.user.id,
        now: new Date(),
      });
    await source(graph.workspace.id, canonical.secret, 'node');
    const live = await source(workspace.id, shadow.secret, 'node');
    await verifyJourneyShadowSources(runtime.db, canonical, shadow);
    await expect(
      buildApp({
        config: {
          appEnv: 'test',
          host: '127.0.0.1',
          port: 0,
          corsAllowedOrigins: [],
          database: {
            connectionString: 'postgresql://unused',
            maxConnections: 1,
            connectionTimeoutMs: 1000,
            idleTimeoutMs: 1000,
          },
          journeyRecorder: {
            ...canonical,
            endpoint: 'http://127.0.0.1',
            firstPartySecret: 'f'.repeat(32),
            shadow: {
              ...shadow,
              endpoint: 'http://127.0.0.1/ingest/otlp',
              intervalMs: 60000,
              hashKey: 'wrong-key',
            },
          },
        },
        database: { ...runtime, close: () => Promise.resolve() },
      }),
    ).rejects.toThrow('JOURNEY_SHADOW_HASH_KEY');
    await expect(
      verifyJourneyShadowSources(runtime.db, canonical, {
        ...shadow,
        secret: 'ajs_missing',
      }),
    ).rejects.toThrow('JOURNEY_SHADOW_SECRET');
    await expect(
      verifyJourneyShadowSources(runtime.db, canonical, {
        ...shadow,
        hashKey: 'wrong-key',
      }),
    ).rejects.toThrow('JOURNEY_SHADOW_HASH_KEY');
    await expect(
      verifyJourneyShadowSources(
        runtime.db,
        { ...canonical, hashKey: 'wrong-key' },
        shadow,
      ),
    ).rejects.toThrow('JOURNEY_RECORDER_HASH_KEY');
    await source(graph.workspace.id, 'ajs_same_workspace', 'node');
    await expect(
      verifyJourneyShadowSources(runtime.db, canonical, {
        ...canonical,
        secret: 'ajs_same_workspace',
      }),
    ).rejects.toThrow('separate workspace');
    await source(workspace.id, 'ajs_wrong_kind', 'edge');
    await expect(
      verifyJourneyShadowSources(runtime.db, canonical, {
        ...shadow,
        secret: 'ajs_wrong_kind',
      }),
    ).rejects.toThrow('node source');
    await runtime.db
      .updateTable('journey_sources')
      .set({ revoked_at: new Date(), revoked_by: graph.user.id })
      .where('org_id', '=', graph.organization.id)
      .where('workspace_id', '=', workspace.id)
      .where('id', '=', live.id)
      .execute();
    await expect(
      verifyJourneyShadowSources(runtime.db, canonical, shadow),
    ).rejects.toThrow('JOURNEY_SHADOW_SECRET');
  });
});
