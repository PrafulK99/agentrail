import {
  timelineOf,
  type PeriodInterval,
} from '../../domain/period-timeline.js';
import { wilsonInterval, type Interval } from '../../domain/wilson.js';
import type { RateRow } from './rate-repository.js';

/**
 * A rate row becomes a Rate. PURE.
 */

/** A rate whose 95% interval is wider than this reads "not enough runs yet" (L4). */
export const NOT_ENOUGH_RUNS_WIDTH = 0.5;

export interface Rate {
  /** Average of scenario versions' own rates; null with no counted runs. */
  readonly rate: number | null;
  readonly scenarios: { readonly counted: number; readonly total: number };
  readonly pooled: {
    readonly rate: number | null;
    readonly showed: number;
    readonly runs: number;
  };
  /** Wilson 95% on the pooled counts; null with no counted runs. */
  readonly interval: Interval | null;
  readonly enoughRuns: boolean;
  readonly notCounted: {
    readonly notJudgedYet: number;
    readonly failedJudging: number;
    readonly judgedWithEarlierQuestion: number;
    readonly notAvailable: number;
    readonly excluded: number;
    readonly interrupted: number;
  };
  readonly incompleteRecords: number;
  /** The share of the previous step that reached this one, when the spec has one. */
  readonly ofPrevious: { readonly reached: number; readonly of: number } | null;
}

/** A rate over the current series, each period's when asked, and the pairs' older series beside. */
export interface Measure extends Rate {
  readonly periods: readonly {
    readonly period: Date;
    readonly rate: Rate;
    /** The change from the period before; null when either has no rate. */
    readonly change: number | null;
  }[];
  /** Runs from a pair's older series, never added into the rate above. */
  readonly olderSeries: Rate | null;
}

/** No row: no candidate run for the subject. */
const NO_RUNS = {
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
} satisfies Partial<RateRow>;

export function rateOf(found: RateRow | undefined): Rate {
  const row = found ?? NO_RUNS;
  const interval = row.runs > 0 ? wilsonInterval(row.showed, row.runs) : null;
  return {
    rate: row.rate,
    scenarios: { counted: row.scenarios_counted, total: row.scenarios_total },
    pooled: {
      rate: row.runs > 0 ? row.showed / row.runs : null,
      showed: row.showed,
      runs: row.runs,
    },
    interval,
    enoughRuns:
      interval !== null &&
      interval.high - interval.low <= NOT_ENOUGH_RUNS_WIDTH,
    notCounted: {
      notJudgedYet: row.not_judged,
      failedJudging: row.failed,
      judgedWithEarlierQuestion: row.earlier,
      notAvailable: row.not_available,
      excluded: row.excluded,
      interrupted: row.interrupted,
    },
    incompleteRecords: row.incomplete,
    ofPrevious:
      row.previous_of > 0
        ? { reached: row.previous_reached, of: row.previous_of }
        : null,
  };
}

export interface RowMatch {
  readonly spec: string;
  readonly cohort: string;
  readonly group?: string;
  readonly subject?: string;
}

function matches(row: RateRow, match: RowMatch): boolean {
  return (
    row.spec === match.spec &&
    row.cohort === match.cohort &&
    (match.group === undefined || row.run_group === match.group) &&
    (match.subject === undefined || row.subject_key === match.subject)
  );
}

/** The window the rows were read for, so every period shows, those with no runs included. */
export interface MeasureWindow {
  readonly interval?: PeriodInterval | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
}

/**
 * Turns a single metric's matched rows (`mine`) and its precomputed period
 * timeline into a Measure without rescanning unrelated rows.
 */
export function measureFromRows(
  mine: readonly RateRow[],
  timeline: readonly Date[],
): Measure {
  const current = mine.filter((row) => row.series === 'current');
  const older = mine.find(
    (row) => row.series === 'older' && row.period === null,
  );
  const byPeriod = new Map(
    current.flatMap((row) =>
      row.period === null ? [] : [[row.period.getTime(), row] as const],
    ),
  );
  const periods = timeline.map((period) =>
    rateOf(byPeriod.get(period.getTime())),
  );
  return {
    ...rateOf(current.find((row) => row.period === null)),
    periods: timeline.map((period, index) => {
      const currentRate = periods[index] ?? rateOf(undefined);
      const rate = currentRate.rate;
      const before = index === 0 ? null : (periods[index - 1]?.rate ?? null);
      return {
        period,
        rate: currentRate,
        change: rate === null || before === null ? null : rate - before,
      };
    }),
    olderSeries: older === undefined ? null : rateOf(older),
  };
}

export function measureOf(
  rows: readonly RateRow[],
  window: MeasureWindow,
  match: RowMatch,
): Measure {
  const mine = rows.filter((row) => matches(row, match));
  const timeline = timelineOf(
    window,
    rows.flatMap((row) => (row.period === null ? [] : [row.period])),
  );
  return measureFromRows(mine, timeline);
}

/** The distinct subjects of a spec's rows, in first-seen order. */
export function subjectsOf(
  rows: readonly RateRow[],
  spec: string,
): readonly RateRow[] {
  const seen = new Map<string, RateRow>();
  for (const row of rows) {
    if (row.spec === spec && !seen.has(row.subject_key))
      seen.set(row.subject_key, row);
  }
  return [...seen.values()];
}

/** The distinct run groups of a spec's rows. */
export function groupsOf(rows: readonly RateRow[], spec: string): string[] {
  return [
    ...new Set(
      rows.filter((row) => row.spec === spec).map((row) => row.run_group),
    ),
  ];
}
