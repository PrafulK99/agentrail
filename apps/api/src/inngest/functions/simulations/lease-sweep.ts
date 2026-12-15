import type { RunnerWorkService } from '../../../modules/simulations/runner-work-service.js';
import type { WakeRunner } from '../../../modules/simulations/work-events.js';
import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import {
  type ConnectorInspectionRunnerService,
  SilentInspectionError,
  UnclaimedInspectionError,
} from '../../../modules/connector-inspections/index.js';
import type { SimulationExecutionService } from '../../../modules/simulations/execution-service.js';
import type { SimulationPreparationService } from '../../../modules/simulations/preparation-service.js';
import {
  type SimulationProbeService,
  UnclaimedProbeError,
} from '../../../modules/simulations/probe-service.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

/** The sweep's clock, which its Sentry monitor shares so the two never drift. */
export const LEASE_SWEEP: ScheduledJob = {
  monitor: 'simulation-lease-sweep',
  crontab: '*/15 * * * *',
};

/**
 * Closes attempts whose holder stopped reporting, and preparations -- a
 * repository's image being built -- install probes and connector inspections
 * whose holder did the same, and inspections no runner took.
 *
 * **This exists because a lease that expires does nothing by itself.** A row
 * saying `lease_expires_at = 10:01:03` does not change at 10:01:04; something
 * has to go and look. Without it, a host that dies at minute eight leaves its
 * run marked `running` for good, and  -- a run whose environment or
 * runner is lost after the agent started is retried -- would be a sentence
 * nothing implements.
 *
 * **Why a clock rather than the claim.** Doing this inside the claim would be
 * free and would repair the queue exactly when somebody wanted work from it,
 * but only while somebody was asking: with every host down, nothing would
 * look, and the database would keep saying `running` about runs that ended
 * hours ago. It would also give lease expiry two writers that have to agree
 * forever. One transition, one place.
 *
 * `concurrency: 1` because two copies would race over the same expired rows.
 * They would not corrupt anything -- each attempt is closed under its own row
 * lock and re-read after taking it -- but the second copy would do nothing
 * except contend.
 *
 * The work is one idempotent transaction per expired attempt, so Inngest's
 * step replay buys nothing here; what it buys is the clock and the retry.
 *
 * Each sweep that succeeds checks in with Sentry, inside the step so it
 * happens once per run and costs no extra step. A sweep that stops running,
 * or keeps failing, goes quiet, and Sentry raises the missed check-in.
 */
class SimulationRunnerQueueAgeError extends Error {
  override readonly name = 'SimulationRunnerQueueAgeError';
}

const QUEUE_AGE_SECONDS = 15 * 60;

export function createSimulationLeaseSweepFunction(
  inngest: Inngest,
  services: {
    readonly work?: RunnerWorkService | undefined;
    readonly wakeRunner?: WakeRunner | undefined;
    readonly executions: Pick<SimulationExecutionService, 'expireDeadLeases'>;
    readonly preparations: Pick<
      SimulationPreparationService,
      'expireDeadLeases'
    >;
    readonly probes: Pick<SimulationProbeService, 'expireDeadLeases'>;
    readonly inspections: Pick<
      ConnectorInspectionRunnerService,
      'expireDeadLeases'
    >;
  },
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'simulation-lease-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: LEASE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(LEASE_SWEEP),
      );
      return step.run('expire-dead-leases', async () => {
        const closed = await withDatabaseErrorTranslation(() =>
          services.executions.expireDeadLeases(),
        );
        const preparationsClosed = await withDatabaseErrorTranslation(() =>
          services.preparations.expireDeadLeases(),
        );
        // Inspect claimable work before the sweep closes unclaimed items.
        // This also wakes workers when deferred capacity-retry runs reach
        // `retry_not_before <= now`, even if all workers exited while they
        // were backed off.
        const { work: runnerWork } = services;
        if (runnerWork) {
          const work = await withDatabaseErrorTranslation(() =>
            runnerWork.count(),
          );
          if (work.waiting > 0) await services.wakeRunner?.();
          if (work.oldestAgeSeconds >= QUEUE_AGE_SECONDS) {
            const error = new SimulationRunnerQueueAgeError(
              'Simulation runner work has been waiting for a claim for at least 15 minutes',
            );
            inngest.logger.error(
              { err: error, ...work },
              'Simulation runner queue is aging',
            );
            reportException(telemetry, error);
          }
        }
        const probes = await withDatabaseErrorTranslation(() =>
          services.probes.expireDeadLeases(),
        );
        for (const unclaimed of probes.unclaimed) {
          const error = new UnclaimedProbeError(unclaimed);
          inngest.logger.error(
            { err: error, probeId: unclaimed.id },
            'Install probe ended unclaimed',
          );
          reportException(telemetry, error);
        }
        const probesEnded = probes.ended;
        const inspections = await withDatabaseErrorTranslation(() =>
          services.inspections.expireDeadLeases(),
        );
        // Each is shown on its plugin's page as a check that could not run,
        // whether a person or the daily re-check asked for it: no retry
        // fixes it, so each is logged and reported.
        for (const [ids, ended] of [
          [inspections.silent, () => new SilentInspectionError()],
          [inspections.unclaimed, () => new UnclaimedInspectionError()],
        ] as const) {
          for (const inspectionId of ids) {
            const error = ended();
            inngest.logger.error(
              { err: error, inspectionId },
              'Submission check ended by the sweep',
            );
            reportException(telemetry, error);
          }
        }
        telemetry.checkIn(LEASE_SWEEP, checkInId);
        return {
          closed,
          preparationsClosed,
          probesEnded,
          inspectionsEnded:
            inspections.silent.length + inspections.unclaimed.length,
        };
      });
    },
  );
}
