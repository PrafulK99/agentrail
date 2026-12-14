import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { ScanJourneys } from '../../../modules/agent-journeys/index.js';
import {
  SCAN_REPORTED,
  type ReadinessScheduleService,
  type ScanReported,
} from '../../../modules/agent-readiness/index.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

import type { ReadinessWorkService } from '../../../modules/agent-readiness/readiness-work-service.js';
import { createReadinessWorkPublisher } from '../../publishers/readiness-work-publisher.js';

const OLDEST_WAIT_ALERT_SECONDS = 60 * 60;

class ReadinessWorkWaitingTooLongError extends Error {
  override readonly name = 'ReadinessWorkWaitingTooLongError';
}

type StalledPage = Parameters<ReadinessScheduleService['stalledScoring']>[0];

/** Stalled scans read and sent per step, so no step's saved result grows with them. */
const STALLED_PER_PAGE = 500;

/** The job's clock, which its Sentry monitor shares so the two never drift. */
export const READINESS_DUE_SCANS: ScheduledJob = {
  monitor: 'agent-readiness-due-scans',
  crontab: '0 * * * *',
};

/**
 * A scan's worker stopped answering past its budget and the buffer, so the
 * hourly job ended it: the worker died, hung, or lost the API.
 */
export class ReadinessScanSilentError extends Error {
  override readonly name = 'ReadinessScanSilentError';
}

/**
 * A scan was still being scored an hour after its report, so the hourly job
 * sent its scoring again: Inngest never started the run (its executions cap,
 * a lost event) or the run is stuck.
 */
export class ReadinessScoringStalledError extends Error {
  override readonly name = 'ReadinessScoringStalledError';
}

/**
 * Every hour: end scans whose worker went silent past budget plus the buffer,
 * each logged at `error` and reported, then start every scan that is due.
 * Then, in steps of their own, send the scoring again of every scan still
 * being scored an hour after its report, a page at a time, each logged at
 * `error` and reported (the cause is outside the scan, and a person must see
 * it). Hourly is a starting value; it is why a new workspace gets its first
 * scan within the hour.
 *
 * The journeys written beside the scans start in a step of their own, after
 * the silent scans are reported: a start that fails is retried by that step
 * alone, the journeys still waiting, and cannot stop the reports.
 *
 * `concurrency: 1` because two copies would contend over the same rows. A
 * retry is safe without it: an ended scan is no longer running, and a
 * workspace with a fresh scan is no longer due.
 *
 * Each run that succeeds checks in with Sentry, inside its last step; a job
 * that stops running, or keeps failing, goes quiet and Sentry raises it.
 */
export function createReadinessDueScansFunction(
  inngest: Inngest,
  service: ReadinessScheduleService,
  telemetry: Telemetry,
  /** Present where agent journeys run. */
  journeys?: Pick<ScanJourneys, 'send'>,
  readinessWork?: ReadinessWorkService,
) {
  const wake = createReadinessWorkPublisher(inngest, telemetry);
  return inngest.createFunction(
    {
      id: 'agent-readiness-due-scans',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: READINESS_DUE_SCANS.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(READINESS_DUE_SCANS),
      );
      const done = await step.run('end-silent-and-start-due', async () => {
        const hourly = await withDatabaseErrorTranslation(() =>
          service.runHourly(),
        );
        for (const scanId of hourly.endedSilent) {
          const err = new ReadinessScanSilentError(
            "Scanning the site failed: the worker stopped answering past the scan's budget and the buffer",
          );
          // The job's own ids name no scan: this one is named here.
          inngest.logger.error({ err, scanId }, 'Readiness scan went silent');
          reportException(telemetry, err, { scanId });
        }
        return hourly;
      });
      if (readinessWork) {
        await step.run('check-claimable-readiness-work', async () => {
          const work = await withDatabaseErrorTranslation(() =>
            readinessWork.count(),
          );
          if (work.oldestAgeSeconds >= OLDEST_WAIT_ALERT_SECONDS) {
            const err = new ReadinessWorkWaitingTooLongError(
              'Readiness work has been waiting for a worker for at least one hour',
            );
            inngest.logger.error(
              { err, ...work },
              'Readiness work is waiting too long',
            );
            reportException(telemetry, err);
          }
          if (work.waiting > 0) await wake();
        });
      }
      // Then the scans still scoring an hour after their report, sent to
      // scoring again, a page at a time, each kind in turn: after the silent
      // scans are reported, so a send that fails cannot stop those reports,
      // and its step alone is retried.
      for (const owner of ['workspace', 'public'] as const) {
        let after: string | null = null;
        for (let index = 0; ; index += 1) {
          const page: StalledPage = { owner, after, limit: STALLED_PER_PAGE };
          // Sequential: each page starts after the last scan of the one before.
          // eslint-disable-next-line no-await-in-loop
          const stalled: readonly ScanReported[] = await step.run(
            `find-stalled-scoring-${owner}-${String(index)}`,
            async () => {
              const found = await withDatabaseErrorTranslation(() =>
                service.stalledScoring(page),
              );
              for (const { scanId } of found) {
                const err = new ReadinessScoringStalledError(
                  'Scoring a scan failed: it was still being scored an hour after its report, so its scoring is sent again',
                );
                // The job's own ids name no scan: this one is named here.
                inngest.logger.error(
                  { err, scanId },
                  'Readiness scoring stalled and is sent again',
                );
                reportException(telemetry, err, { scanId });
              }
              return found;
            },
          );
          if (stalled.length > 0)
            // eslint-disable-next-line no-await-in-loop
            await step.sendEvent(
              `resend-scoring-${owner}-${String(index)}`,
              stalled.map((data) => ({ name: SCAN_REPORTED, data })),
            );
          const last = stalled.at(-1);
          if (stalled.length < STALLED_PER_PAGE || last === undefined) break;
          after = last.scanId;
        }
      }
      await step.run('start-journeys', async () => {
        if (journeys) await journeys.send(done.journeyIds);
        telemetry.checkIn(READINESS_DUE_SCANS, checkInId);
      });
      return done;
    },
  );
}
