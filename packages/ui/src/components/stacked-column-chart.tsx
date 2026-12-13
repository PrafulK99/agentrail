'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { cn } from '../lib/utils';
import type { TrendPoint, TrendSeries } from './chart';

export interface StackedColumnChartProps {
  readonly points: readonly TrendPoint[];
  readonly series: readonly TrendSeries[];
  /** How a value reads on the axis and above a column. */
  readonly formatValue: (value: number) => string;
  /** What the chart shows, for a screen reader. */
  readonly label: string;
  readonly className?: string;
  readonly showValuesOnHover?: boolean;
  /** Names each series under the chart. Shown by default when values are not on hover. */
  readonly showLegend?: boolean;
  /**
   * How many periods are skipped between axis labels, so a month of days
   * reads as a few dates rather than every one. Absent, every label fits.
   */
  readonly labelInterval?: number;
}

/** The key each row's total is kept under, apart from any series' key. */
const TOTAL = '__total';

/**
 * One column per period, split into its series, with the period's total
 * written above it. Named apart from `StackedBar`, the thin bar of shares.
 */
export function StackedColumnChart({
  points,
  series,
  formatValue,
  label,
  className,
  showValuesOnHover = false,
  showLegend = !showValuesOnHover,
  labelInterval,
}: StackedColumnChartProps) {
  const rows = points.map((point) => ({
    label: point.label,
    ...point.values,
    [TOTAL]: Object.values(point.values).reduce<number>(
      (sum, value) => sum + (value ?? 0),
      0,
    ),
  }));
  const last = series.at(-1)?.key;
  return (
    <div
      role="img"
      aria-label={label}
      data-slot="stacked-column-chart"
      className={cn('h-56 w-full text-xs', className)}
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={rows}
          margin={{ top: 16, right: 4, bottom: 0, left: 0 }}
        >
          <CartesianGrid vertical={false} stroke="var(--color-border)" />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            stroke="var(--color-muted-foreground)"
            {...(labelInterval === undefined
              ? {}
              : { interval: labelInterval })}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={44}
            stroke="var(--color-muted-foreground)"
            tickFormatter={(value: number) => formatValue(value)}
          />
          {showLegend ? <Legend iconType="square" /> : null}
          {showValuesOnHover ? (
            <Tooltip
              cursor={{ fill: 'var(--muted)', opacity: 0.4 }}
              contentStyle={{
                background: 'var(--popover)',
                borderColor: 'var(--border)',
                borderRadius: 'var(--radius)',
              }}
              labelStyle={{ color: 'var(--popover-foreground)' }}
              itemStyle={{ color: 'var(--popover-foreground)' }}
              formatter={(value) =>
                typeof value === 'number' ? formatValue(value) : ''
              }
            />
          ) : null}
          {series.map((one) => (
            <Bar
              key={one.key}
              dataKey={one.key}
              name={one.label}
              stackId="period"
              fill={`var(--chart-${String(one.color)})`}
              isAnimationActive={false}
            >
              {!showValuesOnHover && one.key === last ? (
                <LabelList
                  dataKey={TOTAL}
                  position="top"
                  formatter={(value) =>
                    typeof value === 'number' ? formatValue(value) : ''
                  }
                  fill="var(--color-text-primary)"
                />
              ) : null}
            </Bar>
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
