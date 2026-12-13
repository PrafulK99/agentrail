import {
  captureRequestUrlsSchema,
  type AgentReadinessAssignment,
  type AgentReadinessCaptureAssignment,
  type AgentReadinessCaptureReport,
  type AgentReadinessCaptureReportResponse,
  type AgentReadinessClaimRequest,
  type AgentReadinessReport,
  type AgentReadinessReportResponse,
  type AgentReadinessStage,
  type AgentReadinessStageResponse,
  type AgentReadinessScanAssignment,
} from '@agentrail/contracts';
import type { DatabaseExecutor, DatabaseRuntime } from '@agentrail/db';

import { InvariantViolationError } from '../../errors/index.js';
import {
  CAPTURE_BUDGET_SECONDS,
  CAPTURE_PREFIX,
  captureRequestsClaimedWith,
  claimWaitingCaptureRequests,
  recordCaptureReport,
  type CapturePath,
  type CaptureReportedPublisher,
} from '../brand-vaults/index.js';
import {
  publicScanLifecycle,
  reachPublicScanStep,
} from './public-scan-repository.js';
import type {
  ScanLifecycleRepository,
  ScanRef,
  ScanSurface,
} from './scan-lifecycle.js';
import { onScanLifecycle } from './scan-owners.js';
import {
  evidencePrefix,
  SCAN_BUDGET_SECONDS,
  SCORING_FAILED_CAUSE,
} from './scan-policy.js';
import {
  PUBLIC_SCAN_ENDED,
  type PublicScanEndedPublisher,
} from './public-scan-events.js';
import { lockClaimKey, workspaceScanLifecycle } from './scan-repository.js';
import { SCAN_REPORTED, type ScoringPublisher } from './scoring-events.js';

/** A finished scan could not be handed to scoring; the scan is marked failed. */
class ReadinessScoringHandoffError extends Error {
  override readonly name = 'ReadinessScoringHandoffError';
}

/**
 * Handing scans to readiness workers and taking their endings back, for
 * both kinds of scan: a workspace's and the platform's public scans of
 * leaderboard companies.
 *
 * **Nothing assigns work; workers ask for it**, saying how much room they
 * have. Workspace scans are handed out first; public scans fill only the room
 * left, and the Brand Vault's capture requests the room left after them. A worker is never handed a tenant: it holds a scan id and an evidence
 * prefix, both minted here, and every later call re-derives who the scan
 * belongs to from its row.
 *
 * **A claim is answered once per key.** The worker mints a key for each claim
 * and sends it again when the claim failed or timed out; every row a claim
 * takes keeps its key. A claim first takes a transaction lock on its key, so
 * one sent again while the first is still open waits for it to commit; then a
 * claim whose key already took rows still running for that worker is
 * answered with them and claims nothing more. So a claim the API committed
 * after the worker gave up on it is never left running with no worker. A
 * worker deployed before this sends no key, and its claim reads as before:
 * no lock, no lookup, and null kept on what it takes.
 *
 * **There is no heartbeat.** A report is taken while the scan is running; the
 * hourly job, or "Scan now", ends a scan whose worker has been silent past its
 * budget and a buffer, and only a report after that is refused (`lost`).
 */
export interface ReadinessExecutionService {
  claim(input: AgentReadinessClaimRequest): Promise<AgentReadinessAssignment[]>;
  report(input: AgentReadinessReport): Promise<AgentReadinessReportResponse>;
  /**
   * What a capture read. The request is locked by its own id and ended with
   * the results, and every read document gets its `brand_captures` row, in
   * one transaction; `capture.reported` is sent after it commits.
   */
  reportCapture(
    input: AgentReadinessCaptureReport,
  ): Promise<AgentReadinessCaptureReportResponse>;
  /**
   * A reading step the worker forwards as its collector begins it. A running
   * public scan keeps it; a workspace scan's is answered and not kept; a scan
   * no longer running refuses it, as it refuses a late report. It is not a
   * heartbeat: silence is still judged from the claim.
   */
  stage(input: AgentReadinessStage): Promise<AgentReadinessStageResponse>;
}

/**
 * Takes up to `limit` waiting scans of one kind: their URLs read now and
 * fixed on each scan, so a later change never rewrites what it covers, and
 * each marked running. Sequential: every query runs on the transaction's one
 * connection.
 */
async function claimFrom<Ref extends ScanRef>(
  tx: DatabaseExecutor,
  lifecycle: ScanLifecycleRepository<Ref>,
  input: {
    workerId: string;
    claimKey: string | null;
    limit: number;
    now: Date;
  },
): Promise<AgentReadinessScanAssignment[]> {
  const scans = await lifecycle.claimWaiting(tx, input.limit);
  if (scans.length === 0) return [];
  const surfaces = await lifecycle.surfacesFor(tx, scans);
  const claimed = scans.map((ref) => {
    const own = surfaces.get(ref.scanId);
    if (!own)
      throw new InvariantViolationError(
        `scan ${ref.scanId} was claimed but has nothing to scan`,
      );
    return { ref, surfaces: own };
  });
  await lifecycle.insertSurfaces(tx, claimed);
  await lifecycle.markRunning(tx, {
    scans,
    workerId: input.workerId,
    claimKey: input.claimKey,
    budgetSeconds: SCAN_BUDGET_SECONDS,
    now: input.now,
  });
  return claimed.map(({ ref, surfaces: own }) => scanAssignment(ref, own));
}

function scanAssignment(
  ref: ScanRef,
  surfaces: readonly ScanSurface[],
): AgentReadinessScanAssignment {
  return {
    kind: 'scan',
    scanId: ref.scanId,
    surfaces: surfaces.map((surface) => ({
      id: surface.surfaceId,
      kind: surface.kind,
      url: surface.url,
    })),
    budgetSeconds: SCAN_BUDGET_SECONDS,
    evidencePrefix: evidencePrefix(ref),
  };
}

function captureAssignment(request: {
  readonly id: string;
  readonly urls: unknown;
}): AgentReadinessCaptureAssignment {
  return {
    kind: 'capture',
    captureRequestId: request.id,
    urls: captureRequestUrlsSchema.parse(request.urls),
    budgetSeconds: CAPTURE_BUDGET_SECONDS,
    evidencePrefix: CAPTURE_PREFIX,
  };
}

/**
 * What an earlier claim with this key took that is still running, in the
 * order a claim hands work out: workspace scans, public scans, captures.
 */
async function claimedWith(
  tx: DatabaseExecutor,
  input: { workerId: string; claimKey: string },
): Promise<AgentReadinessAssignment[]> {
  const workspace = await workspaceScanLifecycle.claimedWith(tx, input);
  const platform = await publicScanLifecycle.claimedWith(tx, input);
  const captures = await captureRequestsClaimedWith(tx, input.claimKey);
  return [
    ...workspace.map(({ ref, surfaces }) => scanAssignment(ref, surfaces)),
    ...platform.map(({ ref, surfaces }) => scanAssignment(ref, surfaces)),
    ...captures.map(captureAssignment),
  ];
}

type ReportDecision =
  | { readonly kind: 'lost' }
  | { readonly kind: 'replayed' }
  | {
      readonly kind: 'replayed-scoring';
      readonly scan: ScanRef;
      readonly visitor: boolean;
    }
  | {
      readonly kind: 'recorded';
      readonly scan: ScanRef;
      readonly visitor: boolean;
    };

/**
 * The report, against the scan it names, in the transaction that locked it.
 * Already past running, by one of two writers: a scan the API ended for
 * silence never had a report, and this one is `lost`. The worker's own report
 * arriving twice (its first answer was lost on the way back) is `replayed`:
 * everything it carries is stored. If the scan is still waiting to be scored,
 * the first hand-off may never have left this process (it died between the
 * commit and the send), so it is handed over again; scoring a scan that is no
 * longer `scoring` does nothing, so a second hand-off that goes through
 * changes nothing.
 */
async function recordOn<Ref extends ScanRef>(
  tx: DatabaseExecutor,
  lifecycle: ScanLifecycleRepository<Ref>,
  locked: {
    readonly ref: Ref;
    readonly state: string;
    readonly reportedAt: Date | null;
    readonly visitor: boolean;
  },
  input: AgentReadinessReport,
  now: Date,
): Promise<ReportDecision> {
  if (locked.state !== 'running') {
    if (locked.reportedAt === null) return { kind: 'lost' };
    return locked.state === 'scoring'
      ? {
          kind: 'replayed-scoring',
          scan: locked.ref,
          visitor: locked.visitor,
        }
      : { kind: 'replayed' };
  }
  await lifecycle.recordReport(tx, locked.ref, {
    ending: input.ending,
    cause: input.endingCause,
    endedAt: new Date(input.endedAt),
    coverage: input.coverage ?? null,
    collectorImage: input.ran.collectorImage,
    collectionVersion: input.ran.collectionVersion,
    chromeVersion: input.ran.chromeVersion,
    now,
  });
  await lifecycle.insertEvidence(tx, locked.ref, input.evidence);
  return { kind: 'recorded', scan: locked.ref, visitor: locked.visitor };
}

export function createReadinessExecutionService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly publisher: ScoringPublisher;
  /** Tells the research run waiting on a capture request that it was reported. */
  readonly capturePublisher: CaptureReportedPublisher;
  /** On `sandbox`, capture requests are read by sandboxes and never claimed here. */
  readonly capturePath: CapturePath;
  /** Tells whoever waits on a public scan that it ended. */
  readonly endedPublisher: PublicScanEndedPublisher;
  readonly now?: () => Date;
}): ReadinessExecutionService {
  const now = deps.now ?? (() => new Date());

  return {
    claim: (input) =>
      deps.database.transaction().execute(async (tx) => {
        // The worker gave up on a claim with this key (it timed out) that
        // may have committed, or may still be open: the lock waits for it,
        // then it is answered with what it took, nothing more.
        if (input.claimKey !== undefined) {
          await lockClaimKey(tx, input.claimKey);
          const held = await claimedWith(tx, {
            workerId: input.workerId,
            claimKey: input.claimKey,
          });
          if (held.length > 0) return held;
        }
        const claimKey = input.claimKey ?? null;
        const at = now();
        const workspace = await claimFrom(tx, workspaceScanLifecycle, {
          workerId: input.workerId,
          claimKey,
          limit: input.capacity,
          now: at,
        });
        const room = input.capacity - workspace.length;
        if (room === 0) return workspace;
        const platform = await claimFrom(tx, publicScanLifecycle, {
          workerId: input.workerId,
          claimKey,
          limit: room,
          now: at,
        });
        const left = room - platform.length;
        if (left === 0) return [...workspace, ...platform];
        // Capture requests come third: a customer's "Scan now" goes first.
        const captures = await claimWaitingCaptureRequests(tx, {
          limit: left,
          now: at,
          path: deps.capturePath,
          claimKey,
        });
        return [...workspace, ...platform, ...captures.map(captureAssignment)];
      }),

    reportCapture: ({ captureRequestId, results, failure }) =>
      recordCaptureReport(
        { database: deps.database, publisher: deps.capturePublisher, now },
        {
          captureRequestId,
          results,
          ...(failure === undefined ? {} : { failure }),
        },
      ),

    stage: (input) =>
      deps.database
        .transaction()
        .execute(async (tx): Promise<AgentReadinessStageResponse> => {
          // Looked for as a report looks: the workspace table, then the
          // public one. The public scan is locked, so a report taken at the
          // same moment comes wholly before this step or wholly after it.
          if (await workspaceScanLifecycle.lockById(tx, input.scanId))
            return { kind: 'not_recorded' };
          const platform = await publicScanLifecycle.lockById(tx, input.scanId);
          if (platform?.state !== 'running') return { kind: 'lost' };
          await reachPublicScanStep(tx, {
            scanId: input.scanId,
            state: 'running',
            step: input.step,
            now: now(),
          });
          return { kind: 'recorded' };
        }),

    async report(input) {
      const at = now();
      // The id names a workspace's scan or a public one; it is looked for in
      // the workspace table first, then the public one.
      const decided = await deps.database
        .transaction()
        .execute(async (tx): Promise<ReportDecision> => {
          const workspace = await workspaceScanLifecycle.lockById(
            tx,
            input.scanId,
          );
          if (workspace)
            return recordOn(tx, workspaceScanLifecycle, workspace, input, at);
          const platform = await publicScanLifecycle.lockById(tx, input.scanId);
          if (platform)
            return recordOn(tx, publicScanLifecycle, platform, input, at);
          return { kind: 'lost' };
        });
      if (decided.kind === 'lost' || decided.kind === 'replayed')
        return { kind: decided.kind };
      if (decided.kind === 'replayed-scoring') {
        await handToScoring(decided.scan, decided.visitor);
        return { kind: 'replayed' };
      }
      if (input.ending === 'finished')
        await handToScoring(decided.scan, decided.visitor);
      // Any other ending ends a scan here, unscored. Sent after the commit;
      // a send that fails reaches the worker, whose repeat is `replayed`,
      // and a visitor's email still finds the scan ended when it next reads.
      else if (decided.scan.owner === 'public')
        await deps.endedPublisher.publish([
          {
            name: PUBLIC_SCAN_ENDED,
            data: { schemaVersion: 1, scanId: decided.scan.scanId },
          },
        ]);
      return { kind: 'recorded' };
    },
  };

  /**
   * The event send is a network call, so it happens after the report has
   * committed. A send that fails would leave the scan `scoring` with nothing
   * to score it, so the scan ends failed, in our own sentence, before the
   * error (logged with the request) reaches the worker, which then sends its report again and is told
   * `replayed`. A process that dies before the send can say nothing; the
   * worker's repeated report hands the scan over again (`report` above).
   */
  async function handToScoring(scan: ScanRef, visitor: boolean): Promise<void> {
    try {
      await deps.publisher.publish({
        name: SCAN_REPORTED,
        data: {
          schemaVersion: 1,
          ...scan,
          ...(scan.owner === 'public' && visitor
            ? { visitor: true as const }
            : {}),
        },
      });
    } catch (error: unknown) {
      // One transaction: a public scan's ending and its `ended` step.
      await deps.database.transaction().execute((tx) =>
        onScanLifecycle(scan, (lifecycle, ref) =>
          lifecycle.recordScoringFailure(tx, ref, {
            cause: SCORING_FAILED_CAUSE,
            now: now(),
          }),
        ),
      );
      throw new ReadinessScoringHandoffError(
        'a finished scan could not be handed to scoring',
        { cause: error },
      );
    }
  }
}
