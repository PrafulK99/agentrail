import { Worker } from 'node:worker_threads';

import type { BlobStoreConfiguration } from '@agentrail/blob-storage/construction';
import pLimit from 'p-limit';

import { evidencePrefix } from './scan-policy.js';
import type { ShownResult } from './shown-result.js';
import type {
  ShownResultThreadInput,
  ShownResultThreadMessage,
} from './shown-result-thread.js';

/** A public scan's layers and checks, by scan id. */
export type ShownResultReader = (scanId: string) => Promise<ShownResult>;

/** The thread ended without posting the result and without an error. */
export class ShownResultThreadEndedError extends Error {
  override readonly name = 'ShownResultThreadEndedError';
}

/** The thread was still reading at its deadline, and was ended. */
export class ShownResultThreadTimedOutError extends Error {
  override readonly name = 'ShownResultThreadTimedOutError';
}

// Run from sources (tests, `pnpm dev`) the thread is TypeScript too, as the
// hosted journey linker's worker is
// (cloud-api's `modules/journey-linking/lab-linker.ts`).
const fromTypeScript = import.meta.url.endsWith('.ts');
const threadEntry = new URL(
  fromTypeScript ? './shown-result-thread.ts' : './shown-result-thread.js',
  import.meta.url,
);
const threadExecArgv = fromTypeScript
  ? ['--import', 'tsx/esm']
  : ['--enable-source-maps'];

/**
 * Each read on a fresh thread, so the ~20 MB parse never holds the API's
 * event loop, and one at a time: each thread holds a whole parsed result,
 * and a burst of ~100 cold companies read at once would hold ~100 of them.
 * A thread still reading `deadlineMs` after it starts is ended (the company
 * route passes its own deadline), so a storage read with no timeout of its
 * own cannot hold every later cold read behind it. Time spent waiting for a
 * turn is bounded only by the route's own handler timeout, and a read whose
 * request has already timed out still runs, and the caller saves what it read.
 */
export function shownResultsOnThreads(
  store: BlobStoreConfiguration,
  deadlineMs: number,
  blobStoreFactoryModule?: string,
): ShownResultReader {
  const oneAtATime = pLimit(1);
  return (scanId) =>
    oneAtATime(() =>
      runThread(
        {
          store,
          prefix: evidencePrefix({ owner: 'public', scanId }),
          ...(blobStoreFactoryModule ? { blobStoreFactoryModule } : {}),
        },
        deadlineMs,
      ),
    );
}

function runThread(
  input: ShownResultThreadInput,
  deadlineMs: number,
): Promise<ShownResult> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(threadEntry, {
      workerData: input,
      execArgv: threadExecArgv,
    });
    // Never holds the process open on shutdown.
    thread.unref();
    let settled = false;
    const deadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(
        new ShownResultThreadTimedOutError(
          `the leaderboard result thread for ${input.prefix} was still reading after ${String(deadlineMs)} ms, and was ended`,
        ),
      );
      void thread.terminate();
    }, deadlineMs);
    deadline.unref();
    thread.once('exit', () => clearTimeout(deadline));
    // Node posts its own messages on this port too (`--watch` sends
    // `watch:import`); only the thread's wrapped result is the answer.
    thread.on('message', (message: unknown) => {
      if (
        settled ||
        typeof message !== 'object' ||
        message === null ||
        !('shownResult' in message)
      )
        return;
      settled = true;
      resolve((message as ShownResultThreadMessage).shownResult);
    });
    thread.once('error', (error: Error) => {
      settled = true;
      reject(error);
    });
    thread.once('exit', (code) => {
      if (!settled)
        reject(
          new ShownResultThreadEndedError(
            `the leaderboard result thread exited with code ${String(code)} without a result`,
          ),
        );
    });
  });
}
