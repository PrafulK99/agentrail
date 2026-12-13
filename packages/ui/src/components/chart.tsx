'use client';

import type { ReactNode } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { cn } from '../lib/utils';
import { Badge } from './badge';

/** One line: its key in each point's values, its name, and which chart colour it takes. */
export interface TrendSeries {
  readonly key: string;
  readonly label: string;
  readonly color: 1 | 2 | 3 | 4 | 5;
  /** Draws the line dashed, so two lines stay apart without colour. */
  readonly dashed?: boolean;
  /** Drawn before the label in the legend, such as the logo of what the line is. */
  readonly icon?: ReactNode;
  /** False leaves the line out of the legend, for a second line of a series already named there. */
  readonly inLegend?: boolean;
}

/** One period: its label on the axis, and each series' value, null where there is none. */
export interface TrendPoint {
  readonly label: string;
  readonly values: Readonly<Record<string, number | null>>;
  /** Written after a series' value in the tooltip, such as the counts behind it. */
  readonly notes?: Readonly<Record<string, string>>;
}

export interface TrendChartProps {
  readonly points: readonly TrendPoint[];
  readonly series: readonly TrendSeries[];
  /** How a value reads on the axis and in the tooltip. */
  readonly formatValue: (value: number) => string;
  /** What the chart shows, for a screen reader. */
  readonly label: string;
  /** Shown in place of the chart when no point has a value. */
  readonly empty?: ReactNode;
  /** Writes each line's latest value beside its last point. */
  readonly labelLatest?: boolean;
  /** Starts the value axis near the lowest value instead of at zero, to the nearest ten. */
  readonly fitToValues?: boolean;
  /** Called with the index of the period clicked, to open what is behind it. */
  readonly onSelectPoint?: (index: number) => void;
  readonly className?: string;
}

/**
 * Values over time as lines, one per series, on the theme's chart colours.
 * A null value leaves a gap rather than a zero: a period with nothing to
 * count is not a period where the value was nothing.
 */
export function TrendChart({
  points,
  series,
  formatValue,
  label,
  empty,
  labelLatest = false,
  fitToValues = false,
  onSelectPoint,
  className,
}: TrendChartProps) {
  const blank = points.every((point) =>
    Object.values(point.values).every((value) => value === null),
  );
  if (blank && empty !== undefined) {
    return typeof empty === 'string' ? (
      <div className={cn('text-muted-foreground text-sm', className)}>
        {empty}
      </div>
    ) : (
      // A drawn empty state sets its own height. The chart's height class
      // would clip it.
      <div>{empty}</div>
    );
  }
  const rows = points.map((point) => ({ label: point.label, ...point.values }));
  const fitted = fit(points);
  // The tooltip names its period by label; labels are unique per chart.
  const noteOf = (label: unknown, key: unknown) =>
    typeof key === 'string'
      ? points.find((point) => point.label === label)?.notes?.[key]
      : undefined;
  return (
    <div
      data-slot="trend-chart"
      className={cn('flex h-56 w-full flex-col text-xs', className)}
    >
      {/* The plot is one image to a screen reader; the legend sits outside it
          so the names of its lines are read. */}
      <div role="img" aria-label={label} className="min-h-0 flex-1">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rows}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
            {...(onSelectPoint
              ? {
                  className: 'cursor-pointer',
                  onClick: (state: { activeTooltipIndex?: unknown }) => {
                    const index = Number(state.activeTooltipIndex);
                    if (Number.isInteger(index)) onSelectPoint(index);
                  },
                }
              : {})}
          >
            <CartesianGrid vertical={false} stroke="var(--color-border)" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              stroke="var(--color-muted-foreground)"
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={44}
              {...(fitToValues
                ? { domain: [fitted.low, fitted.high], ticks: fitted.ticks }
                : {})}
              stroke="var(--color-muted-foreground)"
              tickFormatter={(value: number) => formatValue(value)}
            />
            <Tooltip
              cursor={{
                stroke: 'var(--muted-foreground)',
                fill: 'var(--muted)',
                opacity: 0.4,
              }}
              content={({ active, label: period, payload }) => (
                <TrendTooltip
                  active={active}
                  period={period}
                  keys={payload.map((entry) => entry.dataKey)}
                  values={payload.map((entry) => entry.value)}
                  series={series}
                  formatValue={formatValue}
                  noteOf={(key) => noteOf(period, key)}
                />
              )}
            />
            {series.map((one) => {
              // The theme's own variable: Tailwind writes a --color-* only
              // when a class uses it, which no class does for most of these.
              const stroke = `var(--chart-${String(one.color)})`;
              return (
                <Line
                  key={one.key}
                  dataKey={one.key}
                  name={one.label}
                  type="monotone"
                  stroke={stroke}
                  strokeWidth={2}
                  {...(one.dashed ? { strokeDasharray: '5 4' } : {})}
                  // A period between two empty ones is a point, not a line,
                  // and shows only as its dot.
                  dot={{ r: 3, fill: stroke, strokeWidth: 0 }}
                  connectNulls={false}
                  isAnimationActive={false}
                  label={
                    labelLatest
                      ? (props: LatestLabelProps) => (
                          <LatestLabel
                            {...props}
                            last={lastIndexOf(points, one.key)}
                            formatValue={formatValue}
                          />
                        )
                      : false
                  }
                />
              );
            })}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <TrendLegend series={series} />
    </div>
  );
}

/** One bordered tag per named line: its stroke, its icon if it has one, and its label. */
function TrendLegend({ series }: { series: readonly TrendSeries[] }) {
  const named = series.filter((one) => one.inLegend !== false);
  if (named.length === 0) return null;
  return (
    <ul className="flex flex-wrap justify-center gap-2 pt-2">
      {named.map((one) => (
        <li key={one.key}>
          <Badge variant="outline" className="gap-1.5">
            <LineKey color={one.color} dashed={one.dashed === true} />
            {one.icon}
            <span>{one.label}</span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}

/** A short stroke in a line's colour, dashed for a dashed line. */
function LineKey({
  color,
  dashed,
}: {
  color: TrendSeries['color'];
  dashed: boolean;
}) {
  return (
    // Inline size: a badge sizes an unsized svg to a 12px square.
    <svg
      aria-hidden="true"
      width="14"
      height="2"
      className="size-auto shrink-0"
      style={{ width: 14, height: 2 }}
    >
      <line
        x1="0"
        y1="1"
        x2="14"
        y2="1"
        stroke={`var(--chart-${String(color)})`}
        strokeWidth="2"
        {...(dashed ? { strokeDasharray: '3 2' } : {})}
      />
    </svg>
  );
}

/**
 * The hovered period: its label, then one row per line with its colour key,
 * icon and name on the left, the value bold and right-aligned, and the note
 * (the counts behind it) muted after it. A long name is cut short with the
 * whole name in its title, so it never wraps into the numbers.
 */
function TrendTooltip({
  active,
  period,
  keys,
  values,
  series,
  formatValue,
  noteOf,
}: {
  readonly active: boolean;
  readonly period: string | number | undefined;
  readonly keys: readonly unknown[];
  readonly values: readonly unknown[];
  readonly series: readonly TrendSeries[];
  readonly formatValue: (value: number) => string;
  readonly noteOf: (key: unknown) => string | undefined;
}) {
  const rows = keys.flatMap((key, at) => {
    const line = series.find((one) => one.key === key);
    if (!line) return [];
    const value = values[at];
    return [
      {
        line,
        value: typeof value === 'number' ? formatValue(value) : '—',
        note: noteOf(key),
      },
    ];
  });
  if (!active || rows.length === 0) return null;
  return (
    <div
      data-slot="trend-tooltip"
      className="max-w-80 min-w-56 rounded-md border border-[var(--border)] bg-[var(--popover)] px-3 py-2 text-xs text-[var(--popover-foreground)] shadow-md"
    >
      {period === undefined ? null : (
        <p className="mb-1.5 font-medium">{period}</p>
      )}
      <ul className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1">
        {rows.map(({ line, value, note }) => (
          <li key={line.key} data-tooltip-row={line.key} className="contents">
            <span className="flex items-center gap-1.5">
              <LineKey color={line.color} dashed={line.dashed === true} />
              {line.icon}
            </span>
            <span className="truncate" title={line.label}>
              {line.label}
            </span>
            <span className="text-right font-semibold tabular-nums">
              {value}
            </span>
            <span className="text-right whitespace-nowrap text-[var(--color-muted-foreground)] tabular-nums">
              {note ?? ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface LatestLabelProps {
  readonly x?: number | string | undefined;
  readonly y?: number | string | undefined;
  readonly index?: number | undefined;
  readonly value?: unknown;
}

/** The index of a series' last point with a value. */
function lastIndexOf(points: readonly TrendPoint[], key: string): number {
  return points.findLastIndex((point) => (point.values[key] ?? null) !== null);
}

/** A line's latest value, written above-left of its last point. */
function LatestLabel({
  x,
  y,
  index,
  value,
  last,
  formatValue,
}: LatestLabelProps & {
  readonly last: number;
  readonly formatValue: (value: number) => string;
}) {
  if (index !== last || typeof value !== 'number') return null;
  return (
    <text
      x={Number(x) - 4}
      y={Number(y) - 8}
      textAnchor="end"
      fill="var(--color-text-primary)"
      className="font-mono"
    >
      {formatValue(value)}
    </text>
  );
}

/** An axis from the nearest ten below the lowest value to the nearest ten above the highest, a tick every ten. */
function fit(points: readonly TrendPoint[]) {
  const values = points.flatMap((point) =>
    Object.values(point.values).filter(
      (value): value is number => value !== null,
    ),
  );
  const low =
    values.length === 0
      ? 0
      : Math.max(0, Math.floor(Math.min(...values) / 10) * 10);
  const high =
    values.length === 0 ? 100 : Math.ceil(Math.max(...values) / 10) * 10;
  const top = high === low ? low + 10 : high;
  const ticks: number[] = [];
  for (let tick = low; tick <= top; tick += 10) ticks.push(tick);
  return { low, high: top, ticks };
}
