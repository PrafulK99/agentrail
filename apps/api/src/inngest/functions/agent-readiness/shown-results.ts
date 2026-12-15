import type { DatabaseRuntime } from '@agentrail/db';
import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { findScoredScansWithoutShownResult } from '../../../modules/agent-readiness/index.js';
import type { ShownResultFill } from '../../../modules/agent-readiness/index.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

/**
 * Scans filled per step: each one is a whole `result.json` (up to ~20 MB)
 * read on a thread, one at a time, so a step stays short and its saved
 * result small.
 */
const SCANS_PER_STEP = 10;

/** The job's clock, which its Sentry monitor shares so the two never drift. */
export const READINESS_SHOWN_RESULTS: ScheduledJob = {
  monitor: 'agent-readiness-shown-results',
  crontab: '30 * * * *',
};

/**
 * How long one scan's thread may read before it is ended: the company
 * route's deadline, which the same reader serves there.
 */
export const SHOWN_RESULT_READ_DEADLINE_MS = 60_000;

/**
 * Every hour, at half past: each scored public scan whose row has no shown
 * result yet -- scored before scoring wrote one, or scored by an older build
 * across a deploy -- gets one from its `result.json`, a step at a time, so
 * after a deploy on dev or prod they fill without anyone acting. The company
 * page fills one it reads before this reaches it.
 *
 * Safe to run again: it lists only rows still without one, and a fill
 * writes only where there is none. A scan whose result is not in storage is
 * logged at `error` and reported, every run, until an operator rescans it or
 * clears its score; the rest still fill. `concurrency: 1`, so two runs never
 * read the same results at once. Each run that succeeds checks in with
 * Sentry, inside its last step; a job that stops running goes quiet and
 * Sentry raises it.
 */
export function createReadinessShownResultsFunction(
  inngest: Inngest,
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly fill: ShownResultFill;
    readonly telemetry: Telemetry;
  },
) {
  return inngest.createFunction(
    {
      id: 'agent-readiness-shown-results',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: READINESS_SHOWN_RESULTS.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        deps.telemetry.startCheckIn(READINESS_SHOWN_RESULTS),
      );
      let after: string | null = null;
      let filled = 0;
      for (let index = 0; ; index += 1) {
        const from = after;
        // Sequential: each step starts after the last scan of the one before.
        // eslint-disable-next-line no-await-in-loop
        const page: { last: string | null; count: number; filled: number } =
          await step.run(`fill-${String(index)}`, async () => {
            const scanIds = await withDatabaseErrorTranslation(() =>
              findScoredScansWithoutShownResult(deps.database, {
                after: from,
                limit: SCANS_PER_STEP,
                onlyCurrent: true,
              }),
            );
            let done = 0;
            for (const scanId of scanIds) {
              try {
                // eslint-disable-next-line no-await-in-loop -- one ~20 MB result at a time
                await withDatabaseErrorTranslation(() =>
                  deps.fill.fill(scanId),
                );
                done += 1;
              } catch (error: unknown) {
                // From the thread: it keeps its name, not its class.
                if (
                  !(error instanceof Error) ||
                  error.name !== 'ReadinessEvidenceMissingError'
                )
                  throw error;
                inngest.logger.error(
                  { err: error, scanId },
                  'Readiness shown result not filled: the scan has no stored result',
                );
                reportException(deps.telemetry, error, { scanId });
              }
            }
            return {
              last: scanIds.at(-1) ?? null,
              count: scanIds.length,
              filled: done,
            };
          });
        filled += page.filled;
        if (page.count < SCANS_PER_STEP || page.last === null) break;
        after = page.last;
      }
      await step.run('check-in', () => {
        deps.telemetry.checkIn(READINESS_SHOWN_RESULTS, checkInId);
      });
      return { filled };
    },
  );
}
