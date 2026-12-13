import { describe, expect, it } from 'vitest';

import { byEventBudget } from '../../src/modules/journey-linking/relabel.js';

describe('the journeys a relabel reads at once', () => {
  // Fails if someone reads a page's journeys whole again: a page of long
  // journeys would hold millions of stored steps at once in a one-off task,
  // and a run that ran out of memory there would fail on every rerun.
  it('groups them within a budget of steps, a journey past it on its own', () => {
    const steps = [3, 2, 4, 7, 1];
    expect(byEventBudget(steps, (count) => count, 5)).toEqual([
      [3, 2],
      [4],
      [7],
      [1],
    ]);
    expect(byEventBudget([], (count: number) => count, 5)).toEqual([]);
  });
});
