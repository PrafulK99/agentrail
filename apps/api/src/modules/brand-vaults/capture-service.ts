import type { Readable } from 'node:stream';
import {
  type BlobBackendError,
  BlobConflictError,
  BlobIntegrityError,
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import {
  captureRequestUrlsSchema,
  type BrandCaptureSandboxInput,
  type BrandCaptureSandboxReport,
} from '@agentrail/contracts';
import type { DatabaseRuntime } from '@agentrail/db';
import { mintCaptureToken } from '@agentrail/simulation-tokens';

import {
  CaptureSandboxBusyError,
  CaptureSandboxStartError,
  type CaptureSandboxes,
} from '../../ports/capture-sandbox.js';
import {
  CAPTURE_BUDGET_SECONDS,
  CAPTURE_SILENCE_BUFFER_SECONDS,
  captureKey,
  claimCaptureRequestForSandbox,
  endCaptureRequestWithResults,
  endWaitingCaptureRequest,
  findCaptureRequest,
  insertCaptures,
  lockCaptureRequestById,
  returnCaptureRequestToWaiting,
} from './capture-repository.js';
import { isStorageRefusal } from './attempts/attempt-record-store.js';
import {
  CAPTURE_REPORTED,
  type CaptureReportedPublisher,
} from './version-events.js';

export type { CapturePath } from './capture-repository.js';

/**
 * How long the capture function waits for a sandbox's report: the request's
 * budget and the silence buffer research already uses, after which research
 * ends a silent request.
 */
export const CAPTURE_REPORT_WAIT_MS =
  (CAPTURE_BUDGET_SECONDS + CAPTURE_SILENCE_BUFFER_SECONDS) * 1000;

interface Scope {
  readonly orgId: string;
  readonly workspaceId: string;
}

/** What the API answers a capture report: taken, taken before, or the request ended without it. */
export type CaptureReportOutcome = {
  readonly kind: 'recorded' | 'replayed' | 'lost';
};

/**
 * What a capture read, from either reader: the readiness worker's route and
 * the sandbox's route both come here, so the rows each writes are the same.
 * The request is locked by its id (and, from a sandbox, its token's scope)
 * and ended with the results, and every read document gets its
 * `brand_captures` row, in one transaction; `capture.reported` is sent
 * after it commits.
 */
export async function recordCaptureReport(
  deps: {
    readonly database: DatabaseRuntime['db'];
    readonly publisher: CaptureReportedPublisher;
    readonly now: () => Date;
  },
  input: BrandCaptureSandboxReport & {
    readonly captureRequestId: string;
    /** The sandbox's token's scope; the worker's report carries none. */
    readonly scope?: Scope;
  },
): Promise<CaptureReportOutcome> {
  const at = deps.now();
  const decided = await deps.database.transaction().execute(async (tx) => {
    const locked = await lockCaptureRequestById(
      tx,
      input.captureRequestId,
      input.scope,
    );
    if (!locked) return { kind: 'lost' as const };
    // Already past running, by one of two writers: the reader's own
    // report arriving twice (its first answer was lost on the way back)
    // left results, and it is `replayed`; the research function, ending
    // it for silence, or the run's failure, left a cause instead, and
    // this report is `lost`. So is a repeat of the reader's own failure
    // report, which left a cause too: either way the reader stops.
    if (locked.state !== 'running')
      return {
        kind:
          locked.results === null ? ('lost' as const) : ('replayed' as const),
      };
    const scope = {
      orgId: locked.org_id,
      workspaceId: locked.workspace_id,
      requestId: locked.id,
    };
    await endCaptureRequestWithResults(tx, {
      ...scope,
      results: input.results,
      failureCause: input.failure?.cause ?? null,
      now: at,
    });
    await insertCaptures(
      tx,
      input.results.flatMap((result) =>
        result.status === 'read'
          ? [
              {
                url: result.url,
                finalUrl: result.finalUrl,
                sha256: result.sha256,
                fetchedAt: at,
              },
            ]
          : [],
      ),
    );
    return { kind: 'recorded' as const, ...scope };
  });
  if (decided.kind !== 'recorded') return { kind: decided.kind };
  // After the commit. A send that fails reaches the reader, whose repeat
  // is `replayed`; the research function reads the row after every wait,
  // so a lost event costs only the wait's timeout.
  await deps.publisher.publish({
    name: CAPTURE_REPORTED,
    data: {
      schemaVersion: 1,
      orgId: decided.orgId,
      workspaceId: decided.workspaceId,
      captureRequestId: decided.requestId,
    },
  });
  return { kind: 'recorded' };
}

/**
 * The cause a request ends with when its sandbox could not start: the
 * worker's own sentence for a collector that could not start
 * (`SCAN_CAUSES.couldNotStart`), so research reads it as a failed round,
 * as it does on the worker path.
 */
export const CAPTURE_NOT_STARTED_CAUSE =
  'The scan could not start because of a problem on our side. Try scanning again.';

/**
 * The collector's page concurrency in a sandbox: the readiness worker's
 * default (`ARGUS_READINESS_PAGE_CONCURRENCY`), so both paths read alike.
 */
const CAPTURE_PAGE_CONCURRENCY = 4;
/** The sandbox's vCPUs, to be set from the measured run. */
const CAPTURE_VCPUS = 2;

/**
 * What became of a document the sandbox sent. `storage_refused`: S3 refused
 * it for good (`isStorageRefusal`), and the request has ended with
 * `CAPTURE_STORAGE_REFUSED_CAUSE`; the caller reports the error once, then
 * wakes research with `announce`.
 */
export type CaptureDocumentOutcome =
  | { readonly kind: 'stored' | 'bad_name' | 'ended' }
  | { readonly kind: 'storage_refused'; readonly error: BlobBackendError };

/**
 * The cause a request ends with when storage refused one of its documents:
 * research reads it as a failed round, as it reads a scan that could not
 * start.
 */
export const CAPTURE_STORAGE_REFUSED_CAUSE =
  'The scan could not be saved because of a problem on our side. Try scanning again.';

export type CaptureStartOutcome =
  | { readonly kind: 'started'; readonly timeLimitMs: number }
  | { readonly kind: 'busy'; readonly retryAt: string | null }
  | { readonly kind: 'ended' }
  | { readonly kind: 'not_started'; readonly error: CaptureSandboxStartError };

/**
 * A capture request read in a Vercel Sandbox: the capture function's start
 * and stop, and the sandbox's document upload and report.
 */
export interface CaptureSandboxService {
  /** Signs and checks capture tokens; held by this API alone. */
  readonly tokenSecret: string;
  /** Claims the request and starts its sandbox. */
  start(scope: Scope, captureRequestId: string): Promise<CaptureStartOutcome>;
  stop(captureRequestId: string): Promise<void>;
  /**
   * Ends a claimed request whose sandbox could not start, with the worker's
   * could-not-start cause, and wakes research, which reads a failed round.
   */
  endUnstarted(scope: Scope, captureRequestId: string): Promise<void>;
  /**
   * Ends a request the capture function gave up on while it was still
   * waiting, the same way; one claimed or ended is left as it is.
   */
  endWaiting(scope: Scope, captureRequestId: string): Promise<void>;
  /** Wakes research on an ended request: `brand-vault/capture.reported`. */
  announce(scope: Scope, captureRequestId: string): Promise<void>;
  /**
   * One document the sandbox read, stored under its hash. `bad_name`: the
   * bytes are not what the name says. `ended`: the request takes no more.
   */
  storeDocument(
    scope: Scope,
    captureRequestId: string,
    document: {
      readonly sha256: string;
      readonly body: Readable;
      readonly byteCount: bigint;
    },
  ): Promise<CaptureDocumentOutcome>;
  report(
    scope: Scope,
    captureRequestId: string,
    report: BrandCaptureSandboxReport,
  ): Promise<CaptureReportOutcome>;
}

export function createCaptureSandboxService(deps: {
  readonly database: DatabaseRuntime['db'];
  /** The readiness evidence store, where the worker stores the same documents. */
  readonly store: BlobStore;
  readonly sandboxes: CaptureSandboxes;
  readonly publisher: CaptureReportedPublisher;
  readonly settings: {
    readonly tokenSecret: string;
    /** This API's origin, as the sandbox reaches it. */
    readonly publicUrl: string;
    /** The time Vercel gives the machine past the budget, and the token past that. */
    readonly marginSeconds: number;
  };
  readonly now?: () => Date;
}): CaptureSandboxService {
  const now = deps.now ?? (() => new Date());
  const marginMs = deps.settings.marginSeconds * 1000;
  const timeLimitMs = CAPTURE_BUDGET_SECONDS * 1000 + marginMs;
  const api = new URL(deps.settings.publicUrl);

  /** Wakes the research run waiting on the request; it reads the row. */
  const announce = (scope: Scope, captureRequestId: string) =>
    deps.publisher.publish({
      name: CAPTURE_REPORTED,
      data: { schemaVersion: 1, ...scope, captureRequestId },
    });

  return {
    tokenSecret: deps.settings.tokenSecret,

    async start(scope, captureRequestId) {
      const request = { ...scope, requestId: captureRequestId };
      const at = now();
      // Waiting: claimed now, so research's silence counts from here.
      // Running: an earlier try of this start claimed it, and its sandbox is
      // picked up by name. (Just after a flip back to `worker`, a worker may
      // have claimed a request a busy start put back to waiting; this then
      // starts a second reader, whose report is `replayed`. Accepted: a flip
      // is rare, and no column says who claimed a row.) Ended, or in a
      // workspace no claim may take: nothing to read.
      const claimed = await claimCaptureRequestForSandbox(deps.database, {
        ...request,
        now: at,
      });
      let urls = claimed?.urls;
      if (urls === undefined) {
        const row = await findCaptureRequest(deps.database, request);
        if (row?.state !== 'running') return { kind: 'ended' };
        urls = row.urls;
      }

      const token = mintCaptureToken({
        secret: deps.settings.tokenSecret,
        captureRequestId,
        orgId: scope.orgId,
        workspaceId: scope.workspaceId,
        expiresAt: new Date(at.getTime() + timeLimitMs + marginMs),
      });
      const input: BrandCaptureSandboxInput = {
        captureRequestId,
        urls: captureRequestUrlsSchema.parse(urls),
        budgetSeconds: CAPTURE_BUDGET_SECONDS,
        pageConcurrency: CAPTURE_PAGE_CONCURRENCY,
        // The entry appends `/internal/…`, and the firewall's path rule
        // matches only a path that starts with it, so the bare origin.
        reportOrigin: api.origin,
      };
      try {
        await deps.sandboxes.start({
          captureRequestId,
          input,
          timeLimitMs,
          vcpus: CAPTURE_VCPUS,
          credentialHeaders: [
            {
              host: api.host,
              pathPrefix: `/internal/brand-captures/${captureRequestId}/`,
              headers: { authorization: `Bearer ${token}` },
            },
          ],
        });
      } catch (error) {
        if (error instanceof CaptureSandboxBusyError) {
          // Not silent while it waits, by research's rule.
          await returnCaptureRequestToWaiting(deps.database, request);
          return {
            kind: 'busy',
            retryAt: error.retryAt?.toISOString() ?? null,
          };
        }
        if (!(error instanceof CaptureSandboxStartError)) throw error;
        // Ended by the caller after it has reported the error, so a failed
        // ending never loses Vercel's words.
        return { kind: 'not_started', error };
      }
      // Ended while Vercel was starting it (its research run failed or was
      // cancelled, say): the cancel's stop found no sandbox yet, and nothing
      // after this step runs, so this sandbox is stopped here.
      const after = await findCaptureRequest(deps.database, request);
      if (after?.state !== 'running') {
        await deps.sandboxes.stop(captureRequestId);
        return { kind: 'ended' };
      }
      return { kind: 'started', timeLimitMs };
    },

    async endUnstarted(scope, captureRequestId) {
      await endCaptureRequestWithResults(deps.database, {
        ...scope,
        requestId: captureRequestId,
        results: [],
        failureCause: CAPTURE_NOT_STARTED_CAUSE,
        now: now(),
      });
      await announce(scope, captureRequestId);
    },

    async endWaiting(scope, captureRequestId) {
      const ended = await endWaitingCaptureRequest(deps.database, {
        ...scope,
        requestId: captureRequestId,
        cause: CAPTURE_NOT_STARTED_CAUSE,
        now: now(),
      });
      if (ended) await announce(scope, captureRequestId);
    },

    stop: (captureRequestId) => deps.sandboxes.stop(captureRequestId),

    announce,

    async storeDocument(scope, captureRequestId, document) {
      const row = await findCaptureRequest(deps.database, {
        ...scope,
        requestId: captureRequestId,
      });
      if (row?.state !== 'running') return { kind: 'ended' };
      const key = blobKey(captureKey(document.sha256));
      try {
        // The store reads the object back and checks its SHA-256 against
        // the name, so bytes that are not what the name says are refused
        // there, as the worker refuses them.
        await deps.store.create({
          blobKey: key,
          body: document.body,
          integrity: blobIntegrity({
            sha256: document.sha256,
            byteCount: document.byteCount,
          }),
          mediaType: 'application/octet-stream',
        });
        return { kind: 'stored' };
      } catch (error) {
        if (error instanceof BlobIntegrityError) return { kind: 'bad_name' };
        // Both stores accept the same bytes twice; a conflict is only a
        // race with another create under this key, and the key is the
        // hash both creates were checked against: the same object.
        if (error instanceof BlobConflictError) return { kind: 'stored' };
        // The collector sends a document again on every 5xx until the
        // sandbox's time limit, so a refusal no retry can pass ends the
        // request now (prod, 2026-11-22, the attempts' record: 25 minutes
        // of AccessDenied). Anything else throws, and the collector tries
        // again.
        if (!isStorageRefusal(error)) throw error;
        await endCaptureRequestWithResults(deps.database, {
          ...scope,
          requestId: captureRequestId,
          results: [],
          failureCause: CAPTURE_STORAGE_REFUSED_CAUSE,
          now: now(),
        });
        // Woken by the route once the refusal is reported (`announce`), so
        // a failed wake-up never loses the report.
        return { kind: 'storage_refused', error };
      }
    },

    report: (scope, captureRequestId, report) =>
      recordCaptureReport(
        { database: deps.database, publisher: deps.publisher, now },
        { ...report, captureRequestId, scope },
      ),
  };
}
