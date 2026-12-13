/**
 * The exact two-sample rank test a test's steps and tokens are judged by, and Holm's
 * adjustment of one test's p-values together.
 *
 * Written here, like `wilson.ts`: no maintained JavaScript statistics package
 * offers the exact Mann–Whitney U with ties (`simple-statistics` gives the
 * statistic only, jStat has none). The normal approximation is not allowed:
 * on step counts with ties it calls 3 against 3 significant (p ≈ 0.049)
 * where the exact test gives p = 0.1.
 */

export interface RankTest {
  /** Two-sided exact p-value. */
  readonly p: number;
  /** Whether `b` ranks higher than `a` on the whole (its rank sum is above the mean). */
  readonly bHigher: boolean;
}

/**
 * Mann–Whitney U, exact permutation form with ties. Ties get mid-ranks; the
 * ranks are doubled so every one is an integer, and the null distribution of
 * `b`'s rank sum over every way to pick `b.length` of the pooled values is
 * counted by dynamic programming over those ranks, so ties are handled
 * exactly. The p-value is the share of arrangements whose rank sum is at
 * least as far from the mean as the observed one. Called only with at least
 * one value on each side.
 */
export function exactRankTest(
  a: readonly number[],
  b: readonly number[],
): RankTest {
  const pooled = [
    ...a.map((value) => ({ value, side: 'a' as const })),
    ...b.map((value) => ({ value, side: 'b' as const })),
  ].sort((x, y) => x.value - y.value);
  const total = pooled.length;
  const doubled: number[] = new Array<number>(total);
  for (let start = 0; start < total;) {
    let end = start;
    while (end + 1 < total && pooled[end + 1]?.value === pooled[start]?.value)
      end += 1;
    // Ranks start + 1 .. end + 1 share their mid-rank; doubled, an integer.
    const rank = start + 1 + end + 1;
    for (let index = start; index <= end; index += 1) doubled[index] = rank;
    start = end + 1;
  }
  const m = b.length;
  const observed = pooled.reduce(
    (sum, one, index) => (one.side === 'b' ? sum + (doubled[index] ?? 0) : sum),
    0,
  );
  const maxSum = doubled.reduce((sum, rank) => sum + rank, 0);
  // ways[k][s]: subsets of size k of the ranks seen so far with sum s; the
  // empty subset is the one way to pick none.
  const ways = Array.from({ length: m + 1 }, (_, k) => {
    const row = new Array<number>(maxSum + 1).fill(0);
    if (k === 0) row[0] = 1;
    return row;
  });
  let reach = 0;
  for (const rank of doubled) {
    reach += rank;
    for (let k = m; k >= 1; k -= 1) {
      const row = ways[k];
      const below = ways[k - 1];
      if (row === undefined || below === undefined) continue;
      for (let s = reach; s >= rank; s -= 1) {
        const add = below[s - rank] ?? 0;
        if (add !== 0) row[s] = (row[s] ?? 0) + add;
      }
    }
  }
  const sizeM = ways[m] ?? [];
  const mean = m * (total + 1);
  const distance = Math.abs(observed - mean);
  let all = 0;
  let extreme = 0;
  sizeM.forEach((count, sum) => {
    all += count;
    // Doubled ranks are integers, so distances are compared exactly.
    if (Math.abs(sum - mean) >= distance) extreme += count;
  });
  return { p: Math.min(1, extreme / all), bHigher: observed > mean };
}

/**
 * Holm's step-down adjustment: the smallest p-value times the count, the
 * next times one less, each kept at least as large as the one before and at
 * most 1. Returned in the input's order.
 */
export function holmAdjusted(ps: readonly number[]): number[] {
  const order = ps.map((p, index) => ({ p, index })).sort((x, y) => x.p - y.p);
  const adjusted = new Array<number>(ps.length).fill(1);
  let running = 0;
  order.forEach(({ p, index }, position) => {
    running = Math.max(running, Math.min(1, (ps.length - position) * p));
    adjusted[index] = running;
  });
  return adjusted;
}

/** The middle value; the mean of the two middle values for an even count. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1
    ? upper
    : ((sorted[middle - 1] ?? 0) + upper) / 2;
}
