import type { AdminLeaderboardRescan } from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { auditWriter } from '../../audit/audit-writer.js';
import type { ScanJourneys } from '../agent-journeys/index.js';
import { supportAttribution } from '../auth-sync-operations/support-context.js';
import {
  findActivePublicScan,
  insertAskedScan,
  lockListedCompany,
  type PublicScanSummary,
} from './public-scan-repository.js';

import type { WakeReadiness } from './work-events.js';
const COMPANY_RESOURCE = 'leaderboard_company';
const RESCAN_REQUESTED = 'leaderboard_company.rescan_requested';

/**
 * A scan's insert was refused by the one-active index twice, with no active
 * scan read between: something other than an active scan holds the
 * company's place, which nothing here expects.
 */
class PublicRescanConflictError extends Error {
  override readonly name = 'PublicRescanConflictError';
}

/** A scan someone asked for: started now, or the one already active. */
export interface AskedScan {
  readonly started: boolean;
  readonly scan: PublicScanSummary;
}

/**
 * A new public scan of a company, waiting for a worker; or, while one of its
 * scans is waiting, running or being scored, that scan.
 * Run inside the caller's transaction, which already holds the company's row
 * locked: every writer that locks both a company and its scan takes the
 * company first.
 */
export async function startOrJoinPublicScan(
  tx: DatabaseExecutor,
  input: {
    readonly companyId: string;
    readonly trigger: 'operator_rescan' | 'visitor';
    readonly now: Date;
  },
): Promise<AskedScan> {
  const first = await insertAskedScan(tx, input);
  if (first) return { started: true, scan: first };
  // The one-active index refused it: the company's row is locked, so no
  // other scan can start, but the active one can still end.
  const active = await findActivePublicScan(tx, input.companyId);
  if (active) return { started: false, scan: active };
  // It ended between the insert and the read: the place is free.
  const second = await insertAskedScan(tx, input);
  if (second) return { started: true, scan: second };
  throw new PublicRescanConflictError(
    `a scan of company ${input.companyId} conflicted twice with no scan active`,
  );
}

type RescanOutcome =
  | { readonly kind: 'done'; readonly value: AdminLeaderboardRescan }
  /** No listed company has this id: it does not exist, or was removed. */
  | { readonly kind: 'not_found' };

/** What an operator does to a company's public scans. */
export interface PublicScanService {
  /**
   * A new public scan, waiting for a worker; or, while one of the company's
   * scans is waiting, running or being scored, that scan.
   */
  rescan(operatorRef: string, companyId: string): Promise<RescanOutcome>;
}

function scanOf(row: PublicScanSummary): AdminLeaderboardRescan['scan'] {
  return {
    id: row.id,
    state: row.state,
    trigger: row.trigger,
    createdAt: row.created_at.toISOString(),
  };
}

export function createPublicScanService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly wakeReadiness?: WakeReadiness;
  /**
   * Present where agent journeys run: a started rescan of a company with no
   * featured journey to show gets one.
   */
  readonly journeys?: Pick<ScanJourneys, 'queueIfNoneShown' | 'announce'>;
  readonly now?: () => Date;
}): PublicScanService {
  const now = deps.now ?? (() => new Date());
  return {
    async rescan(operatorRef, companyId) {
      const { journeys } = deps;
      const done = await deps.database.transaction().execute(async (tx) => {
        // Locked, so a removal cannot slip in between.
        const company = await lockListedCompany(tx, companyId);
        if (!company) return { kind: 'not_found' as const };
        const at = now();
        const asked = await startOrJoinPublicScan(tx, {
          companyId,
          trigger: 'operator_rescan',
          now: at,
        });
        const journeyIds =
          asked.started && journeys
            ? await journeys.queueIfNoneShown(tx, {
                companyIds: [companyId],
                trigger: 'operator_rescan',
                now: at,
              })
            : [];
        if (asked.started)
          await auditWriter.append(tx, {
            orgId: null,
            attribution: supportAttribution(operatorRef),
            action: RESCAN_REQUESTED,
            resourceType: COMPANY_RESOURCE,
            resourceId: companyId,
            metadata: { scanId: asked.scan.id },
            correlationId: null,
          });
        return {
          kind: 'done' as const,
          value: { started: asked.started, scan: scanOf(asked.scan) },
          journeyIds,
        };
      });
      if (done.kind === 'not_found') return done;
      if (done.value.started) await deps.wakeReadiness?.();
      // After the commit, as every event is sent.
      if (journeys) await journeys.announce(done.journeyIds);
      return { kind: done.kind, value: done.value };
    },
  };
}
