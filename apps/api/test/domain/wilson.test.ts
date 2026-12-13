import { describe, expect, it } from 'vitest';

import { wilsonInterval } from '../../src/domain/wilson.js';

// Values computed from the formula. The normal approximation would read 2 of 2 as 1.000–1.000 and 0 of 4
// as 0.000–0.000: certainty from a handful of runs.
describe('the Wilson interval', () => {
  it.each([
    { x: 5, n: 6, low: 0.436, high: 0.97 },
    { x: 15, n: 20, low: 0.531, high: 0.888 },
    { x: 2, n: 2, low: 0.342, high: 1 },
    { x: 0, n: 4, low: 0, high: 0.49 },
  ])('$x of $n is $low–$high', ({ x, n, low, high }) => {
    const interval = wilsonInterval(x, n);

    expect(interval.low).toBeCloseTo(low, 3);
    expect(interval.high).toBeCloseTo(high, 3);
  });
});
