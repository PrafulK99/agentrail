import { sql, type DatabaseExecutor } from '@agentrail/db';

/**
 * Kysely queries over the build state each starter repository carries: the
 * prepared image a run starts from, and the build that keeps it current.
 *
 * A starter is queued, then building under one runner's lease, then back to
 * idle with a new image or a failure. `preparation_must_build` says whether a
 * build may stop early when the ref still names the image's commit: the
 * twice-weekly check may, while a changed starter or a new base image may not.
 *
 * Starters are platform data with no tenant, so a runner -- which holds none
 * -- claims, renews and ends a build by the build's own server-minted id.
 */

/** The columns that drop a build in progress and queue a new one. */
function queuedForBuild(now: Date) {
  return {
    preparation_state: 'queued' as const,
    preparation_must_build: true,
    preparation_id: null,
    runner_id: null,
    lease_expires_at: null,
    updated_at: now,
  };
}

/**
 * Queue a build of a starter just registered, or whose URL, ref or setup
 * command changed. A build already running for it finishes into nothing: its
 * id no longer matches, so its report is refused.
 */
export function queueStarterBuild(
  executor: DatabaseExecutor,
  input: { id: string; now: Date },
) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set(queuedForBuild(input.now))
    .where('id', '=', input.id)
    .execute();
}

/** A new base image: every live starter must be built again on it. */
export function queueEveryStarterBuild(executor: DatabaseExecutor, now: Date) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set(queuedForBuild(now))
    .where('deleted_at', 'is', null)
    .execute();
}

/**
 * The twice-weekly check: queue every idle live starter, so a runner resolves
 * its ref and builds only if the commit moved. One already queued or building
 * is left alone, and so is its demand to build.
 */
export function queueEveryStarterCheck(executor: DatabaseExecutor, now: Date) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set({ preparation_state: 'queued', updated_at: now })
    .where('deleted_at', 'is', null)
    .where('preparation_state', 'is', null)
    .execute();
}

/**
 * The oldest queued builds, taken under a lease with a fresh build id. `skip
 * locked`, so two runner hosts asking at once never take the same one.
 */
export function claimQueuedBuilds(
  executor: DatabaseExecutor,
  input: {
    runnerId: string;
    limit: number;
    leaseExpiresAt: Date;
    now: Date;
  },
) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set({
      preparation_state: 'building',
      preparation_id: sql<string>`uuidv7()`,
      runner_id: input.runnerId,
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
    })
    .where('id', 'in', (eb) =>
      eb
        .selectFrom('simulation_starter_repositories')
        .select('id')
        .where('preparation_state', '=', 'queued')
        .where('deleted_at', 'is', null)
        .orderBy('updated_at')
        .orderBy('id')
        .limit(input.limit)
        .forUpdate()
        .skipLocked(),
    )
    .returning(['preparation_id', 'url', 'ref', 'setup_command'])
    .$narrowType<{ preparation_id: string }>()
    .execute();
}

/** The builds a runner host would hold a slot for now: queued or building. */
export async function countRunnerBuilds(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select([
      sql<number>`(count(*) filter (where preparation_state = 'queued'))::int`.as(
        'waiting',
      ),
      sql<number>`(count(*) filter (where preparation_state = 'building'))::int`.as(
        'running',
      ),
      sql<Date | null>`min(updated_at) filter (where preparation_state = 'queued')`.as(
        'oldest',
      ),
    ])
    .where('preparation_state', 'in', ['queued', 'building'])
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}

/** The starter a build id belongs to, locked, if that build is current. */
export function lockBuild(executor: DatabaseExecutor, preparationId: string) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select([
      'id',
      'prepared_commit',
      'preparation_must_build',
      'lease_expires_at',
    ])
    .where('preparation_id', '=', preparationId)
    .where('preparation_state', '=', 'building')
    .forUpdate()
    .executeTakeFirst();
}

export function extendBuildLease(
  executor: DatabaseExecutor,
  input: { id: string; leaseExpiresAt: Date },
) {
  return executor
    .updateTable('simulation_starter_repositories')
    .set({ lease_expires_at: input.leaseExpiresAt })
    .where('id', '=', input.id)
    .execute();
}

export type BuildEnding =
  /** The ref still names the image's commit; the image stays. */
  | { readonly outcome: 'unchanged' }
  | {
      readonly outcome: 'built';
      readonly commit: string;
      readonly imageReference: string;
      readonly imageDigest: string;
    }
  /** The previous image, if any, stays: only the failure is written. */
  | { readonly outcome: 'failed' };

/** Ends the current build of a starter. The caller holds its lock. */
export function endBuild(
  executor: DatabaseExecutor,
  input: { id: string; ending: BuildEnding; now: Date },
) {
  const { ending } = input;
  return executor
    .updateTable('simulation_starter_repositories')
    .set({
      preparation_state: null,
      preparation_id: null,
      runner_id: null,
      lease_expires_at: null,
      ...(ending.outcome === 'failed'
        ? { preparation_failed_at: input.now }
        : { preparation_must_build: false, preparation_failed_at: null }),
      ...(ending.outcome === 'built'
        ? {
            prepared_image_reference: ending.imageReference,
            prepared_image_digest: ending.imageDigest,
            prepared_commit: ending.commit,
            prepared_at: input.now,
          }
        : {}),
    })
    .where('id', '=', input.id)
    .execute();
}

/** Builds whose holder stopped renewing. */
export function findExpiredBuilds(
  executor: DatabaseExecutor,
  input: { now: Date; limit: number },
) {
  return executor
    .selectFrom('simulation_starter_repositories')
    .select(['preparation_id'])
    .where('preparation_state', '=', 'building')
    .where('lease_expires_at', '<', input.now)
    .$narrowType<{ preparation_id: string }>()
    .orderBy('lease_expires_at')
    .limit(input.limit)
    .execute();
}
