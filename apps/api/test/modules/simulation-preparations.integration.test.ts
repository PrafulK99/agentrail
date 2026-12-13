import type { DatabaseRuntime } from '@agentrail/db';
import { describe, expect, it } from 'vitest';

import { createStarterService } from '../../src/modules/repositories/starter-service.js';
import { queueStarterBuild } from '../../src/modules/simulations/preparation-repository.js';
import { createSimulationPreparationService } from '../../src/modules/simulations/preparation-service.js';
import { withApiDatabaseTestFixture } from '../support/database.js';
import {
  markStarterBuilt,
  seededStarter,
} from '../support/simulation-builders.js';

/**
 * Building starters' prepared images as work a runner claims, against a real
 * database: which builds may stop early, which build a report belongs to,
 * and what a failure leaves behind.
 */

const AT = new Date('2026-10-04T10:00:00.000Z');
const BUILT_COMMIT = 'a'.repeat(40);
const NEW_COMMIT = 'e'.repeat(40);

function serviceAt(runtime: DatabaseRuntime, at: Date) {
  return createSimulationPreparationService({
    database: runtime.db,
    leaseSeconds: 60,
    now: () => at,
  });
}

/** The seeded starter, built at `BUILT_COMMIT`. */
async function builtStarter(runtime: DatabaseRuntime) {
  return markStarterBuilt(runtime.db, {
    id: (await seededStarter(runtime.db)).id,
    commit: BUILT_COMMIT,
  });
}

describe('building prepared starter images', () => {
  it('lets the twice-weekly check stop when the commit has not moved, but builds after a new base', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const starter = await builtStarter(runtime);
      const service = serviceAt(runtime, AT);

      await service.checkEveryRepository();
      const [checked] = await service.claim({ runnerId: 'r', capacity: 1 });
      expect(
        await service.resolved({
          runnerId: 'r',
          preparationId: checked!.preparationId,
          commit: BUILT_COMMIT,
        }),
      ).toEqual({ kind: 'unchanged' });
      expect(await seededStarter(runtime.db)).toMatchObject({
        preparation_state: null,
        prepared_image_digest: starter.prepared_image_digest,
      });

      // A new base image: the same commit must be built again on it.
      await createStarterService({
        database: runtime.db,
        now: () => AT,
      }).rebuildAll();
      // The check that follows does not take that demand away.
      await service.checkEveryRepository();
      const [rebuilt] = await service.claim({ runnerId: 'r', capacity: 1 });
      expect(
        await service.resolved({
          runnerId: 'r',
          preparationId: rebuilt!.preparationId,
          commit: BUILT_COMMIT,
        }),
      ).toEqual({ kind: 'build' });
    });
  }, 120_000);

  it('refuses the report of a build the starter was changed away from, and keeps the old image when a build fails', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      const starter = await builtStarter(runtime);
      const service = serviceAt(runtime, AT);
      await queueStarterBuild(runtime.db, { id: starter.id, now: AT });
      const [stale] = await service.claim({ runnerId: 'r', capacity: 1 });

      // Changed while that build ran, and the new build already taken: the
      // first build's id is no longer the starter's.
      await queueStarterBuild(runtime.db, { id: starter.id, now: AT });
      const [current] = await service.claim({ runnerId: 'r', capacity: 1 });
      expect(
        await service.report({
          runnerId: 'r',
          preparationId: stale!.preparationId,
          outcome: 'built',
          commit: NEW_COMMIT,
          imageReference: 'registry.test/argus/prepared-repositories',
          imageDigest: `sha256:${'f'.repeat(64)}`,
        }),
      ).toEqual({ kind: 'lost' });
      expect(
        await service.heartbeat({
          runnerId: 'r',
          preparationId: stale!.preparationId,
        }),
      ).toEqual({ kind: 'lost' });

      expect(
        await service.report({
          runnerId: 'r',
          preparationId: current!.preparationId,
          outcome: 'failed',
        }),
      ).toEqual({ kind: 'recorded' });
      expect(await seededStarter(runtime.db)).toMatchObject({
        preparation_state: null,
        preparation_failed_at: AT,
        prepared_commit: BUILT_COMMIT,
        prepared_image_digest: starter.prepared_image_digest,
      });
    });
  }, 120_000);

  it('closes a build whose runner stopped renewing it', async () => {
    await withApiDatabaseTestFixture(async ({ runtime }) => {
      // The seeded starter is queued for its first build.
      await serviceAt(runtime, AT).claim({ runnerId: 'r', capacity: 1 });

      const later = new Date(AT.getTime() + 61_000);
      expect(await serviceAt(runtime, later).expireDeadLeases()).toBe(1);
      expect(await seededStarter(runtime.db)).toMatchObject({
        preparation_state: null,
        preparation_failed_at: later,
      });
    });
  }, 120_000);
});
