import { createHash, randomUUID } from 'node:crypto';
import { evidenceLine } from '@agentrail/agent-readiness';
import { Readable } from 'node:stream';
import { InvariantViolationError } from '../../errors/index.js';
import {
  blobIntegrity,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import type {
  AgentReadinessReport,
  AgentReadinessScanAssignment,
} from '@agentrail/contracts';
import {
  collectAudit,
  createContext,
  guardedNetwork,
  hostedUrlPolicy,
  PROBE_COLLECTION_VERSION,
  stopReason,
} from '@agentrail/readiness-probe';
import type { ReadinessExecutionService } from '../../modules/agent-readiness/execution-service.js';
import { storeOnce } from '../../modules/agent-readiness/evidence-store.js';
import { EVIDENCE_FILES } from '../../modules/agent-readiness/scan-policy.js';
import type { WorkerBatch } from '../../ports/worker-batch.js';

type LocalReadiness = WorkerBatch & {
  start(): Promise<void>;
  close(): Promise<void>;
};

export function createLocalReadinessWorker(deps: {
  execution: ReadinessExecutionService;
  store: () => Promise<BlobStore>;
  reportFailure: (error: unknown) => void;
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
      if (assignment.kind !== 'scan')
        throw new InvariantViolationError(
          'The local readiness worker received a sandbox capture',
        );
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

async function runScan(
  assignment: AgentReadinessScanAssignment,
  workerId: string,
  store: BlobStore,
  deps: Pick<
    Parameters<typeof createLocalReadinessWorker>[0],
    'execution' | 'reportFailure'
  >,
  signal: AbortSignal,
): Promise<void> {
  const { scanId, surfaces, evidencePrefix, budgetSeconds } = assignment;
  const startedAt = new Date();
  const scan = {
    scanId,
    surfaces,
    referenceTime: startedAt.toISOString(),
    deadlineAt: new Date(
      startedAt.getTime() + budgetSeconds * 1000,
    ).toISOString(),
    pageConcurrency: 4,
  };
  let stage = Promise.resolve();
  const context = createContext({
    ...scan,
    deadlineAt: Date.parse(scan.deadlineAt),
    network: guardedNetwork(hostedUrlPolicy),
    urlPolicy: hostedUrlPolicy,
    stopSignal: signal,
    record: () => undefined,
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
    const coverage =
      stopped === 'collection.cancelled'
        ? 'stopped'
        : stopped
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
