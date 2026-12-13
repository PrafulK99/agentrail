import { databaseHooks } from '../../ports/database-hooks.js';
import type { DatabaseRuntime } from '@agentrail/db';

import type { ScanJourneys } from '../agent-journeys/index.js';

import {
  PUBLIC_SCAN_ENDED,
  type PublicScanEndedPublisher,
} from './public-scan-events.js';
import {
  publicScanLifecycle,
  queueDueCompanies,
} from './public-scan-repository.js';
import {
  DEFAULT_INTERVAL_DAYS,
  SCORING_RESEND_SECONDS,
  SILENCE_BUFFER_SECONDS,
  SILENT_SCAN_CAUSE,
} from './scan-policy.js';
import type { ScanRef } from './scan-lifecycle.js';
import type { ScanReported } from './scoring-events.js';
import { queueDueScans, workspaceScanLifecycle } from './scan-repository.js';

/**
 * The hourly readiness job's work: one statement each, with no tenant.
 *
 * First, every running scan -- a workspace's or a public one -- whose worker
 * has been silent past its budget and the buffer ends `interrupted`. Then
 * every due workspace gets a scheduled scan, and every due leaderboard
 * company a scheduled public scan. In that order, so a workspace or company
 * whose silent scan was just ended can be scanned again in the same hour when
 * it is due. Each public scan it ended is told it ended, and every scan it
 * ended is returned, for the job to log and report: a silent scan is a
 * failure a person must see.
 *
 * Where journeys run, a scheduled scan of a company with no featured journey
 * to show gets one in the same transaction, returned for the job to
 * start once it has reported the silent scans, so a failed start cannot hide
 * them: a company that has one starts no other, and the monthly job
 * refreshes the top 100's. A journey still waiting an hour after it was
 * written -- its start never acted on -- ends failed, so it does not hold its
 * task's place for good.
 */
export interface ReadinessScheduleService {
  runHourly(): Promise<{
    /** The scans ended for silence. */
    endedSilent: readonly string[];
    queued: number;
    queuedCompanies: number;
    /** The journeys written beside the scans, for the job to start. */
    journeyIds: readonly string[];
    endedJourneys: number;
  }>;
  /**
   * One page of the scans of one kind still scoring an hour after their
   * report, as the event that hands each to scoring, for the job to send
   * again: a run Inngest never started (its executions cap, a lost event)
   * never fails, so nothing else would end the scan.
   */
  stalledScoring(page: {
    readonly owner: ScanRef['owner'];
    readonly after: string | null;
    readonly limit: number;
  }): Promise<ScanReported[]>;
}

export function createReadinessScheduleService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** Tells whoever waits on a public scan that it ended. */
  readonly endedPublisher: PublicScanEndedPublisher;
  /** How many days after its last public scan started a company is due. */
  readonly leaderboardRescanIntervalDays: number;
  /** Present where agent journeys run: a company's journey, and their sweep. */
  readonly journeys?: Pick<ScanJourneys, 'queueIfNoneShown' | 'endLongWaiting'>;
  readonly now?: () => Date;
}): ReadinessScheduleService {
  const now = deps.now ?? (() => new Date());
  return {
    async runHourly() {
      const at = now();
      const silence = {
        bufferSeconds: SILENCE_BUFFER_SECONDS,
        cause: SILENT_SCAN_CAUSE,
        now: at,
      };
      const endedWorkspaceScans = await workspaceScanLifecycle.endSilent(
        deps.database,
        silence,
      );
      if (!databaseHooks(deps.database)) {
        const queued = await queueDueScans(deps.database, {
          defaultIntervalDays: DEFAULT_INTERVAL_DAYS,
          now: at,
        });
        return {
          endedSilent: endedWorkspaceScans,
          queued,
          queuedCompanies: 0,
          journeyIds: [],
          endedJourneys: 0,
        };
      }
      // One transaction: each public scan's ending and its `ended` step.
      const endedPublicScans = await deps.database
        .transaction()
        .execute((tx) => publicScanLifecycle.endSilent(tx, silence));
      // After the statement that ended them, in one call. A send that fails
      // fails the job's step, and its retry finds nothing left to end: a
      // visitor's email finds the scan ended when it next reads it instead.
      if (endedPublicScans.length > 0)
        await deps.endedPublisher.publish(
          endedPublicScans.map((scanId) => ({
            name: PUBLIC_SCAN_ENDED,
            data: { schemaVersion: 1 as const, scanId },
          })),
        );
      const queued = await queueDueScans(deps.database, {
        defaultIntervalDays: DEFAULT_INTERVAL_DAYS,
        now: at,
      });
      const { journeys } = deps;
      const endedJourneys = journeys ? await journeys.endLongWaiting(at) : 0;
      // One transaction: each company's new scan, its `waiting` step, and
      // its journey when it has none to show.
      const { queuedFor, journeyIds } = await deps.database
        .transaction()
        .execute(async (tx) => {
          const companyIds = await queueDueCompanies(tx, {
            intervalDays: deps.leaderboardRescanIntervalDays,
            now: at,
          });
          return {
            queuedFor: companyIds,
            journeyIds: journeys
              ? await journeys.queueIfNoneShown(tx, {
                  companyIds,
                  trigger: 'scheduled',
                  now: at,
                })
              : [],
          };
        });
      return {
        endedSilent: [...endedWorkspaceScans, ...endedPublicScans],
        queued,
        queuedCompanies: queuedFor.length,
        journeyIds,
        endedJourneys,
      };
    },

    async stalledScoring(page) {
      const input = {
        sinceSeconds: SCORING_RESEND_SECONDS,
        now: now(),
        after: page.after,
        limit: page.limit,
      };
      const found =
        page.owner === 'workspace'
          ? await workspaceScanLifecycle.stillScoring(deps.database, input)
          : await publicScanLifecycle.stillScoring(deps.database, input);
      return found.map(({ ref, visitor }) => ({
        schemaVersion: 1 as const,
        ...ref,
        ...(ref.owner === 'public' && visitor
          ? { visitor: true as const }
          : {}),
      }));
    },
  };
}
