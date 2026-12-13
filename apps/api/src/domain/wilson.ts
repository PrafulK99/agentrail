/**
 * The interval analytics shows around every rate.
 */

export interface Interval {
  readonly low: number;
  readonly high: number;
}

/**
 * The 95% Wilson score interval for `x` successes in `n` trials (Wilson
 * 1927); `z` is the normal quantile for 95%.
 * Called only with `n > 0`: a rate with no counted runs has no interval.
 * Unlike the normal approximation it never collapses at 0 or n: 2 of 2 reads
 * 0.342–1.000, not 1.000–1.000.
 */
export function wilsonInterval(
  x: number,
  n: number,
  z = 1.959963984540054,
): Interval {
  const p = x / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}
