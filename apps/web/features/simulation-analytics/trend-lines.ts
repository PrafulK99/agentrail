import type { ReactNode } from 'react';
import type { TrendPoint, TrendSeries } from '@agentrail/ui/components/chart';
import type { SeriesPoint } from './measures';
import { periodLabel } from './period';
import { analyticsScreenCopy as copy } from './screen-copy';

const COLOURS = [1, 2, 3, 4, 5] as const;

/** One agent and model's line before it is drawn. */
export interface PairLine {
  readonly id: string;
  readonly label: string;
  /** The agent's logo, shown before the label in the legend. */
  readonly icon?: ReactNode;
  readonly points: readonly SeriesPoint[];
}

/** The keys of a pair's dashed lines: a second only when two dashed runs meet at a solid segment. */
const lowKeys = (id: string) => [`${id}:low`, `${id}:low:2`] as const;

/**
 * Each period's value on the pair's dashed lines. Every segment between two
 * periods with runs is solid when both have enough runs and dashed when
 * either has too few; a dashed run of segments goes on the first dashed
 * line it would not join to the run before it, so a dashed line never
 * crosses a solid segment. A low-sample period with no neighbour is a dot.
 */
function dashedLanes(points: readonly SeriesPoint[], length: number) {
  const value = (at: number) => points[at]?.value ?? null;
  const isLow = (at: number) => {
    const one = value(at);
    return one !== null && !one.enoughRuns;
  };
  const dashed = (at: number) =>
    value(at) !== null &&
    value(at + 1) !== null &&
    (isLow(at) || isLow(at + 1));
  const lanes: [Set<number>, Set<number>] = [new Set(), new Set()];
  const place = (from: number, to: number) => {
    const lane = lanes.find((one) => !one.has(from - 1)) ?? lanes[0];
    for (let at = from; at <= to; at += 1) lane.add(at);
  };
  for (let at = 0; at < length; at += 1) {
    if (dashed(at)) {
      let end = at;
      while (dashed(end + 1)) end += 1;
      place(at, end + 1);
      at = end;
    } else if (isLow(at) && !dashed(at - 1)) {
      place(at, at);
    }
  }
  return lanes;
}

/**
 * Lines for the chart, one colour per pair. A segment between two periods
 * with enough runs is on the pair's solid line; a segment touching a period
 * with too few is on its dashed low-sample line. A period with no runs is a
 * gap. A pair with no value is left out.
 */
export function trendLines(lines: readonly PairLine[]): {
  series: TrendSeries[];
  points: TrendPoint[];
} {
  const drawn = lines.filter((line) =>
    line.points.some((point) => point.value !== null),
  );
  const periods = drawn.reduce<readonly SeriesPoint[]>(
    (longest, line) =>
      line.points.length > longest.length ? line.points : longest,
    [],
  );
  const lanes = new Map(
    drawn.map((line) => [line.id, dashedLanes(line.points, periods.length)]),
  );
  const series: TrendSeries[] = drawn.flatMap((line, index) => {
    const color = COLOURS[index % COLOURS.length] ?? 1;
    const keys = lowKeys(line.id);
    const icon = line.icon === undefined ? {} : { icon: line.icon };
    // One legend entry per pair: its solid line, or its first dashed line
    // when no period had enough runs to draw a solid one.
    const solid = line.points.some((point) => point.value?.enoughRuns);
    const dashed = (lanes.get(line.id) ?? []).flatMap((lane, at) =>
      lane.size > 0 ? [keys[at] ?? keys[0]] : [],
    );
    return [
      { key: line.id, label: line.label, color, ...icon, inLegend: solid },
      ...dashed.map((key, at) => ({
        key,
        label: copy.trend.lowSampleSeries(line.label),
        color,
        dashed: true,
        ...icon,
        inLegend: !solid && at === 0,
      })),
    ];
  });
  const points: TrendPoint[] = periods.map((period, index) => {
    const values: Record<string, number | null> = {};
    const notes: Record<string, string> = {};
    for (const line of drawn) {
      const value = line.points[index]?.value ?? null;
      const percent = value === null ? null : value.rate * 100;
      const note = value
        ? copy.trend.pointNote(value.showed, value.runs)
        : undefined;
      values[line.id] = value?.enoughRuns ? percent : null;
      if (note) notes[line.id] = note;
      const keys = lowKeys(line.id);
      (lanes.get(line.id) ?? []).forEach((lane, at) => {
        if (lane.size === 0) return;
        const key = keys[at] ?? keys[0];
        values[key] = lane.has(index) ? percent : null;
        if (note) notes[key] = note;
      });
    }
    return { label: periodLabel(period.period), values, notes };
  });
  return { series, points };
}
