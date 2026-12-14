import { createHash, randomUUID } from 'node:crypto';
import { evidenceLine } from '@agentrail/agent-readiness';
import { Readable } from 'node:stream';
import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import type {
  AgentReadinessCaptureAssignment,
  AgentReadinessCaptureReport,
  AgentReadinessReport,
  AgentReadinessScanAssignment,
  CaptureResult,
} from '@agentrail/contracts';
import type { Observation } from '@agentrail/readiness-contracts';
import {
  collectAudit,
  collectHttp,
  createContext,
  guardedNetwork,
  hostedUrlPolicy,
  PAGE_ACCEPT,
  PROBE_COLLECTION_VERSION,
  stopReason,
  type Network,
  type UrlPolicy,
} from '@agentrail/readiness-probe';
import type { ReadinessExecutionService } from '../../modules/agent-readiness/execution-service.js';
import { storeOnce } from '../../modules/agent-readiness/evidence-store.js';
import { EVIDENCE_FILES } from '../../modules/agent-readiness/scan-policy.js';
import type { WorkerBatch } from '../../ports/worker-batch.js';

/**
 * The local worker runs plain HTTP in-process inside the API container (no
 * Chrome container, no dedicated Batch instance). Without tighter bounds, a
 * multi-hundred-page site can spend 10 minutes producing >600 MiB of
 * `observations.jsonl`, starving API requests and exhausting the scoring
 * worker thread's 2,240 MiB heap budget.
 */
export const LOCAL_SCAN_MAX_BUDGET_SECONDS = 90;
export const LOCAL_SCAN_MAX_EVIDENCE_BYTES = 48 * 1024 * 1024;
const CAPTURE_CONCURRENCY = 4;
const OBSERVATION_OVERHEAD_BYTES = 1024;

type LocalReadiness = WorkerBatch & {
  start(): Promise<void>;
  close(): Promise<void>;
};

export interface LocalReadinessLimits {
  readonly maxScanBudgetSeconds?: number;
  readonly maxScanEvidenceBytes?: number;
}

export function createLocalReadinessWorker(deps: {
  execution: ReadinessExecutionService;
  store: () => Promise<BlobStore>;
  reportFailure: (error: unknown) => void;
  network?: Network;
  urlPolicy?: UrlPolicy;
  limits?: LocalReadinessLimits;
}): LocalReadiness {
  const workerId = `local-readiness/${randomUUID()}`;
  const stopping = new AbortController();
  let active: Promise<void> | undefined;
  let poll: NodeJS.Timeout | undefined;

  async function run(): Promise<void> {
    const store = await deps.store();
    while (!stopping.signal.aborted) {
      const [assignment] = await deps.execution.claim({
        workerId,
        capacity: 1,
        claimKey: randomUUID(),
      });
      if (!assignment) return;
      if (assignment.kind === 'capture') {
        await runCapture(assignment, workerId, store, deps, stopping.signal);
        continue;
      }
      await runScan(assignment, workerId, store, deps, stopping.signal);
    }
  }

  function submit(): Promise<void> {
    if (!stopping.signal.aborted && active === undefined) {
      active = run()
        .catch(deps.reportFailure)
        .finally(() => {
          active = undefined;
        });
    }
    return Promise.resolve();
  }

  return {
    countActive: () => Promise.resolve(active === undefined ? 0 : 1),
    submit,
    start() {
      // The hosted daemon also polls every five seconds. It catches jobs
      // queued just as the active slot sees an empty claim or restarts.
      poll ??= setInterval(() => {
        void submit();
      }, 5_000).unref();
      return submit();
    },
    async close() {
      clearInterval(poll);
      stopping.abort();
      await active;
    },
  };
}

function approximateObservationBytes(observation: Observation): number {
  const text = observation.response.text;
  return (
    (text === null ? 0 : Buffer.byteLength(text, 'utf8')) +
    OBSERVATION_OVERHEAD_BYTES
  );
}

function captureAcceptFor(kind: string): string {
  if (kind === 'robots' || kind === 'sitemap' || kind === 'llms_txt')
    return 'text/plain, application/xml, text/markdown, */*;q=0.1';
  if (kind === 'mcp_card' || kind === 'well_known')
    return 'application/json, text/plain, */*;q=0.1';
  return PAGE_ACCEPT;
}

function unreadCaptureStatus(
  observation: Observation,
): Exclude<CaptureResult['status'], 'read'> {
  const status = observation.response.status;
  if (status === 404 || status === 410) return 'not_found';
  if (status === 401) return 'login_wall';
  if (status === 403 || status === 429 || status === 451) return 'blocked';
  if (observation.state === 'blocked') return 'blocked';
  const reason = observation.reasonCode ?? '';
  if (reason === 'dns.name_not_found' || reason === 'http.name_not_found')
    return 'not_found';
  if (
    reason.includes('timeout') ||
    reason === 'collection.deadline_exhausted' ||
    reason === 'collection.cancelled'
  )
    return 'timeout';
  return status !== null ? 'blocked' : 'timeout';
}

async function runCapture(
  assignment: AgentReadinessCaptureAssignment,
  workerId: string,
  store: BlobStore,
  deps: Pick<
    Parameters<typeof createLocalReadinessWorker>[0],
    'execution' | 'reportFailure' | 'network' | 'urlPolicy'
  >,
  signal: AbortSignal,
): Promise<void> {
  const { captureRequestId, urls, evidencePrefix, budgetSeconds } = assignment;
  const startedAt = new Date();
  const urlPolicy = deps.urlPolicy ?? hostedUrlPolicy;
  const network = deps.network ?? guardedNetwork(urlPolicy);
  const context = createContext({
    scanId: captureRequestId,
    referenceTime: startedAt.toISOString(),
    deadlineAt: startedAt.getTime() + budgetSeconds * 1000,
    pageConcurrency: CAPTURE_CONCURRENCY,
    network,
    urlPolicy,
    stopSignal: signal,
    record: () => undefined,
    stage: () => undefined,
  });

  const results: Array<CaptureResult | undefined> = Array.from(
    { length: urls.length },
    () => undefined,
  );
  let nextIndex = 0;
  let failure: AgentReadinessCaptureReport['failure'];

  async function workerLoop(): Promise<void> {
    while (!signal.aborted) {
      const index = nextIndex;
      if (index >= urls.length) return;
      nextIndex += 1;
      const target = urls[index];
      if (!target) return;
      if (stopReason(context)) {
        results[index] = {
          url: target.url,
          finalUrl: target.url,
          status: 'timeout',
        };
        continue;
      }
      const observation = await collectHttp(
        {
          url: target.url,
          method: 'GET',
          accept: captureAcceptFor(target.kind),
          surfaceIds: [],
          read: 'text',
        },
        context,
      );
      const status = observation.response.status;
      const text = observation.response.text;
      if (status !== null && status >= 200 && status < 300 && text !== null) {
        const bytes = Buffer.from(text, 'utf8');
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        await storeOnce(
          store,
          evidencePrefix + sha256,
          bytes,
          'application/octet-stream',
        );
        results[index] = {
          url: target.url,
          finalUrl: observation.finalUrl,
          status: 'read',
          sha256,
        };
      } else {
        results[index] = {
          url: target.url,
          finalUrl: observation.finalUrl,
          status: unreadCaptureStatus(observation),
        };
      }
    }
  }

  try {
    const runners = Math.min(CAPTURE_CONCURRENCY, urls.length);
    await Promise.all(Array.from({ length: runners }, () => workerLoop()));
    if (signal.aborted) {
      failure = {
        ending: 'interrupted',
        cause: 'The readiness worker stopped.',
      };
    }
  } catch (error: unknown) {
    deps.reportFailure(error);
    failure = {
      ending: 'failed',
      cause: 'The readiness worker could not complete the capture.',
    };
  }

  const reportedResults = results.filter(
    (entry): entry is CaptureResult => entry !== undefined,
  );
  await deps.execution.reportCapture({
    workerId,
    captureRequestId,
    results: reportedResults,
    ...(failure === undefined ? {} : { failure }),
  });
}

async function runScan(
  assignment: AgentReadinessScanAssignment,
  workerId: string,
  store: BlobStore,
  deps: Pick<
    Parameters<typeof createLocalReadinessWorker>[0],
    'execution' | 'reportFailure' | 'network' | 'urlPolicy' | 'limits'
  >,
  signal: AbortSignal,
): Promise<void> {
  const { scanId, surfaces, evidencePrefix, budgetSeconds } = assignment;
  const maxBudgetSeconds =
    deps.limits?.maxScanBudgetSeconds ?? LOCAL_SCAN_MAX_BUDGET_SECONDS;
  const maxEvidenceBytes =
    deps.limits?.maxScanEvidenceBytes ?? LOCAL_SCAN_MAX_EVIDENCE_BYTES;
  const effectiveBudgetSeconds = Math.min(budgetSeconds, maxBudgetSeconds);
  const startedAt = new Date();
  const scan = {
    scanId,
    surfaces,
    referenceTime: startedAt.toISOString(),
    deadlineAt: new Date(
      startedAt.getTime() + effectiveBudgetSeconds * 1000,
    ).toISOString(),
    pageConcurrency: 4,
  };
  let stage = Promise.resolve();
  let recordedBytes = 0;
  const evidenceBudget = new AbortController();
  const combinedSignal = AbortSignal.any([signal, evidenceBudget.signal]);
  const urlPolicy = deps.urlPolicy ?? hostedUrlPolicy;
  const network = deps.network ?? guardedNetwork(urlPolicy);
  const context = createContext({
    ...scan,
    deadlineAt: Date.parse(scan.deadlineAt),
    network,
    urlPolicy,
    stopSignal: combinedSignal,
    record(observation) {
      recordedBytes += approximateObservationBytes(observation);
      if (recordedBytes >= maxEvidenceBytes && !evidenceBudget.signal.aborted) {
        evidenceBudget.abort();
      }
    },
    stage(step) {
      stage = stage
        .then(async () => {
          await deps.execution.stage({ scanId, step });
        })
        .catch(deps.reportFailure);
    },
  });
  const ran = {
    collectorImage: '@agentrail/readiness-probe',
    collectionVersion: PROBE_COLLECTION_VERSION,
    chromeVersion: null,
  };
  let report: AgentReadinessReport;
  try {
    const observations = await collectAudit(surfaces, context);
    const stopped = stopReason(context);
    const coverage = signal.aborted
      ? 'stopped'
      : evidenceBudget.signal.aborted || stopped !== null
        ? 'budget_ran_out'
        : 'done';
    const evidence: AgentReadinessReport['evidence'] = [];
    for (const [name, text] of [
      [EVIDENCE_FILES.scan, JSON.stringify(scan)],
      [
        EVIDENCE_FILES.coverage,
        JSON.stringify({
          coverage,
          collectionVersion: ran.collectionVersion,
          chromeVersion: null,
        }),
      ],
    ] as const) {
      const key = evidencePrefix + name;
      const bytes = Buffer.from(text);
      await storeOnce(store, key, bytes);
      evidence.push({
        key,
        byteCount: String(bytes.length),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
    const key = evidencePrefix + EVIDENCE_FILES.observations;
    evidence.push(await storeObservations(store, key, observations));
    report = {
      scanId,
      workerId,
      ran,
      evidence,
      coverage,
      ending: signal.aborted ? 'interrupted' : 'finished',
      endingCause: signal.aborted
        ? 'The readiness worker stopped.'
        : 'The scan finished.',
      endedAt: new Date().toISOString(),
    };
  } catch (error: unknown) {
    deps.reportFailure(error);
    report = {
      scanId,
      workerId,
      ran,
      evidence: [],
      ending: 'failed',
      endingCause: 'The readiness worker could not complete the scan.',
      endedAt: new Date().toISOString(),
    };
  }
  await stage;
  await deps.execution.report(report);
}

async function storeObservations(
  store: BlobStore,
  key: string,
  observations: Awaited<ReturnType<typeof collectAudit>>,
): Promise<AgentReadinessReport['evidence'][number]> {
  function* lines() {
    for (const observation of observations)
      yield Buffer.from(evidenceLine(observation));
  }
  const digest = createHash('sha256');
  let byteCount = 0n;
  for (const line of lines()) {
    digest.update(line);
    byteCount += BigInt(line.byteLength);
  }
  const sha256 = digest.digest('hex');
  await store.create({
    blobKey: blobKey(key),
    body: Readable.from(lines()),
    mediaType: 'application/x-ndjson',
    integrity: blobIntegrity({ sha256, byteCount }),
  });
  return { key, sha256, byteCount: String(byteCount) };
}
