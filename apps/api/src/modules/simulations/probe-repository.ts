import { sql, type DatabaseExecutor } from '@agentrail/db';

/**
 * Kysely queries over `simulation_install_probes`: one probe
 * per CLI release, waiting, then running under one runner's lease, then
 * ended with the captures it produced or the installer's own words.
 *
 * Probes are platform data with no tenant (agentrail/packages/db/AGENTS.md), so a
 * runner -- which holds none -- claims, renews and ends one by its id.
 */

/** Why the sweep ended a probe nobody was renewing. */
export const PROBE_RUNNER_SILENT_CAUSE =
  "The probe's runner stopped answering.";

/**
 * How long a probe may wait unclaimed before the sweep ends it: the Brand
 * Vault capture round's silence buffer (`CAPTURE_SILENCE_BUFFER_SECONDS`).
 * Research waits for every probe to end, so a probe no runner host takes
 * would otherwise hold its research run open for good.
 */
export const PROBE_UNCLAIMED_SECONDS = 30 * 60;

/** Why the sweep ended a probe no runner took. */
export const PROBE_UNCLAIMED_CAUSE = `No runner took the probe for ${String(PROBE_UNCLAIMED_SECONDS / 60)} minutes, so it was ended.`;

/**
 * The oldest waiting probes, taken under a lease. `skip locked`, so two
 * runner hosts asking at once never take the same one.
 */
export function claimWaitingProbes(
  executor: DatabaseExecutor,
  input: {
    readonly runnerId: string;
    readonly limit: number;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
) {
  return executor
    .updateTable('simulation_install_probes')
    .set({
      state: 'running',
      runner_id: input.runnerId,
      lease_expires_at: input.leaseExpiresAt,
      updated_at: input.now,
    })
    .where(
      'id',
      'in',
      sql<string>`(
        select id from simulation_install_probes
        where state = 'waiting'
        order by created_at, id
        limit ${input.limit}
        for update skip locked
      )`,
    )
    .returning(['id', 'cli', 'install_command'])
    .execute();
}

/** The probes a runner host would hold a slot for now: waiting or running. */
export async function countRunnerProbes(executor: DatabaseExecutor) {
  return executor
    .selectFrom('simulation_install_probes')
    .select([
      sql<number>`(count(*) filter (where state = 'waiting'))::int`.as(
        'waiting',
      ),
      sql<number>`(count(*) filter (where state = 'running'))::int`.as(
        'running',
      ),
      sql<Date | null>`min(created_at) filter (where state = 'waiting')`.as(
        'oldest',
      ),
    ])
    .where('state', 'in', ['waiting', 'running'])
    .executeTakeFirstOrThrow();
}

/** A running probe, locked; none when it already ended. */
export function lockRunningProbe(executor: DatabaseExecutor, id: string) {
  return executor
    .selectFrom('simulation_install_probes')
    .select(['id', 'lease_expires_at'])
    .where('id', '=', id)
    .where('state', '=', 'running')
    .forUpdate()
    .executeTakeFirst();
}

export function extendProbeLease(
  executor: DatabaseExecutor,
  input: {
    readonly id: string;
    readonly leaseExpiresAt: Date;
    readonly now: Date;
  },
) {
  return executor
    .updateTable('simulation_install_probes')
    .set({ lease_expires_at: input.leaseExpiresAt, updated_at: input.now })
    .where('id', '=', input.id)
    .execute();
}

/** Ends a probe with its captures, or with a cause. */
export function endProbe(
  executor: DatabaseExecutor,
  input: {
    readonly id: string;
    readonly ending:
      { readonly captureIds: readonly string[] } | { readonly cause: string };
    readonly now: Date;
  },
) {
  return executor
    .updateTable('simulation_install_probes')
    .set({
      state: 'ended',
      runner_id: null,
      lease_expires_at: null,
      ...('captureIds' in input.ending
        ? { capture_ids: [...input.ending.captureIds] }
        : { failure_cause: input.ending.cause }),
      ended_at: input.now,
      updated_at: input.now,
    })
    .where('id', '=', input.id)
    .execute();
}

/** The release a probe installs, for its captures' addresses. */
export function findProbeRelease(executor: DatabaseExecutor, id: string) {
  return executor
    .selectFrom('simulation_install_probes')
    .select(['cli', 'version', 'install_command'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

/** Running probes whose lease ran out before `now`, oldest first. */
export function findExpiredProbes(
  executor: DatabaseExecutor,
  input: { readonly now: Date; readonly limit: number },
) {
  return executor
    .selectFrom('simulation_install_probes')
    .select('id')
    .where('state', '=', 'running')
    .where('lease_expires_at', '<', input.now)
    .orderBy('lease_expires_at')
    .limit(input.limit)
    .execute();
}

/**
 * Ends every probe still waiting longer than `PROBE_UNCLAIMED_SECONDS` after
 * it was asked for. One statement: a claim that locked a row first leaves it
 * running, and this re-checks `waiting` after the lock. Returns how many.
 */
/** A probe the sweep ended because no runner took it. */
export interface UnclaimedProbe {
  readonly id: string;
  readonly install_command: string;
}

export async function endUnclaimedProbes(
  executor: DatabaseExecutor,
  input: { readonly now: Date },
): Promise<UnclaimedProbe[]> {
  return await executor
    .updateTable('simulation_install_probes')
    .set({
      state: 'ended',
      failure_cause: PROBE_UNCLAIMED_CAUSE,
      ended_at: input.now,
      updated_at: input.now,
    })
    .where('state', '=', 'waiting')
    .where(
      'created_at',
      '<=',
      sql<Date>`${input.now}::timestamptz - make_interval(secs => ${PROBE_UNCLAIMED_SECONDS})`,
    )
    .returning(['id', 'install_command'])
    .execute();
}

/**
 * Reuse work in flight, captures and real installation failures. A runner
 * outage is retryable. Replace the id and clock together so old reports
 * cannot end a new attempt, and concurrent requests share that attempt.
 */
export async function insertOrFindProbes(
  executor: DatabaseExecutor,
  releases: readonly {
    readonly cli: string;
    readonly version: string;
    readonly installCommand: string;
  }[],
) {
  if (releases.length === 0) return [];
  await executor
    .insertInto('simulation_install_probes')
    .values(
      releases.map((release) => ({
        cli: release.cli,
        version: release.version,
        install_command: release.installCommand,
        state: 'waiting' as const,
      })),
    )
    .onConflict((conflict) =>
      conflict
        .columns(['install_command', 'version'])
        .doUpdateSet({
          id: sql<string>`excluded.id`,
          cli: sql<string>`excluded.cli`,
          state: 'waiting',
          failure_cause: null,
          ended_at: null,
          created_at: sql<Date>`excluded.created_at`,
          updated_at: sql<Date>`excluded.updated_at`,
        })
        .where('simulation_install_probes.state', '=', 'ended')
        .where('simulation_install_probes.failure_cause', 'in', [
          PROBE_UNCLAIMED_CAUSE,
          PROBE_RUNNER_SILENT_CAUSE,
        ]),
    )
    .execute();
  return findProbesOfReleases(executor, releases);
}

/** Each asked release's probe, as it stands now. */
export function findProbesOfReleases(
  executor: DatabaseExecutor,
  releases: readonly {
    readonly probeId?: string;
    readonly version: string;
    readonly installCommand: string;
  }[],
) {
  return executor
    .selectFrom('simulation_install_probes')
    .select(['id', 'cli', 'state', 'capture_ids', 'install_command', 'version'])
    .where((eb) =>
      eb.or(
        releases.map((release) =>
          release.probeId
            ? eb('id', '=', release.probeId)
            : eb.and([
                eb('install_command', '=', release.installCommand),
                eb('version', '=', release.version),
              ]),
        ),
      ),
    )
    .execute();
}

/** The captures a probe kept, one per `--help` output. */
export function findProbeCaptures(
  executor: DatabaseExecutor,
  ids: readonly string[],
) {
  if (ids.length === 0) return Promise.resolve([]);
  return executor
    .selectFrom('brand_captures')
    .select(['id', 'url', 'final_url', 'sha256'])
    .where('id', 'in', ids)
    .orderBy('url')
    .execute();
}
