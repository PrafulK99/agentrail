import type {
  SimulationLeaseResponse,
  SimulationPreparationAssignment,
  SimulationPreparationHeartbeat,
  SimulationPreparationReport,
  SimulationPreparationReportResponse,
  SimulationPreparationResolved,
  SimulationPreparationResolvedResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import {
  claimQueuedBuilds,
  endBuild,
  extendBuildLease,
  findExpiredBuilds,
  lockBuild,
  queueEveryStarterCheck,
} from './preparation-repository.js';

/**
 * Building repositories' prepared images, as work a runner host claims.
 *
 * A build is handed out under a lease, like a run, and for the same reason:
 * nothing assigns work, so a host that asks gets some, and a host that dies
 * mid-build leaves a lease the sweep closes. Each build gets its own id when
 * it is claimed. Editing the repository, or a new base image, queues a new
 * build and drops that id, so a build that no longer describes the
 * repository finishes into a refused report rather than overwriting its image.
 *
 * The runner says which commit the ref resolved to before it clones anything.
 * A build queued by the twice-weekly check ends there when the commit has not
 * moved; one queued by an edit or a new base image builds regardless.
 */

export interface SimulationPreparationDependencies {
  readonly database: DatabaseRuntime['db'];
  /** The same lease runs get: a claim or a heartbeat buys this long. */
  readonly leaseSeconds: number;
  /** How many expired leases one sweep closes. Bounds the job, not the queue. */
  readonly sweepBatchSize?: number;
  readonly now?: () => Date;
}

export interface SimulationPreparationService {
  claim(input: {
    runnerId: string;
    capacity: number;
  }): Promise<SimulationPreparationAssignment[]>;
  resolved(
    input: SimulationPreparationResolved,
  ): Promise<SimulationPreparationResolvedResponse>;
  heartbeat(
    input: SimulationPreparationHeartbeat,
  ): Promise<SimulationLeaseResponse>;
  report(
    input: SimulationPreparationReport,
  ): Promise<SimulationPreparationReportResponse>;
  /** Closes builds nobody is renewing. Returns how many it closed. */
  expireDeadLeases(): Promise<number>;
  /** Queues every idle starter to be checked for a new commit. */
  checkEveryRepository(): Promise<void>;
}

export function createSimulationPreparationService(
  deps: SimulationPreparationDependencies,
): SimulationPreparationService {
  const now = deps.now ?? (() => new Date());
  const sweepBatchSize = deps.sweepBatchSize ?? 100;
  const leaseFrom = (at: Date): Date =>
    new Date(at.getTime() + deps.leaseSeconds * 1000);

  return {
    claim: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const at = now();
        const leaseExpiresAt = leaseFrom(at);
        const claimed = await claimQueuedBuilds(transaction, {
          runnerId: input.runnerId,
          limit: input.capacity,
          leaseExpiresAt,
          now: at,
        });
        return claimed.map((build) => ({
          preparationId: build.preparation_id,
          url: build.url,
          ref: build.ref,
          ...(build.setup_command === null
            ? {}
            : { setupCommand: build.setup_command }),
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        }));
      }),

    resolved: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const build = await lockBuild(transaction, input.preparationId);
        if (!build) return { kind: 'lost' as const };
        if (
          build.preparation_must_build ||
          build.prepared_commit !== input.commit
        ) {
          return { kind: 'build' as const };
        }
        await endBuild(transaction, {
          id: build.id,
          ending: { outcome: 'unchanged' },
          now: now(),
        });
        return { kind: 'unchanged' as const };
      }),

    heartbeat: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const build = await lockBuild(transaction, input.preparationId);
        if (!build) return { kind: 'lost' as const };
        const leaseExpiresAt = leaseFrom(now());
        await extendBuildLease(transaction, {
          id: build.id,
          leaseExpiresAt,
        });
        return {
          kind: 'held' as const,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        };
      }),

    report: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const build = await lockBuild(transaction, input.preparationId);
        if (!build) return { kind: 'lost' as const };
        await endBuild(transaction, {
          id: build.id,
          ending:
            input.outcome === 'built'
              ? {
                  outcome: 'built',
                  commit: input.commit,
                  imageReference: input.imageReference,
                  imageDigest: input.imageDigest,
                }
              : { outcome: 'failed' },
          now: now(),
        });
        return { kind: 'recorded' as const };
      }),

    async expireDeadLeases() {
      const expired = await findExpiredBuilds(deps.database, {
        now: now(),
        limit: sweepBatchSize,
      });

      let closed = 0;
      for (const { preparation_id } of expired) {
        // One transaction each, as the run sweep does, so a row that cannot
        // be closed stops itself and nothing else.
        // eslint-disable-next-line no-await-in-loop
        closed += await deps.database
          .transaction()
          .execute(async (transaction) => {
            const build = await lockBuild(transaction, preparation_id);
            // Renewed or ended between the read and this lock.
            if (!build?.lease_expires_at || build.lease_expires_at >= now()) {
              return 0;
            }
            await endBuild(transaction, {
              id: build.id,
              ending: { outcome: 'failed' },
              now: now(),
            });
            return 1;
          });
      }
      return closed;
    },

    checkEveryRepository() {
      return deps.database.transaction().execute(async (transaction) => {
        await queueEveryStarterCheck(transaction, now());
      });
    },
  };
}
