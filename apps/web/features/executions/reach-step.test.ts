import { expect, it } from 'vitest';
import { reachStep } from './reach-step';

it('reads on until the step is loaded, then shows the first row at or after it', () => {
  expect(
    reachStep({ step: 140, loadedSeqs: [1, 2, 99], hasNextPage: true }),
  ).toEqual({ kind: 'fetch' });
  // Step 140 itself is hidden by a filter: the next shown row stands in.
  expect(
    reachStep({ step: 140, loadedSeqs: [1, 99, 141, 150], hasNextPage: true }),
  ).toEqual({ kind: 'scroll', seq: 141 });
  // Every page read and nothing that far: nothing to scroll to.
  expect(
    reachStep({ step: 140, loadedSeqs: [1, 99], hasNextPage: false }),
  ).toEqual({ kind: 'idle' });
  expect(
    reachStep({ step: undefined, loadedSeqs: [1], hasNextPage: true }),
  ).toEqual({ kind: 'idle' });
});
