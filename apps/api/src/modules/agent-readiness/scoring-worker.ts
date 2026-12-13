import { Worker } from 'node:worker_threads';

import type {
  ScoringThreadInput,
  ScoringThreadMessage,
  ScoringThreadOutput,
} from './scoring-thread.js';

/** The measured Node 24.19 default heap budget on the all-in-one task.
 * The largest scan measured needed 1,713 MiB.
 */
const SCORING_OLD_GENERATION_MIB = 2_240;

// Shared by every scoring service in this process. The check and thread
// creation run synchronously, so no other call can take the same slot.
let activeScoringThreads = 0;

/** The scoring thread ended without a score and without an error. */
class ReadinessScoringError extends Error {
  override readonly name = 'ReadinessScoringError';
}

export function startScoringThread(
  url: URL,
  capacity: 1 | 2,
  input: ScoringThreadInput,
): Promise<ScoringThreadOutput> | undefined {
  if (activeScoringThreads >= capacity) return undefined;
  return new Promise((resolve, reject) => {
    const thread = new Worker(url, {
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: SCORING_OLD_GENERATION_MIB },
    });
    activeScoringThreads += 1;
    let output: ScoringThreadOutput | undefined;
    let failure: Error | undefined;
    // Node posts its own messages on this port too (`--watch` sends
    // `watch:import`); only the thread's wrapped output is the result.
    thread.on('message', (message: unknown) => {
      if (
        output !== undefined ||
        typeof message !== 'object' ||
        message === null ||
        !('scoringOutput' in message)
      )
        return;
      output = (message as ScoringThreadMessage).scoringOutput;
    });
    thread.once('error', (error: Error) => {
      failure = error;
    });
    // A reply does not free the heap. Hold the slot and the Inngest step
    // until the thread has exited, including after an error.
    thread.once('exit', (code) => {
      activeScoringThreads -= 1;
      if (failure) reject(failure);
      else if (output) resolve(output);
      else
        reject(
          new ReadinessScoringError(
            `the scoring thread exited with code ${String(code)} without a score`,
          ),
        );
    });
  });
}
