import { parentPort, workerData } from 'node:worker_threads';

import { type BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import { openThreadBlobStore } from '../../ports/blob-store-factory.js';
import { readResult } from './evidence-store.js';
import { shownResultOf, type ShownResult } from './shown-result.js';

/**
 * One public scan's shown result -- its method, layers and checks -- read
 * from its `result.json` on a thread of its own, for a scan whose row has
 * none yet (scored before scoring wrote it).
 *
 * A scan's `result.json` is up to ~20 MB; the company page shows ~25 KB of
 * it. Read on the API's one event loop, a burst of cold company reads held
 * it ~40 s on 15 Nov. The thread reads
 * and parses the whole result, and only the shown result crosses back.
 * Anything that goes wrong is thrown and becomes the thread's error.
 */
export interface ShownResultThreadInput {
  readonly store: BlobStoreConfiguration;
  readonly blobStoreFactoryModule?: string;
  readonly prefix: string;
}

/** What the thread posts to its parent: the result, under its own key. */
export interface ShownResultThreadMessage {
  readonly shownResult: ShownResult;
}

const input = workerData as ShownResultThreadInput;
const shown = shownResultOf(
  await readResult(
    await openThreadBlobStore(input.store, input.blobStoreFactoryModule),
    input.prefix,
  ),
);
// Wrapped, because Node posts its own messages on the same port (`--watch`
// sends `watch:import`): the parent takes only this one as the result.
const message: ShownResultThreadMessage = { shownResult: shown };
parentPort?.postMessage(message);
