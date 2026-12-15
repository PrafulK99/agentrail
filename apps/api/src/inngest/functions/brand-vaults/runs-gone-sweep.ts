import type { Inngest } from 'inngest';
import pLimit from 'p-limit';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import type { AttemptService } from '../../../modules/brand-vaults/attempts/index.js';
import {
  RESEARCH_STOPPED_CAUSE,
  type ResearchService,
} from '../../../modules/brand-vaults/research/research-service.js';
import {
  RESEARCH_ENDED,
  type ResearchEnded,
} from '../../../modules/brand-vaults/version-events.js';
import {
  reportException,
  type ScheduledJob,
  type Telemetry,
} from '../../../observability/reporter.js';
import {
  InngestRunStatusError,
  type InngestRunState,
  type InngestRuns,
} from '../../../ports/inngest-runs.js';

/** How many runs the sweep asks Inngest about at once (`ask-inngest`). */
const INNGEST_ASKS_AT_ONCE = 5;

/** How many ended attempts the sweep wakes and stops at once (`wake-and-stop`). */
const ENDED_ATTEMPTS_AT_ONCE = 10;

/** The sweep's clock, which its Sentry monitor shares so the two never drift. */
export const RUNS_GONE_SWEEP: ScheduledJob = {
  monitor: 'brand-runs-gone-sweep',
  crontab: '*/15 * * * *',
};

/**
 * How old a row, and how long ago its run ended, before the sweep acts: one
 * sweep interval. A row is written by a step of the run that owns it, so the
 * run exists when the row does; the grace keeps the sweep from asking
 * Inngest about a run in the very minutes it began, and gives a run that
 * failed its own `onFailure` (which ends the row with its own cause) the
 * first turn. A value the owner can change: a dead row waits at most this
 * plus one interval.
 */
export const RUNS_GONE_GRACE_MS = 15 * 60 * 1000;

/** Inngest says the run owning an unended attempt has ended or does not exist. */
export class BrandAttemptRunGoneError extends Error {
  override readonly name = 'BrandAttemptRunGoneError';
}

/** Inngest says the run owning an unended research run has ended or does not exist. */
export class BrandResearchRunGoneError extends Error {
  override readonly name = 'BrandResearchRunGoneError';
}

/**
 * Whether the owning run is gone: Inngest holds no such run, or it ended
 * (completed, failed or cancelled) more than the grace ago, or without
 * saying when.
 */
export function runIsGone(state: InngestRunState, endedBefore: Date): boolean {
  switch (state.kind) {
    case 'running':
      return false;
    case 'not_found':
      return true;
    case 'ended':
      return state.endedAt === null || state.endedAt < endedBefore;
  }
}

/**
 * Ends brand attempts and research runs whose Inngest run is gone, in every
 * workspace: rows stay "running" for good when their function disappears
 * without ending them.
 * A time limit cannot tell slow from dead: weekly runs reach 10 hours and run
 * feedback 21 (measured), so the sweep asks Inngest.
 *
 * Each unended row older than the grace names the run that owns it
 * (`inngest_run_id`: the opener, then the attempt's own run; the research or
 * discovery run that inserted the run row). A row with none, made before the
 * column, is left alone. Inngest is asked about each run once
 * (`GET /v1/runs/{runID}`); a run it holds no record of, or that ended more
 * than the grace ago, is gone. Its attempts end with
 * `ATTEMPT_CAUSES.functionGone`; then, in a step of its own, whoever waits on
 * them is woken (`attempt.reported`) and their sandboxes stopped, both safe to
 * repeat, so that step is retried alone and the rows stay ended. Its research
 * runs fail through `failRun`, which ends
 * their capture requests too, and `research.ended` tells the workspace's
 * waiting runs. Every row it ends is logged at `error` and reported: nothing
 * else ended it, and no retry will.
 *
 * `concurrency: 1`: two copies would contend over the same rows; each ending
 * matches only an unended row, so a row ends once. Each sweep that succeeds
 * checks in with Sentry in its last step.
 */
export function createBrandRunsGoneSweepFunction(
  inngest: Inngest,
  input: {
    readonly runs: InngestRuns;
    readonly research: Pick<ResearchService, 'ownedUnendedRuns' | 'failRuns'>;
    /** Present where brand discovery is registered. */
    readonly attempts?: Pick<
      AttemptService,
      'ownedUnended' | 'endGone' | 'announce' | 'stop'
    >;
    readonly telemetry: Telemetry;
    readonly now?: () => Date;
  },
) {
  const { runs, research, attempts, telemetry } = input;
  const now = input.now ?? (() => new Date());
  return inngest.createFunction(
    {
      id: 'brand-vault-runs-gone-sweep',
      retries: 4,
      concurrency: 1,
      triggers: [{ cron: RUNS_GONE_SWEEP.crontab }],
    },
    async ({ step }) => {
      const checkInId = await step.run('check-in-start', () =>
        telemetry.startCheckIn(RUNS_GONE_SWEEP),
      );
      const owned = await step.run('find-owned', async () => {
        const before = new Date(now().getTime() - RUNS_GONE_GRACE_MS);
        return withDatabaseErrorTranslation(async () => ({
          attempts:
            attempts === undefined ? [] : await attempts.ownedUnended(before),
          research: await research.ownedUnendedRuns(before),
        }));
      });
      const gone = await step.run('ask-inngest', async () => {
        const endedBefore = new Date(now().getTime() - RUNS_GONE_GRACE_MS);
        const ids = [
          ...new Set([
            ...owned.attempts.map(({ inngestRunId }) => inngestRunId),
            ...owned.research.map(({ inngestRunId }) => inngestRunId),
          ]),
        ];
        // A few at a time: one sweep may hold many workspaces' rows, and
        // Inngest's REST API publishes no rate limit, so the step neither
        // bursts at it nor runs one call after another for every row.
        const limit = pLimit(INNGEST_ASKS_AT_ONCE);
        const states = await Promise.all(
          ids.map((id) =>
            limit(async () => {
              try {
                return [id, await runs.status(id)] as const;
              } catch (error) {
                // One run Inngest cannot answer for must not stall every
                // other tenant's: it is unknown this sweep and asked again
                // on the next. Nothing retries it here, retriable or not.
                if (!(error instanceof InngestRunStatusError)) throw error;
                inngest.logger.error(
                  { err: error, inngestRunId: id },
                  "Asking Inngest for a run's status failed; asked again next sweep",
                );
                reportException(telemetry, error);
                return [id, undefined] as const;
              }
            }),
          ),
        );
        return states.flatMap(([id, state]) =>
          state !== undefined && runIsGone(state, endedBefore) ? [id] : [],
        );
      });
      const ended = await step.run('end-gone', async () => {
        const isGone = (row: { readonly inngestRunId: string }) =>
          gone.includes(row.inngestRunId);
        // One write per kind across every workspace; each row matches only
        // while it is unended (and, for an attempt, still owned by the gone
        // run: the attempt's own run may have claimed it since the read).
        // The step answers what it ended before anyone is woken, so a failed
        // wake-up retries `wake-and-stop` alone, never this.
        const endedAttempts =
          attempts === undefined
            ? []
            : await withDatabaseErrorTranslation(() =>
                attempts.endGone(owned.attempts.filter(isGone)),
              );
        for (const row of endedAttempts) {
          const scope = { orgId: row.orgId, workspaceId: row.workspaceId };
          const err = new BrandAttemptRunGoneError(
            'Running a brand discovery attempt failed: the Inngest run that owned it ended without ending it',
          );
          inngest.logger.error(
            {
              err,
              attemptId: row.id,
              inngestRunId: row.inngestRunId,
              ...scope,
            },
            "Brand attempt ended by the sweep: its function's run is gone",
          );
          reportException(telemetry, err, scope);
        }
        const endedRuns = await withDatabaseErrorTranslation(() =>
          research.failRuns(
            owned.research.filter(isGone),
            RESEARCH_STOPPED_CAUSE,
          ),
        );
        for (const row of endedRuns) {
          const scope = { orgId: row.orgId, workspaceId: row.workspaceId };
          const err = new BrandResearchRunGoneError(
            'Researching the brand failed: the Inngest run that owned the research run ended without ending it',
          );
          inngest.logger.error(
            {
              err,
              researchRunId: row.runId,
              inngestRunId: row.inngestRunId,
              ...scope,
            },
            "Brand research run failed by the sweep: its function's run is gone",
          );
          reportException(telemetry, err, scope);
        }
        return {
          attempts: endedAttempts.map(({ orgId, workspaceId, id }) => ({
            orgId,
            workspaceId,
            id,
          })),
          research: endedRuns.map(({ orgId, workspaceId, runId }) => ({
            orgId,
            workspaceId,
            runId,
          })),
        };
      });
      if (ended.research.length > 0)
        await step.sendEvent(
          'send-research-ended',
          ended.research.map((run) => {
            const data: ResearchEnded = { schemaVersion: 1, ...run };
            return { name: RESEARCH_ENDED, data };
          }),
        );
      await step.run('wake-and-stop', async () => {
        if (attempts !== undefined) {
          const limit = pLimit(ENDED_ATTEMPTS_AT_ONCE);
          await Promise.all(
            ended.attempts.map(({ orgId, workspaceId, id }) =>
              limit(async () => {
                await attempts.announce({ orgId, workspaceId }, id);
                await attempts.stop(id);
              }),
            ),
          );
        }
        telemetry.checkIn(RUNS_GONE_SWEEP, checkInId);
      });
      return {
        attempts: ended.attempts.length,
        research: ended.research.length,
      };
    },
  );
}
