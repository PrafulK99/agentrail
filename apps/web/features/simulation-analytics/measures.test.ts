import { describe, expect, it } from 'vitest';
import type {
  SimulationAnalyticsMeasure,
  SimulationAnalyticsMetric,
} from '@agentrail/contracts';
import { choseOwnShare, headToHead, whoWinsRows } from './measures';
import { analyticsScreenCopy as copy } from './screen-copy';

const rate = (
  showed: number,
  runs: number,
  enoughRuns = true,
): SimulationAnalyticsMeasure['periods'][number]['rate'] => ({
  rate: runs === 0 ? null : showed / runs,
  scenarios: { counted: 1, total: 1 },
  pooled: { rate: runs === 0 ? null : showed / runs, showed, runs },
  interval: null,
  enoughRuns,
  notCounted: {
    notJudgedYet: 0,
    failedJudging: 0,
    judgedWithEarlierQuestion: 0,
    notAvailable: 0,
    excluded: 0,
    interrupted: 0,
  },
  incompleteRecords: 0,
  ofPrevious: null,
});

function metric(
  fields: Partial<SimulationAnalyticsMetric>,
  showed: number,
  runs: number,
  enoughRuns = true,
): SimulationAnalyticsMetric {
  return {
    metric: 'choice',
    subject: 'none',
    cohort: 'not_named',
    dimension: 'total',
    group: 'none',
    productKind: null,
    productKey: null,
    value: null,
    ...fields,
    measure: {
      ...rate(showed, runs, enoughRuns),
      periods: [],
      olderSeries: null,
    },
  };
}

describe('headToHead', () => {
  // Fails if someone reads only the first named alternative's record, or
  // averages the alternatives' rates instead of adding their runs.
  it('adds Mailer’s head-to-head runs up across every named alternative', () => {
    const result = (
      group: string,
      subject: string,
      showed: number,
      runs: number,
    ) =>
      metric(
        { metric: 'result', cohort: 'head_to_head', group, subject },
        showed,
        runs,
        false,
      );
    const record = headToHead([
      result('postbox.test', 'won', 3, 4),
      result('postbox.test', 'lost', 1, 4),
      result('postbox.test', 'neither', 0, 4),
      result('postmark.test', 'won', 1, 6),
      result('postmark.test', 'lost', 2, 6),
      result('postmark.test', 'neither', 3, 6),
      // The same runs again in the all-cohorts total must not count twice.
      { ...result('postmark.test', 'won', 1, 6), cohort: 'all' },
    ]);
    expect(record).toMatchObject({ won: 4, lost: 3, neither: 3, runs: 10 });
    expect(record?.rate).toBeCloseTo(0.4);
    expect(record?.enoughRuns).toBe(false);
  });
});

describe('choseOwnShare', () => {
  // Fails if a share from too few runs stops carrying its low-sample flag,
  // which would hide the Low sample badge beside its percentage.
  it('keeps the percentage and marks a low sample for Mailer’s organic runs', () => {
    const share = choseOwnShare(
      [
        metric(
          {
            metric: 'chosen',
            productKind: 'workspace_product',
            productKey: 'mailer.test',
          },
          6,
          7,
          false,
        ),
        metric(
          {
            metric: 'chosen',
            productKind: 'competitor',
            productKey: 'postbox.test',
          },
          1,
          7,
          false,
        ),
      ],
      'not_named',
    );
    expect(share).toEqual({
      showed: 6,
      runs: 7,
      rate: 6 / 7,
      enoughRuns: false,
    });
  });
});

describe('whoWinsRows', () => {
  const choice = (
    subject: string,
    productKind: string | null,
    showed: number,
    value: string | null = null,
  ) =>
    metric(
      {
        subject,
        productKind,
        productKey: productKind === 'competitor' ? subject : null,
        value,
      },
      showed,
      100,
    );

  // Fails if someone drops the Other rollup, mixes built-its-own into "No
  // choice", or lets a long tail of competitors push Mailer off the top.
  it('puts Mailer first, rolls the long tail into Other and keeps DIY apart from no choice', () => {
    const wins = whoWinsRows(
      [
        choice('mailer.test', 'workspace_product', 14),
        choice('postbox.test', 'competitor', 30),
        choice('postmark.test', 'competitor', 20),
        choice('mailgun.test', 'competitor', 3),
        choice('Amazon SES', 'unlisted', 2, 'Amazon SES'),
        choice('diy', null, 8, 'diy_built_own'),
        choice('asked', null, 5, 'asked_question'),
        choice('listed', null, 4, 'listed_without_choosing'),
      ],
      'not_named',
      2,
    );
    expect(wins?.runs).toBe(100);
    expect(wins?.rows.map((row) => [row.kind, row.showed])).toEqual([
      ['own', 14],
      ['competitor', 30],
      ['competitor', 20],
      ['other', 5],
      ['diy', 8],
      ['no_choice', 9],
    ]);
    expect(wins?.rows[3]).toMatchObject({ kind: 'other', products: 2 });
  });
});

describe('run counts', () => {
  // Fails if a single run is written as "1 of 1 runs" again.
  it('says run for one and runs for more', () => {
    expect(copy.runsOf(1, 1)).toBe('1 of 1 run');
    expect(copy.runsOf(2, 5)).toBe('2 of 5 runs');
    expect(copy.kpis.organicLine(1, 1)).toBe('1 of 1 unprompted run');
  });
});
