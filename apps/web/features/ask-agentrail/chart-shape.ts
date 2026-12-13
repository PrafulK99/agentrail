import type { Chart } from '@agentrail/contracts';
import type { BarChartBar } from '@agentrail/ui/components/bar-chart';
import type { TrendPoint, TrendSeries } from '@agentrail/ui/components/chart';
import type { RingChartShare } from '@agentrail/ui/components/ring-chart';

import { askAgentrailCopy as copy } from './copy';

/**
 * What the chat window draws for a chart: the saved chart is never
 * changed, only how it is drawn. A ring takes at most five shares, one per
 * chart colour, so more become bars; a 400-pixel window reads at most eight
 * bars, so more become the largest seven and one bar for the rest. The rest
 * is their sum, so only values that add up are folded: a ring's shares of one
 * whole, or counts, dollars and tokens. Separate rates or durations (two 60%
 * mention rates are not a 120% one) stay one bar each.
 *
 * PURE: no React, no clock.
 */

const MAX_RING_SHARES = 5;
const MAX_BARS = 8;
const ADDITIVE_UNITS: readonly Chart['unit'][] = ['count', 'usd', 'tokens'];

export type ChartDrawing =
  | { readonly kind: 'bar'; readonly bars: readonly BarChartBar[] }
  | {
      readonly kind: 'ring';
      readonly shares: readonly RingChartShare[];
      /** What the ring's whole is, its series' name. */
      readonly whole: string;
    }
  | {
      readonly kind: 'line' | 'stacked_bar';
      readonly points: readonly TrendPoint[];
      readonly series: readonly TrendSeries[];
    };

/** The theme's chart colour of the series at `index`, in order, then again. */
function colorOf(index: number): TrendSeries['color'] {
  switch (index % 5) {
    case 0:
      return 1;
    case 1:
      return 2;
    case 2:
      return 3;
    case 3:
      return 4;
    default:
      return 5;
  }
}

/**
 * A series' value for the category at `index`. The chart schema gives every
 * series one value per category, so a missing one is a broken chart.
 */
function valueAt(
  series: Chart['series'][number],
  index: number,
): number | null {
  const value = series.values[index];
  if (value === undefined)
    throw new Error(`Series ${series.label} has no value at ${String(index)}`);
  return value;
}

/** A bar or ring's one series, as label and value pairs: never empty (schema). */
function partsOf(chart: Chart) {
  const [series] = chart.series;
  if (series === undefined) throw new Error(`A ${chart.kind} has no series`);
  return {
    name: series.label,
    parts: chart.categories.map((label, index) => {
      const value = valueAt(series, index);
      if (value === null) throw new Error(`A ${chart.kind} has an empty value`);
      return { label, value };
    }),
  };
}

export function chartDrawing(chart: Chart): ChartDrawing {
  if (chart.kind === 'line' || chart.kind === 'stacked_bar')
    return {
      kind: chart.kind,
      points: chart.categories.map((label, index) => ({
        label,
        values: Object.fromEntries(
          chart.series.map((series, key) => [
            `s${String(key)}`,
            valueAt(series, index),
          ]),
        ),
      })),
      series: chart.series.map((series, key) => ({
        key: `s${String(key)}`,
        label: series.label,
        color: colorOf(key),
      })),
    };
  const { name, parts } = partsOf(chart);
  if (chart.kind === 'ring' && parts.length <= MAX_RING_SHARES)
    return { kind: 'ring', shares: parts, whole: name };
  if (
    parts.length <= MAX_BARS ||
    (chart.kind === 'bar' && !ADDITIVE_UNITS.includes(chart.unit))
  )
    return { kind: 'bar', bars: parts };
  const largest = [...parts].sort((a, b) => b.value - a.value);
  const rest = largest.slice(MAX_BARS - 1);
  return {
    kind: 'bar',
    bars: [
      ...largest.slice(0, MAX_BARS - 1),
      {
        label: copy.chart.others(rest.length),
        value: rest.reduce((sum, part) => sum + part.value, 0),
        muted: true,
      },
    ],
  };
}
