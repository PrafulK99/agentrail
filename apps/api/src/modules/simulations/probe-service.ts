import { createHash } from 'node:crypto';

import type {
  SimulationLeaseResponse,
  SimulationProbeAssignment,
  SimulationProbeHeartbeat,
  SimulationProbeReport,
  SimulationProbeReportResponse,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';

import type { BlobStore } from '@agentrail/blob-storage';

import {
  captureKey,
  insertCaptures,
  PROBE_REPORTED,
  writeBlobOnce,
} from '../brand-vaults/index.js';
import { DO_NOTHING_AGENT } from './catalogue-service.js';
import { findAgentImage } from './catalogue-repository.js';
import {
  claimWaitingProbes,
  endProbe,
  endUnclaimedProbes,
  extendProbeLease,
  findExpiredProbes,
  findProbeRelease,
  lockRunningProbe,
  PROBE_RUNNER_SILENT_CAUSE,
  PROBE_UNCLAIMED_CAUSE,
  type UnclaimedProbe,
} from './probe-repository.js';

export { PROBE_UNCLAIMED_SECONDS } from './probe-repository.js';

/**
 * How many help texts a report writes to the bucket at once.
 * Every output
 * is written; this bounds only how many are in flight.
 */
const CAPTURE_WRITES_AT_ONCE = 10;

/** Sent after a probe's report commits. */
export interface ProbeReportedPublisher {
  publish(event: {
    readonly name: typeof PROBE_REPORTED;
    readonly data: { readonly probeId: string };
  }): Promise<void>;
}

export async function publishProbeEnd(
  publisher: ProbeReportedPublisher,
  probeId: string,
) {
  await publisher.publish({
    name: PROBE_REPORTED,
    data: { probeId },
  });
}

/**
 * Install probes, as work a runner host claims: a CLI
 * release installed in the do-nothing image, its `--help` read two levels
 * deep, and each output kept as a Brand Vault capture.
 *
 * A probe is handed out under a lease, as a preparation is; the sweep ends one
 * nobody renews or no runner took within 30 minutes. A later research run
 * may retry these infrastructure failures with a new probe id.
 */
export interface SimulationProbeService {
  claim(input: {
    readonly runnerId: string;
    readonly capacity: number;
  }): Promise<SimulationProbeAssignment[]>;
  heartbeat(input: SimulationProbeHeartbeat): Promise<SimulationLeaseResponse>;
  report(input: SimulationProbeReport): Promise<SimulationProbeReportResponse>;
  /**
   * Ends probes nobody is renewing, and probes no runner took. Returns how
   * many it ended, and the unclaimed ones, which the caller logs and reports.
   */
  expireDeadLeases(): Promise<{
    readonly ended: number;
    readonly unclaimed: readonly UnclaimedProbe[];
  }>;
}

/** An install command that is not `npm i -g <package>@<version>`. */
export class ProbeInstallCommandError extends Error {
  override readonly name = 'ProbeInstallCommandError';
}

/**
 * A `--help` output's address: the npm package at the release, then the
 * command path (Brand Vault database design 5.3,
 * `cli+<registry>://<package>@<version>/<command path>/--help`). For
 * Mailer's CLI, `cli+npm://mailer-cli@2.27.1/emails/--help`. The package is
 * the one research wrote into the install command.
 */
export function probeCaptureUrl(
  release: { readonly installCommand: string; readonly version: string },
  commandPath: readonly string[],
): string {
  const suffix = `@${release.version}`;
  const installed = /^npm i -g (\S+)$/.exec(release.installCommand)?.[1];
  if (installed === undefined || !installed.endsWith(suffix))
    throw new ProbeInstallCommandError(
      `the probe's install command is not npm i -g <package>${suffix}: ${release.installCommand}`,
    );
  const pkg = installed.slice(0, -suffix.length);
  return `cli+npm://${[`${pkg}${suffix}`, ...commandPath, '--help'].join('/')}`;
}

/** Where a probe's outputs go: the Brand Vault's captures, and its event. */
export interface ProbeReporting {
  /** The readiness evidence bucket, where the Brand Vault's captures live. */
  readonly captures: BlobStore;
  readonly publisher: ProbeReportedPublisher;
}

/** A probe report arrived where readiness, and so the Brand Vault, is not configured. */
export class ProbeReportingUnavailableError extends Error {
  override readonly name = 'ProbeReportingUnavailableError';
}

/** A probe no runner took in time, ended so research stops waiting on it. */
export class UnclaimedProbeError extends Error {
  override readonly name = 'UnclaimedProbeError';

  constructor(probe: UnclaimedProbe) {
    super(
      `Install probe ${probe.id} (${probe.install_command}): ${PROBE_UNCLAIMED_CAUSE}`,
    );
  }
}

export function createSimulationProbeService(deps: {
  readonly database: DatabaseRuntime['db'];
  /**
   * Absent where readiness is not configured: there is no Brand Vault to
   * insert a probe or keep its captures, so none is handed out.
   */
  readonly reporting: ProbeReporting | undefined;
  /** The scheduled sweep has no capture store but must still wake research. */
  readonly expiryPublisher?: ProbeReportedPublisher;
  /** The same lease runs get: a claim or a heartbeat buys this long. */
  readonly leaseSeconds: number;
  readonly sweepBatchSize?: number;
  readonly now?: () => Date;
}): SimulationProbeService {
  const now = deps.now ?? (() => new Date());
  const sweepBatchSize = deps.sweepBatchSize ?? 100;
  const leaseFrom = (at: Date): Date =>
    new Date(at.getTime() + deps.leaseSeconds * 1000);

  return {
    claim: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        if (!deps.reporting) return [];
        // No do-nothing image registered yet: nothing can run a probe.
        const image = await findAgentImage(transaction, DO_NOTHING_AGENT.agent);
        if (!image) return [];
        const at = now();
        const leaseExpiresAt = leaseFrom(at);
        const claimed = await claimWaitingProbes(transaction, {
          runnerId: input.runnerId,
          limit: input.capacity,
          leaseExpiresAt,
          now: at,
        });
        return claimed.map((probe) => ({
          probeId: probe.id,
          image: `${image.image_reference}@${image.image_digest}`,
          installCommand: probe.install_command,
          cli: probe.cli,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        }));
      }),

    heartbeat: (input) =>
      deps.database.transaction().execute(async (transaction) => {
        const probe = await lockRunningProbe(transaction, input.probeId);
        if (!probe) return { kind: 'lost' as const };
        const at = now();
        const leaseExpiresAt = leaseFrom(at);
        await extendProbeLease(transaction, {
          id: probe.id,
          leaseExpiresAt,
          now: at,
        });
        return {
          kind: 'held' as const,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
        };
      }),

    async report(input) {
      const { reporting } = deps;
      if (!reporting) {
        throw new ProbeReportingUnavailableError(
          `probe ${input.probeId} reported where readiness is not configured`,
        );
      }
      // The bytes first, outside the transaction: a capture row never names
      // bytes that are not stored, and a stored object nothing names costs
      // only its space (the key is its digest, so a repeat finds it already there).
      const outputs: { commandPath: string[]; sha256: string }[] = [];
      if (input.outcome === 'probed') {
        for (
          let start = 0;
          start < input.outputs.length;
          start += CAPTURE_WRITES_AT_ONCE
        ) {
          // eslint-disable-next-line no-await-in-loop -- bounded fan-out, one chunk at a time
          const written = await Promise.all(
            input.outputs
              .slice(start, start + CAPTURE_WRITES_AT_ONCE)
              .map(async (output) => {
                const bytes = Buffer.from(output.helpText, 'utf8');
                const sha256 = createHash('sha256').update(bytes).digest('hex');
                await writeBlobOnce(reporting.captures, {
                  key: captureKey(sha256),
                  body: bytes,
                  mediaType: 'text/plain; charset=utf-8',
                });
                return { commandPath: output.commandPath, sha256 };
              }),
          );
          outputs.push(...written);
        }
      }
      const recorded = await deps.database
        .transaction()
        .execute(async (transaction) => {
          const probe = await lockRunningProbe(transaction, input.probeId);
          if (!probe) return false;
          const at = now();
          if (input.outcome === 'failed') {
            await endProbe(transaction, {
              id: probe.id,
              ending: { cause: input.cause },
              now: at,
            });
            return true;
          }
          const release = await findProbeRelease(transaction, probe.id);
          const rows = await insertCaptures(
            transaction,
            outputs.map(({ commandPath, sha256 }) => {
              const url = probeCaptureUrl(
                {
                  installCommand: release.install_command,
                  version: release.version,
                },
                commandPath,
              );
              return { url, finalUrl: url, sha256, fetchedAt: at };
            }),
          );
          await endProbe(transaction, {
            id: probe.id,
            ending: { captureIds: rows.map((row) => row.id) },
            now: at,
          });
          return true;
        });
      if (!recorded) return { kind: 'lost' };
      await publishProbeEnd(reporting.publisher, input.probeId);
      return { kind: 'recorded' };
    },

    async expireDeadLeases() {
      const expired = await findExpiredProbes(deps.database, {
        now: now(),
        limit: sweepBatchSize,
      });
      const ended: string[] = [];
      for (const { id } of expired) {
        // One transaction each, as the run sweep does.
        // eslint-disable-next-line no-await-in-loop
        const closed = await deps.database
          .transaction()
          .execute(async (transaction) => {
            const probe = await lockRunningProbe(transaction, id);
            // Renewed or ended between the read and this lock.
            if (!probe?.lease_expires_at || probe.lease_expires_at >= now()) {
              return false;
            }
            await endProbe(transaction, {
              id,
              ending: { cause: PROBE_RUNNER_SILENT_CAUSE },
              now: now(),
            });
            return true;
          });
        if (closed) ended.push(id);
      }
      const unclaimed = await endUnclaimedProbes(deps.database, { now: now() });
      ended.push(...unclaimed.map((probe) => probe.id));
      const publisher = deps.expiryPublisher ?? deps.reporting?.publisher;
      if (publisher)
        await Promise.all(ended.map((id) => publishProbeEnd(publisher, id)));
      return { ended: ended.length, unclaimed };
    },
  };
}
