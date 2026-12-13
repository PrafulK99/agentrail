import { InngestTestEngine } from '@inngest/test';
import { Inngest } from 'inngest';
import { expect, it } from 'vitest';

import { createReadinessScoringEngineFunction } from '../../../../src/inngest/functions/agent-readiness/scoring.js';
import {
  unaskedLookups,
  unansweredCheckAnswers,
  undecidedSiteFacts,
} from '../../../support/readiness.js';

// This test fails if someone throws a retry error when the scoring task is
// full. The parent can sleep and invoke again only if it receives a result.
it('completes the engine step with a busy result when the scoring task is full', async () => {
  const engine = createReadinessScoringEngineFunction(
    new Inngest({ id: 'readiness-scoring-test' }),
    {
      isBeingScored: () => Promise.resolve(true),
      reached: () => Promise.resolve(),
      readInputs: () =>
        Promise.resolve({
          siteFacts: undecidedSiteFacts(),
          lookups: unaskedLookups(),
          checkAnswers: unansweredCheckAnswers(),
        }),
      score: () => Promise.resolve({ kind: 'busy' }),
      record: () => Promise.resolve(),
      recordFailure: () => Promise.resolve(),
    },
  );

  const { result, error } = await new InngestTestEngine({
    function: engine,
  }).execute({
    events: [
      {
        name: 'inngest/function.invoked',
        data: {
          schemaVersion: 1,
          owner: 'public',
          scanId: '019a0000-0000-7000-8000-0000000000aa',
        },
      },
    ],
  });

  expect(error).toBeUndefined();
  expect(result).toEqual({ kind: 'busy' });
});
