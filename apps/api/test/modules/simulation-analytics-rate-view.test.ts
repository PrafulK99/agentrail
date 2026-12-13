import { describe, expect, it } from 'vitest';

import type { RateRow } from '../../src/modules/simulation-analytics/rate-repository.js';
import {
  measureFromRows,
  measureOf,
  rateOf,
} from '../../src/modules/simulation-analytics/rate-view.js';

// Labelled: Mailer's got-it-done row over two scenario versions.
function row(counts: Partial<RateRow>): RateRow {
  return {
    spec: 'got_it_done',
    cohort: 'none',
    series: 'current',
    run_group: 'none',
    subject_key: 'none',
    product_kind: null,
    product_key: null,
    value: null,
    period: null,
    rate: null,
    scenarios_counted: 0,
    scenarios_total: 0,
    showed: 0,
    runs: 0,
    not_judged: 0,
    failed: 0,
    earlier: 0,
    not_available: 0,
    excluded: 0,
    interrupted: 0,
    incomplete: 0,
    previous_reached: 0,
    previous_of: 0,
    ...counts,
  };
}

describe('a rate row as a Rate', () => {
  it('carries every left-out count', () => {
    const rate = rateOf(
      row({
        rate: 0.75,
        showed: 15,
        runs: 20,
        not_judged: 1,
        failed: 2,
        earlier: 3,
        not_available: 5,
        excluded: 6,
        interrupted: 7,
      }),
    );

    expect(rate.notCounted).toEqual({
      notJudgedYet: 1,
      failedJudging: 2,
      judgedWithEarlierQuestion: 3,
      notAvailable: 5,
      excluded: 6,
      interrupted: 7,
    });
  });

  it('shows no rate and no interval for no counted runs, never 0', () => {
    const rate = rateOf(row({ not_judged: 3 }));

    expect(rate.rate).toBeNull();
    expect(rate.pooled.rate).toBeNull();
    expect(rate.interval).toBeNull();
    expect(rate.enoughRuns).toBe(false);
  });

  it.each([
    { showed: 2, runs: 2, enough: false },
    { showed: 15, runs: 20, enough: true },
  ])(
    '$showed of $runs has enough runs: $enough',
    ({ showed, runs, enough }) => {
      expect(
        rateOf(row({ rate: showed / runs, showed, runs })).enoughRuns,
      ).toBe(enough);
    },
  );

  // Fails if measureFromRows drops period-over-period change, empty-period gaps,
  // or olderSeries when given pre-grouped rows and a precomputed timeline.
  it('measureFromRows matches measureOf across periods, gaps, and older series', () => {
    const p1 = new Date('2026-11-02T00:00:00.000Z');
    const p2 = new Date('2026-11-09T00:00:00.000Z');
    const p3 = new Date('2026-11-16T00:00:00.000Z');
    const p4 = new Date('2026-11-23T00:00:00.000Z');
    const mine = [
      row({ rate: 0.6, showed: 6, runs: 10 }),
      row({ period: p1, rate: 0.4, showed: 2, runs: 5 }),
      row({ period: p3, rate: 0.8, showed: 4, runs: 5 }),
      row({ series: 'older', rate: 0.5, showed: 1, runs: 2 }),
    ];
    const unrelated = [
      row({ subject_key: 'other', period: p2, rate: 1, showed: 1, runs: 1 }),
    ];
    const window = { interval: 'week' as const, from: p1, to: p4 };
    const fromFull = measureOf([...mine, ...unrelated], window, {
      spec: 'got_it_done',
      cohort: 'none',
      group: 'none',
      subject: 'none',
    });
    const fromGrouped = measureFromRows(mine, [p1, p2, p3]);

    expect(fromGrouped).toEqual(fromFull);
    expect(fromGrouped.periods.map((entry) => entry.change)).toEqual([
      null,
      null,
      null,
    ]);
    expect(fromGrouped.olderSeries?.pooled).toEqual({
      rate: 0.5,
      showed: 1,
      runs: 2,
    });
  });
});
