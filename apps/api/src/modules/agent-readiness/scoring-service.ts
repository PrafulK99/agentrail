import type { SummaryFacts } from '@agentrail/agent-readiness';
import type { BlobStore } from '@agentrail/blob-storage';
import { createBlobStore } from '@agentrail/blob-storage/construction';
import type { BlobStoreFactory } from '../../ports/blob-store-factory.js';
import type { AgentReadinessScanStep } from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { NonRetriableError } from 'inngest';

import type { ReadinessConfig } from '../../plugins/config.js';
import type { CompanyDetails } from './company-category-service.js';
import {
  evidenceStoreConfiguration,
  readScoringInputs,
  type ScoringInputs,
} from './evidence-store.js';
import {
  PUBLIC_SCAN_ENDED,
  type PublicScanEndedPublisher,
} from './public-scan-events.js';
import {
  fillCompanyDetails,
  reachPublicScanStep,
  recordShownResult,
} from './public-scan-repository.js';
import type { ScanRef } from './scan-lifecycle.js';
import { onScanLifecycle } from './scan-owners.js';
import { evidencePrefix, SCORING_FAILED_CAUSE } from './scan-policy.js';
import type { ScoringThreadOutput } from './scoring-thread.js';
import { startScoringThread } from './scoring-worker.js';

/**
 * Scoring a finished scan, once, outside any request.
 *
 * The engine runs on a fresh `worker_threads` thread per scan. The process
 * counts live threads, so the job can retry elsewhere when this task is full.
 * The thread has its own V8 old-generation limit.
 *
 * **Which failures are final.** Only storage that did not answer
 * (`BlobBackendError`) can change on a second try, so only it is thrown for
 * Inngest to retry. Everything else -- an engine error, an evidence file
 * missing from storage, the thread running out of memory -- fails the same
 * way every time, so it comes back as `failed` with its error, which the job
 * throws as `ReadinessScoringFailedError`, and the scan ends failed. An error
 * crossing the thread keeps its `name` and own fields but not its class
 * (measured, Node 24.19), so it is told apart by name.
 */

export type ScoringOutcome =
  | {
      readonly kind: 'scored';
      readonly score: number;
      /** Null when no layer has a counted check that is not a bonus. */
      readonly summaryFacts: SummaryFacts | null;
    }
  /** The scanned MCP server or MCP App asks for sign-in: no score. */
  | { readonly kind: 'sign_in_required' }
  /** The thread's error: the engine's, a missing evidence file's, or running out of memory. */
  | { readonly kind: 'failed'; readonly error: unknown }
  /** Every scoring thread slot in this process is occupied. */
  | { readonly kind: 'busy' }
  /** Nothing to score: the scan is not being scored (already ended, or gone). */
  | { readonly kind: 'skipped' };

/** What scoring ends a scan with: a score and its summary, or no score. */
export type RecordedOutcome =
  | {
      readonly kind: 'scored';
      readonly score: number;
      /** Null when it could not be written. */
      readonly summary: string | null;
      /**
       * A public scan's company's category and name from its homepage; null when there was nothing to fill.
       */
      readonly company: CompanyDetails | null;
    }
  | { readonly kind: 'sign_in_required' };

/** The parts of scoring a visitor's page shows, in the order they begin. */
export type ScoringStep = Extract<
  AgentReadinessScanStep,
  'product_facts' | 'developer_checks' | 'lookups' | 'checks' | 'summary'
>;

export interface ReadinessScoringService {
  /** Whether the scan is still waiting to be scored; nothing to do otherwise. */
  isBeingScored(scan: ScanRef): Promise<boolean>;
  /**
   * A public scan still being scored began `step`. Only public scans keep
   * their steps: a workspace scan's are not written.
   */
  reached(scan: ScanRef, step: ScoringStep): Promise<void>;
  /**
   * What the scan's engine scores from, read back from beside its evidence,
   * where the steps before the engine wrote it.
   */
  readInputs(scan: ScanRef): Promise<ScoringInputs>;
  score(scan: ScanRef, recorded: ScoringInputs): Promise<ScoringOutcome>;
  /**
   * One transaction: the scan's score and ending, and its summary -- and for
   * a public scan, its company's current score, and its category and name
   * where they are still missing. A public scan is then told it ended.
   */
  record(scan: ScanRef, outcome: RecordedOutcome): Promise<void>;
  /**
   * The scan ends failed, in our own sentence; a public one is then told it
   * ended. The caller logs what went wrong.
   */
  recordFailure(scan: ScanRef): Promise<void>;
}

/** The ending's cause for a scan of an address that asks for sign-in. */
export const SIGN_IN_REQUIRED_CAUSE =
  'the scanned address is an MCP server or MCP App that asks for sign-in, so there is nothing the scan may read';

export function createReadinessScoringService(deps: {
  readonly database: DatabaseRuntime['db'];
  readonly readiness: ReadinessConfig;
  /** One on the all-in-one API, two on the dedicated Inngest worker. */
  readonly engineCapacity?: 1 | 2;
  readonly blobStoreFactory?: BlobStoreFactory;
  readonly blobStoreFactoryModule?: string;
  /** Tells whoever waits on a public scan that it ended. */
  readonly endedPublisher: PublicScanEndedPublisher;
  /**
   * The thread's compiled file. Built next to this one; a test running from
   * sources passes the built file instead.
   */
  readonly threadUrl?: URL;
  readonly now?: () => Date;
}): ReadinessScoringService {
  const now = deps.now ?? (() => new Date());
  const threadUrl =
    deps.threadUrl ?? new URL('./scoring-thread.js', import.meta.url);
  const engineCapacity = deps.engineCapacity ?? 1;

  const openBlobStore = deps.blobStoreFactory ?? createBlobStore;
  let store: Promise<BlobStore> | undefined;

  return {
    isBeingScored: (scan) => isBeingScored(scan),
    async readInputs(scan) {
      store ??= openBlobStore(evidenceStoreConfiguration(deps.readiness));
      return readScoringInputs(await store, evidencePrefix(scan));
    },
    async reached(scan, step) {
      if (scan.owner !== 'public') return;
      await reachPublicScanStep(deps.database, {
        scanId: scan.scanId,
        state: 'scoring',
        step,
        now: now(),
      });
    },
    async score(scan, recorded) {
      if (!(await isBeingScored(scan))) return { kind: 'skipped' };
      let output: ScoringThreadOutput | undefined;
      try {
        output = await startScoringThread(threadUrl, engineCapacity, {
          store: evidenceStoreConfiguration(deps.readiness),
          prefix: evidencePrefix(scan),
          ...(deps.blobStoreFactoryModule
            ? { blobStoreFactoryModule: deps.blobStoreFactoryModule }
            : {}),
          siteFacts: recorded.siteFacts,
          lookups: recorded.lookups,
          checkAnswers: recorded.checkAnswers,
        });
      } catch (error: unknown) {
        if (error instanceof Error && error.name === 'BlobBackendError')
          throw error;
        return { kind: 'failed', error };
      }
      if (output === undefined) return { kind: 'busy' };
      if (output.score === null) return { kind: 'sign_in_required' };
      // Written here, beside `result.json`, rather than carried to the
      // record step: the job's steps keep what they return.
      if (scan.owner === 'public')
        await recordShownResult(deps.database, {
          scanId: scan.scanId,
          shown: output.shown,
        });
      return {
        kind: 'scored',
        score: output.score,
        summaryFacts: output.summaryFacts,
      };
    },
    // One transaction: a public scan's score and its company's current
    // score are written together, or neither is.
    async record(scan, outcome) {
      await deps.database.transaction().execute(async (tx) => {
        await onScanLifecycle(scan, (lifecycle, ref) =>
          outcome.kind === 'scored'
            ? lifecycle.recordScore(tx, ref, {
                score: outcome.score,
                summary: outcome.summary,
                now: now(),
              })
            : lifecycle.recordSignInRequired(tx, ref, {
                cause: SIGN_IN_REQUIRED_CAUSE,
                now: now(),
              }),
        );
        if (
          outcome.kind === 'scored' &&
          outcome.company &&
          scan.owner === 'public'
        )
          await fillCompanyDetails(tx, scan, {
            ...outcome.company,
            now: now(),
          });
      });
      await tellEnded(scan);
    },
    // One transaction: a public scan's ending and its `ended` step.
    async recordFailure(scan) {
      await deps.database.transaction().execute((tx) =>
        onScanLifecycle(scan, (lifecycle, ref) =>
          lifecycle.recordScoringFailure(tx, ref, {
            cause: SCORING_FAILED_CAUSE,
            now: now(),
          }),
        ),
      );
      await tellEnded(scan);
    },
  };

  /**
   * After the commit. A send that fails fails the step, which Inngest runs
   * again: writing the ending again changes nothing, and the send is tried
   * again.
   */
  async function tellEnded(scan: ScanRef): Promise<void> {
    if (scan.owner !== 'public') return;
    await deps.endedPublisher.publish([
      {
        name: PUBLIC_SCAN_ENDED,
        data: { schemaVersion: 1, scanId: scan.scanId },
      },
    ]);
  }

  function isBeingScored(scan: ScanRef): Promise<boolean> {
    return onScanLifecycle(scan, (lifecycle, ref) =>
      lifecycle.isBeingScored(deps.database, ref),
    );
  }
}

/**
 * A scan could not be scored, for a reason no second try changes; the
 * thread's error is its cause. Inngest stops at once, and the scan ends failed.
 */
export class ReadinessScoringFailedError extends NonRetriableError {
  override readonly name = 'ReadinessScoringFailedError';

  constructor(threadError: unknown) {
    super(`Scoring the scan failed: ${causeOf(threadError)}`, {
      cause: threadError,
    });
  }
}

/** The error's own words; a thread only ever throws `Error`s. */
function causeOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
