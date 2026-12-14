import { createHash } from 'node:crypto';
import { internalEvents, type Inngest } from 'inngest';

import { withDatabaseErrorTranslation } from '../../../errors/database-error.js';
import { KIND_VERSIONS } from '../../../modules/simulation-judging/catalogue.js';
import type { JudgingHistoryService } from '../../../modules/simulation-judging/history-service.js';
import {
  JUDGING_AUTO_BACKFILL_REQUESTED,
  JUDGING_BACKFILL_REQUESTED,
  RUN_JUDGING_REQUESTED,
  type JudgingBackfillRequested,
  type RunJudgingRequested,
} from '../../../modules/simulation-judging/judging-events.js';
import type {
  ScheduledJob,
  Telemetry,
} from '../../../observability/reporter.js';

/** Inngest's own events that run a scheduled job: its cron tick, or a run started by hand. */
const SCHEDULE_RUNS: ReadonlySet<string> = new Set([
  internalEvents.ScheduledTimer,
  internalEvents.FunctionInvoked,
]);
/** Runs every 30 minutes to drain historical judging backfills in the background. */
export const JUDGING_AUTO_BACKFILL_CRON = '*/30 * * * *';

/** The auto-backfill clock, which its Sentry monitor shares. */
export const JUDGING_AUTO_BACKFILL: ScheduledJob = {
  monitor: 'simulation-judging-auto-backfill',
  crontab: JUDGING_AUTO_BACKFILL_CRON,
};

/** Max workspaces dispatched per sweep for DB-only conclusion/billing backfills. */
const WORKSPACES_PER_SWEEP = 200;

/**
 * Max runs dispatched per 30-minute sweep for LLM/fact version upgrades.
 * Keeps background re-judging bounded (~4,800 runs/day max) while healing
 * newest runs first and self-draining to zero once current.
 */
const OUTDATED_RUNS_PER_SWEEP = 100;

function targetVersionTag(
  kinds: readonly (keyof typeof KIND_VERSIONS)[],
): string {
  const sig = [...kinds]
    .sort()
    .map((kind) => `${kind}:${String(KIND_VERSIONS[kind])}`)
    .join(',');
  return createHash('sha256').update(sig).digest('hex').slice(0, 12);
}

/**
 * Automatic background judging backfill (no operator CLI needed):
 * 1. Publishes missing `is_current` conclusions on historical judged passes ($0 LLM).
 * 2. Marks historical credit/quota-refused runs as `excluded_provider_credit` ($0 LLM).
 * 3. Re-judges bounded waves of runs whose current coverage is older than `KIND_VERSIONS`.
 */
export function createSimulationJudgingAutoBackfillFunction(
  inngest: Inngest,
  history: JudgingHistoryService,
  telemetry: Pick<Telemetry, 'startCheckIn' | 'checkIn'>,
  options?: {
    readonly workspacesPerSweep?: number;
    readonly outdatedRunsPerSweep?: number;
  },
) {
  const workspaceLimit = options?.workspacesPerSweep ?? WORKSPACES_PER_SWEEP;
  const runLimit = options?.outdatedRunsPerSweep ?? OUTDATED_RUNS_PER_SWEEP;

  return inngest.createFunction(
    {
      id: 'simulation-judging-auto-backfill',
      retries: 4,
      concurrency: 1,
      triggers: [
        { cron: JUDGING_AUTO_BACKFILL.crontab },
        { event: JUDGING_AUTO_BACKFILL_REQUESTED },
      ],
    },
    async ({ event, step }) => {
      // The cron tick, or someone running it by hand from Inngest, is the
      // monitored schedule: a requested run opens no check-in, so one that
      // fails leaves none open to time out.
      const onTick = SCHEDULE_RUNS.has(event.name);
      const checkInId = onTick
        ? await step.run('check-in-start', () =>
            telemetry.startCheckIn(JUDGING_AUTO_BACKFILL),
          )
        : null;
      const conclusionWorkspaces = await step.run(
        'find-conclusion-backfill-workspaces',
        () =>
          withDatabaseErrorTranslation(() =>
            history.workspacesNeedingConclusionBackfill(workspaceLimit),
          ),
      );
      if (conclusionWorkspaces.length > 0) {
        await step.sendEvent(
          'send-conclusion-backfills',
          conclusionWorkspaces.map((scope) => {
            const data: JudgingBackfillRequested = {
              schemaVersion: 1,
              ...scope,
              reason: 'conclusions',
            };
            return {
              id: `auto-backfill-conclusions-${event.id}-${scope.workspaceId}`,
              name: JUDGING_BACKFILL_REQUESTED,
              data,
            };
          }),
        );
      }

      const billingWorkspaces = await step.run(
        'find-billing-cleanup-workspaces',
        () =>
          withDatabaseErrorTranslation(() =>
            history.workspacesNeedingBillingCleanup(workspaceLimit),
          ),
      );
      if (billingWorkspaces.length > 0) {
        await step.sendEvent(
          'send-billing-cleanups',
          billingWorkspaces.map((scope) => {
            const data: JudgingBackfillRequested = {
              schemaVersion: 1,
              ...scope,
              reason: 'billing_cleanup',
            };
            return {
              id: `auto-backfill-billing-${event.id}-${scope.workspaceId}`,
              name: JUDGING_BACKFILL_REQUESTED,
              data,
            };
          }),
        );
      }

      const outdatedRuns = await step.run('find-outdated-version-runs', () =>
        withDatabaseErrorTranslation(() =>
          history.outdatedVersionRuns(runLimit),
        ),
      );
      if (outdatedRuns.length > 0) {
        await step.sendEvent(
          'send-outdated-version-runs',
          outdatedRuns.map(({ latestPassId, ...run }) => {
            const data: RunJudgingRequested = {
              schemaVersion: 1,
              orgId: run.orgId,
              workspaceId: run.workspaceId,
              runId: run.runId,
              trigger: 'judged_again',
              kinds: run.kinds,
            };
            return {
              // Deterministic across sweeps so Inngest deduplicates within its
              // 24h idempotency window until a newer pass or version lands.
              id: `auto-rejudge-${run.runId}-${latestPassId}-${targetVersionTag(run.kinds)}`,
              name: RUN_JUDGING_REQUESTED,
              data,
            };
          }),
        );
      }

      if (checkInId !== null)
        await step.run('check-in', () => {
          telemetry.checkIn(JUDGING_AUTO_BACKFILL, checkInId);
        });

      return {
        conclusionWorkspaces: conclusionWorkspaces.length,
        billingWorkspaces: billingWorkspaces.length,
        outdatedVersionRuns: outdatedRuns.length,
      };
    },
  );
}
