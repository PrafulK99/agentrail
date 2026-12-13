import { describe, expect, it } from 'vitest';

import { exactRankTest, holmAdjusted } from '../../src/domain/rank-test.js';

describe('exact rank test', () => {
  it('never calls three runs a side apart, as the normal approximation does', () => {
    // Fully separated: the exact two-sided p is 2 of the 20 arrangements.
    expect(exactRankTest([12, 13, 14], [20, 21, 22]).p).toBeCloseTo(0.1, 10);
    // Ties: 12, 12, 13 against 13, 20, 20.
    const tied = exactRankTest([12, 12, 13], [13, 20, 20]);
    expect(tied.p).toBeGreaterThan(0.05);
    expect(tied.bHigher).toBe(true);
  });

  it('separates six runs a side', () => {
    const test = exactRankTest(
      [31, 30, 33, 29, 35, 32],
      [12, 14, 13, 11, 15, 12],
    );
    expect(test.p).toBeLessThan(0.01);
    expect(test.bHigher).toBe(false);
  });
});

describe('Holm', () => {
  it('adjusts one test’s p-values together, step-down', () => {
    expect(holmAdjusted([0.01, 0.04, 0.03, 0.2])).toEqual([
      0.04, 0.09, 0.09, 0.2,
    ]);
  });
});
