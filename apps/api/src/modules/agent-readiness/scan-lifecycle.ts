import type {
  AgentReadinessCoverage,
  AgentReadinessScanEnding,
  AgentReadinessScanState,
  AgentReadinessSurfaceKind,
  DatabaseExecutor,
} from '@agentrail/db';

/**
 * Who a scan belongs to, and how it is found again: a workspace's scan by both
 * scope predicates and its id, a public scan (a leaderboard company's) by its
 * id alone, because public scans belong to the platform and carry no tenant.
 */
export interface WorkspaceScanRef {
  readonly owner: 'workspace';
  readonly orgId: string;
  readonly workspaceId: string;
  readonly scanId: string;
}

export interface PublicScanRef {
  readonly owner: 'public';
  readonly scanId: string;
}

export type ScanRef = WorkspaceScanRef | PublicScanRef;

/** One URL a claimed scan was given, in the order it was given them. */
export interface ScanSurface {
  readonly surfaceId: string;
  readonly kind: AgentReadinessSurfaceKind;
  readonly url: string;
  readonly position: number;
}

interface ScanReportRecord {
  readonly ending: AgentReadinessScanEnding;
  readonly cause: string;
  readonly endedAt: Date;
  readonly coverage: AgentReadinessCoverage | null;
  readonly collectorImage: string;
  readonly collectionVersion: string | null;
  readonly chromeVersion: string | null;
  readonly now: Date;
}

/**
 * The writes one scan's life needs, for one kind of scan. The workspace's
 * scans and the public ones live in tables of their own; the execution,
 * schedule and scoring services hold the rules once and move either kind
 * through the repository for it.
 */
export interface ScanLifecycleRepository<Ref extends ScanRef> {
  /** The oldest waiting scans a worker may take, locked, skipping locked rows. */
  claimWaiting(executor: DatabaseExecutor, limit: number): Promise<Ref[]>;
  /** What each claimed scan covers, read now so it is fixed on the scan. */
  surfacesFor(
    executor: DatabaseExecutor,
    scans: readonly Ref[],
  ): Promise<ReadonlyMap<string, readonly ScanSurface[]>>;
  insertSurfaces(
    executor: DatabaseExecutor,
    scans: ReadonlyArray<{
      readonly ref: Ref;
      readonly surfaces: readonly ScanSurface[];
    }>,
  ): Promise<void>;
  markRunning(
    executor: DatabaseExecutor,
    input: {
      readonly scans: readonly Ref[];
      readonly workerId: string;
      /**
       * The worker's key for this claim, kept on each scan it took; null from
       * a worker that sent none.
       */
      readonly claimKey: string | null;
      readonly budgetSeconds: number;
      readonly now: Date;
    },
  ): Promise<void>;
  /**
   * The scans a claim with this key already took for this worker and that
   * are still running, each with the URLs it was given: what a claim the
   * worker gave up on handed out.
   */
  claimedWith(
    executor: DatabaseExecutor,
    input: { readonly workerId: string; readonly claimKey: string },
  ): Promise<
    ReadonlyArray<{
      readonly ref: Ref;
      readonly surfaces: readonly ScanSurface[];
    }>
  >;
  /** A scan by its own server-minted id, locked; undefined when not this kind. */
  lockById(
    executor: DatabaseExecutor,
    scanId: string,
  ): Promise<
    | {
        readonly ref: Ref;
        readonly state: AgentReadinessScanState;
        readonly reportedAt: Date | null;
        /** A visitor started it: it is scored ahead of the others. */
        readonly visitor: boolean;
      }
    | undefined
  >;
  recordReport(
    executor: DatabaseExecutor,
    ref: Ref,
    report: ScanReportRecord,
  ): Promise<void>;
  insertEvidence(
    executor: DatabaseExecutor,
    ref: Ref,
    files: ReadonlyArray<{
      readonly key: string;
      readonly byteCount: string;
      readonly sha256: string;
    }>,
  ): Promise<void>;
  /**
   * Every running scan silent past its budget and the buffer, ended at once;
   * the ids of the scans it ended.
   */
  endSilent(
    executor: DatabaseExecutor,
    input: {
      readonly bufferSeconds: number;
      readonly cause: string;
      readonly now: Date;
    },
  ): Promise<readonly string[]>;
  /**
   * Every scan still being scored this long after its report, for its
   * scoring to be sent again: a run Inngest never started (its executions
   * cap, a lost event) leaves a scan holding its one active place for good.
   */
  stillScoring(
    executor: DatabaseExecutor,
    input: {
      readonly sinceSeconds: number;
      readonly now: Date;
      /** The page: scans after this id, in id order. */
      readonly after: string | null;
      readonly limit: number;
    },
  ): Promise<ReadonlyArray<{ readonly ref: Ref; readonly visitor: boolean }>>;
  isBeingScored(executor: DatabaseExecutor, ref: Ref): Promise<boolean>;
  /**
   * The scan's score. For a public scan, its company's current score and
   * current scan too: the caller runs this in one transaction, so the two
   * never disagree.
   */
  recordScore(
    executor: DatabaseExecutor,
    ref: Ref,
    input: {
      readonly score: number;
      /** Null when it could not be written. */
      readonly summary: string | null;
      readonly now: Date;
    },
  ): Promise<void>;
  recordSignInRequired(
    executor: DatabaseExecutor,
    ref: Ref,
    input: { readonly cause: string; readonly now: Date },
  ): Promise<void>;
  recordScoringFailure(
    executor: DatabaseExecutor,
    ref: Ref,
    input: { readonly cause: string; readonly now: Date },
  ): Promise<void>;
}
