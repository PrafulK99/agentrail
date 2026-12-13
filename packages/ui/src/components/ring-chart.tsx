'use client';

import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';

import { cn } from '../lib/utils';

/** One share of the whole: its label and its value. */
export interface RingChartShare {
  readonly label: string;
  readonly value: number;
}

export interface RingChartProps {
  readonly shares: readonly RingChartShare[];
  /** How a share's own value reads. */
  readonly formatValue: (value: number) => string;
  /** What the ring's middle says, such as the whole it divides. */
  readonly centre: string;
  /** The line under it. */
  readonly centreLabel: string;
  /** What the chart shows, for a screen reader. */
  readonly label: string;
  readonly className?: string;
}

const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 0,
});

/**
 * The shares of one whole as a ring, the whole in its middle, each share
 * named in a legend with its own value and its part of the whole. Colours follow the theme's
 * five chart colours in order, so a ring takes at most five shares.
 */
export function RingChart({
  shares,
  formatValue,
  centre,
  centreLabel,
  label,
  className,
}: RingChartProps) {
  const total = shares.reduce((sum, share) => sum + share.value, 0);
  return (
    <div
      role="img"
      aria-label={label}
      data-slot="ring-chart"
      className={cn('flex w-full items-center gap-4 text-xs', className)}
    >
      <div className="relative size-36 shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={shares.map((share) => ({ ...share }))}
              dataKey="value"
              nameKey="label"
              innerRadius="64%"
              outerRadius="100%"
              stroke="var(--card)"
              strokeWidth={1.5}
              isAnimationActive={false}
            >
              {shares.map((share, index) => (
                <Cell
                  key={share.label}
                  fill={`var(--chart-${String((index % 5) + 1)})`}
                />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-base font-semibold text-foreground">
            {centre}
          </span>
          <span className="text-[10px] text-muted-foreground">
            {centreLabel}
          </span>
        </div>
      </div>
      <ul className="flex min-w-0 flex-1 flex-col gap-1.5">
        {shares.map((share, index) => (
          <li key={share.label} className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="size-2 shrink-0"
              style={{ background: `var(--chart-${String((index % 5) + 1)})` }}
            />
            <span className="min-w-0 flex-1 truncate text-foreground">
              {share.label}
            </span>
            <span className="font-mono text-foreground">
              {formatValue(share.value)}
            </span>
            <span className="w-9 text-right font-mono text-muted-foreground">
              {total === 0 ? '—' : percent.format(share.value / total)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
