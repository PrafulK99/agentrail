import { parentPort, workerData } from 'node:worker_threads';
import {
  captureBundleFromEvidence,
  scoreScan,
  summaryFacts,
  type SummaryFacts,
} from '@agentrail/agent-readiness';
import { type BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import { openThreadBlobStore } from '../../ports/blob-store-factory.js';
import type {
  ReadinessCheckAnswers,
  ReadinessLookups,
  ReadinessSiteFacts,
} from '@agentrail/contracts';

import {
  readEvidence,
  readStoredObservations,
  storeOnce,
} from './evidence-store.js';
import { EVIDENCE_FILES, RESULT_FILE } from './scan-policy.js';
import { shownResultOf, type ShownResult } from './shown-result.js';

/**
 * One scan scored, on a thread of its own inside the API process.
 *
 * The thread reads the scan's three evidence files itself, runs the engine
 * with the site facts decided, the check answers given and the lookups
 * made before it, and writes
 * `result.json` beside them, so neither the evidence (longer than one
 * string can hold, for a large site) nor the result (up to twenty
 * megabytes) is ever copied to the main thread:
 * only the score, the summary's facts and the layers and checks a public
 * page shows (about 24 KB) go back, or that the scan has none because it
 * asks for sign-in. A fresh thread per scan, so whatever one
 * scan leaves in memory is gone with its thread.
 *
 * Anything that goes wrong is thrown; the main thread decides whether asking
 * again could change it (`scoring-service.ts`).
 */
export interface ScoringThreadInput {
  readonly store: BlobStoreConfiguration;
  readonly blobStoreFactoryModule?: string;
  readonly prefix: string;
  readonly siteFacts: ReadinessSiteFacts;
  readonly lookups: ReadinessLookups;
  readonly checkAnswers: ReadinessCheckAnswers;
}

export type ScoringThreadOutput =
  | {
      readonly score: number;
      readonly summaryFacts: SummaryFacts | null;
      readonly shown: ShownResult;
    }
  | { readonly score: null; readonly unscored: 'sign_in_required' };

/** What the thread posts to its parent: the output, under its own key. */
export interface ScoringThreadMessage {
  readonly scoringOutput: ScoringThreadOutput;
}

const input = workerData as ScoringThreadInput;
const store = await openThreadBlobStore(
  input.store,
  input.blobStoreFactoryModule,
);

const evidence = (name: string) => readEvidence(store, input.prefix + name);

const [scan, observations, coverage] = await Promise.all([
  evidence(EVIDENCE_FILES.scan),
  readStoredObservations(store, input.prefix + EVIDENCE_FILES.observations),
  evidence(EVIDENCE_FILES.coverage),
]);
const result = scoreScan({
  bundle: captureBundleFromEvidence({ scan, observations, coverage }),
  siteFacts: input.siteFacts,
  lookups: input.lookups,
  checkAnswers: input.checkAnswers,
});
// Scoring is deterministic, so a second try writes the same bytes.
await storeOnce(
  store,
  input.prefix + RESULT_FILE,
  Buffer.from(JSON.stringify(result), 'utf8'),
);

const output: ScoringThreadOutput =
  result.score === null
    ? { score: null, unscored: 'sign_in_required' }
    : {
        score: result.score,
        summaryFacts: summaryFacts(result),
        shown: shownResultOf(result),
      };
// Wrapped, because Node posts its own messages on the same port (`--watch`
// sends `watch:import`): the parent takes only this one as the result.
const message: ScoringThreadMessage = { scoringOutput: output };
parentPort?.postMessage(message);
