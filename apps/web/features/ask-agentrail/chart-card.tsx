'use client';

import type { ReactNode } from 'react';
import type { Chart } from '@agentrail/contracts';
import { BarChart } from '@agentrail/ui/components/bar-chart';
import { TrendChart } from '@agentrail/ui/components/chart';
import { RingChart } from '@agentrail/ui/components/ring-chart';
import { StackedColumnChart } from '@agentrail/ui/components/stacked-column-chart';
import { chartDrawing } from './chart-shape';
import { formatChartValue } from './chart-values';

/**
 * A chart inside an answer: its title, its scope, the chart with its
 * numbers on it, and the page that shows the full data. A screen reader reads
 * the title, the scope and each value.
 */
export function ChartCard({
  chart,
  link,
}: {
  chart: Chart;
  /** How the thread links an app path, so the window stays open. */
  link: (href: string, children: ReactNode) => ReactNode;
}) {
  const format = (value: number) => formatChartValue(chart.unit, value);
  const spoken = [
    chart.title,
    chart.scope,
    ...chart.series.map((series) =>
      [
        chart.series.length > 1 ? `${series.label}:` : '',
        chart.categories
          .map((category, index) => {
            const value = series.values[index];
            return `${category} ${typeof value === 'number' ? format(value) : '—'}`;
          })
          .join(', '),
      ].join(' '),
    ),
  ].join('. ');
  const drawing = chartDrawing(chart);
  return (
    <figure className="flex flex-col border bg-card">
      <figcaption className="flex flex-col gap-0.5 border-b px-2.5 py-2">
        <span className="text-[12px] leading-tight font-semibold">
          {chart.title}
        </span>
        <span className="text-[11px] text-muted-foreground">{chart.scope}</span>
      </figcaption>
      <div className="p-2.5">
        {drawing.kind === 'bar' ? (
          <BarChart bars={drawing.bars} formatValue={format} label={spoken} />
        ) : drawing.kind === 'ring' ? (
          <RingChart
            shares={drawing.shares}
            formatValue={format}
            centre={format(
              drawing.shares.reduce((sum, share) => sum + share.value, 0),
            )}
            centreLabel={drawing.whole}
            label={spoken}
          />
        ) : drawing.kind === 'line' ? (
          <TrendChart
            points={drawing.points}
            series={drawing.series}
            formatValue={format}
            label={spoken}
            labelLatest
            className="h-44"
          />
        ) : (
          <StackedColumnChart
            points={drawing.points}
            series={drawing.series}
            formatValue={format}
            label={spoken}
            className="h-48"
          />
        )}
      </div>
      {chart.link ? (
        <div className="border-t px-2.5 py-1.5 text-[11px] text-[var(--color-text-accent)] underline underline-offset-2">
          {link(chart.link.path, chart.link.label)}
        </div>
      ) : null}
    </figure>
  );
}
