import type { Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { AttemptService } from '../../../modules/brand-vaults/attempts/index.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';

/** The sweep's clock, which its Sentry monitor shares so the two never drift. */
export const ATTEMPTS_OVERDUE_SWEEP: ScheduledJob = {
  monitor: 'brand-attempts-overdue-sweep',
  crontab: '*/15 * * * *',
};

/**
 * A started attempt's sandbox never reported an end, and its deadline -- its
 * kind's budget and two margins -- passed with nothing else ending it: its
 * function is gone, or the sandbox died without a word.
 */
export class BrandAttemptOverdueError extends Error {
  override readonly name = 'BrandAttemptOverdueError';
}

/**
 * Ends brand discovery attempts that started and are past their deadline, in
 * every workspace, by the rule `open` applies to its own workspace
 * (`endOverdue` in `attempt-repository.ts`), with the same cause.
 *
 * **This exists because `open` only looks at its own workspace, and only
 * when it is asked.** An attempt whose function died is ended by the next
 * `open` in its workspace, so a workspace that opens nothing new
 * keeps the dead row `running` for good. `open` keeps its pass: an overdue
 * attempt must end before it can hold a new one back, whenever the sweep
 * last ran. Both end only rows still unended, so either may end a row first.
 *
 * An attempt with no record prefix only waits on Vercel and is never ended
 * here; research runs and capture requests are not
 * this sweep's.
 *
 * Each row it ends is logged at `error` and reported: nothing else ended it
 * in time, and no retry will. Then, in a step of its own, whoever waits on
 * the attempt is woken (`attempt.reported`) and its sandbox stopped, as the
 * attempt function does after it settles one as overdue. Both are safe to
 * repeat, so that step is retried alone and the rows stay ended.
 *
 * `concurrency: 1` because two copies would contend over the same rows; each
 * row ends once whichever copy reaches it first. Each sweep that succeeds
 * checks in with Sentry inside its last step; a sweep that stops running, or
 * keeps failing, goes quiet, and Sentry raises the missed check-in.
 */
export function createBrandAttemptsOverdueSweepFunction(
  inngest: Inngest,
  attempts: Pick<
    AttemptService,
    'endOverdueOfEveryWorkspace' | 'announce' | 'stop'
  >,
  telemetry: Telemetry,
) {
  return inngest.createFunction(
    {
      id: 'brand-vault-attempts-overdue-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: ATTEMPTS_OVERDUE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(ATTEMPTS_OVERDUE_SWEEP),
      );
      const ended = await step.run('end-overdue', async () => {
        const overdue = await withDatabaseErrorTranslation(() =>
          attempts.endOverdueOfEveryWorkspace(),
        );
        for (const { attemptId, orgId, workspaceId } of overdue) {
          const err = new BrandAttemptOverdueError(
            "Running a brand discovery attempt failed: its sandbox did not report an end within its kind's budget and two margins",
          );
          // The job's own ids name no workspace: this one's are named here.
          inngest.logger.error(
            { err, attemptId, orgId, workspaceId },
            'Brand attempt ended overdue by the sweep',
          );
          reportException(telemetry, err, { orgId, workspaceId });
        }
        return overdue;
      });
      await step.run('wake-and-stop', async () => {
        await Promise.all(
          ended.map(async ({ attemptId, orgId, workspaceId }) => {
            await attempts.announce({ orgId, workspaceId }, attemptId);
            await attempts.stop(attemptId);
          }),
        );
        telemetry.checkIn(ATTEMPTS_OVERDUE_SWEEP, checkInId);
      });
      return { ended: ended.length };
    },
  );
}
