import { randomUUID } from 'node:crypto';
import { BroadcastChannel } from 'node:worker_threads';
import { storageProfileId } from '@agentrail/blob-storage';
import { describe, expect, it } from 'vitest';

import { startScoringThread } from '../../src/modules/agent-readiness/scoring-worker.js';
import {
  unaskedLookups,
  unansweredCheckAnswers,
  undecidedSiteFacts,
} from '../support/readiness.js';

const thread = new URL(
  `data:text/javascript,${encodeURIComponent(`
    import { BroadcastChannel, parentPort, workerData } from 'node:worker_threads';

    parentPort.postMessage({
      scoringOutput: { score: null, unscored: 'sign_in_required' },
    });
    if (workerData.prefix) {
      const channel = new BroadcastChannel(workerData.prefix);
      channel.onmessage = ({ data }) => {
        if (data === 'exit') channel.close();
      };
      channel.postMessage('holding the thread open');
    }
  `)}`,
);

describe('readiness scoring worker capacity', () => {
  // Fails if someone removes the process-wide capacity check: the overflow
  // thread runs and returns its result instead of reporting a busy process.
  it.each([1, 2] as const)(
    'keeps capacity at %i until the threads exit',
    async (capacity) => {
      const channel = new BroadcastChannel(randomUUID());
      let started = 0;
      channel.onmessage = () => {
        started += 1;
      };
      const inputs = {
        store: {
          backend: 'filesystem' as const,
          profileId: storageProfileId('worker'),
          rootDirectory: '/unused',
        },
        siteFacts: undecidedSiteFacts(),
        lookups: unaskedLookups(),
        checkAnswers: unansweredCheckAnswers(),
      };
      const inFlight = Promise.all(
        Array.from({ length: capacity }, () =>
          Promise.resolve(
            startScoringThread(thread, capacity, {
              ...inputs,
              prefix: channel.name,
            }),
          ),
        ),
      );

      try {
        await expect.poll(() => started, { timeout: 10_000 }).toBe(capacity);
        await expect(
          Promise.resolve(
            startScoringThread(thread, capacity, { ...inputs, prefix: '' }),
          ),
        ).resolves.toBeUndefined();
      } finally {
        channel.postMessage('exit');
        channel.close();
        await inFlight;
      }

      const outcome = { score: null, unscored: 'sign_in_required' };
      expect(await inFlight).toEqual(
        Array.from({ length: capacity }, () => outcome),
      );
      await expect(
        Promise.resolve(
          startScoringThread(thread, capacity, { ...inputs, prefix: '' }),
        ),
      ).resolves.toEqual(outcome);
    },
  );
});
