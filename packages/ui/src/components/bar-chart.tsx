'use client';

import {
  Bar,
  BarChart as RechartsBarChart,
  Cell,
  LabelList,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';

import { cn } from '../lib/utils';

/** One bar: its label, its value, and whether it stands for the rest (drawn muted). */
export interface BarChartBar {
  readonly label: string;
  readonly value: number;
  readonly muted?: boolean;
}

export interface BarChartProps {
  readonly bars: readonly BarChartBar[];
  /** How a value reads at the end of its bar. */
  readonly formatValue: (value: number) => string;
  /** What the chart shows, for a screen reader. */
  readonly label: string;
  readonly className?: string;
}

const ROW_HEIGHT = 28;

/**
 * Horizontal bars on the theme's first chart colour, each with its value
 * written at its end, so no number needs a pointer to be read.
 */
export function BarChart({
  bars,
  formatValue,
  label,
  className,
}: BarChartProps) {
  const rows = bars.map((bar) => ({ label: bar.label, value: bar.value }));
  return (
    <div
      role="img"
      aria-label={label}
      data-slot="bar-chart"
      className={cn('w-full text-xs', className)}
      style={{ height: bars.length * ROW_HEIGHT }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <RechartsBarChart
          data={rows}
          layout="vertical"
          margin={{ top: 0, right: 44, bottom: 0, left: 0 }}
          barCategoryGap={8}
        >
          <XAxis type="number" hide domain={[0, 'dataMax']} />
          <YAxis
            type="category"
            dataKey="label"
            width={112}
            tickLine={false}
            axisLine={false}
            stroke="var(--color-text-primary)"
          />
          <Bar
            dataKey="value"
            background={{ fill: 'var(--muted)' }}
            isAnimationActive={false}
          >
            {bars.map((bar) => (
              <Cell
                key={bar.label}
                // The theme's own variables: Tailwind writes a --color-* only
                // when a class uses it.
                fill={bar.muted ? 'var(--chart-5)' : 'var(--chart-1)'}
              />
            ))}
            <LabelList
              dataKey="value"
              position="right"
              formatter={(value) =>
                typeof value === 'number' ? formatValue(value) : ''
              }
              fill="var(--color-text-primary)"
            />
          </Bar>
        </RechartsBarChart>
      </ResponsiveContainer>
    </div>
  );
}
